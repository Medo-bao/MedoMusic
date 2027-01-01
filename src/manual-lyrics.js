const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { writeAtomic } = require("./atomic-file");
const { searchQqSongs, describeQqSong, fetchQrcBySongId, fetchLineLyricWithTranslation } = require("./qq-music");
const { searchNeteaseSongs, fetchNeteaseNewLyrics } = require("./netease-eapi");
const { withinDeadline } = require("./lyrics-search");
const { normalizeLyricOptions, scoreLyricCandidate, isUsableLyricText } = require("./lyrics-matching");
const { hasNativeWordTiming } = require("./lyrics-timing");
const { neteaseTranslation } = require("./lyric-alignment");

const REQUEST_TIMEOUT_MS = 3500;
const SOURCE_SEARCH_TIMEOUT_MS = 6500;
const MANUAL_PROVIDERS = ["qq", "netease", "lrclib"];

async function fetchManualCandidates(provider, title, artist, request) {
  if (provider === "qq") {
    const songs = await searchQqSongs(`${title} ${artist}`.trim(), request);
    return songs.map(describeQqSong).map(song => ({
      ...song, provider, id: String(song.songId || song.mid || ""), artist: song.artists.join(" / ")
    }));
  }
  if (provider === "netease") {
    const songs = await searchNeteaseSongs({ title, artist }, request);
    return songs.map(song => ({
      provider, id: String(song.id || ""), title: song.name || "",
      artist: (song.artists || song.ar || []).map(singer => singer.name).filter(Boolean).join(" / "),
      album: song.album?.name || song.al?.name || "", duration: Number(song.duration || song.dt || 0) / 1000
    }));
  }
  const query = new URLSearchParams({ track_name: title });
  if (artist) query.set("artist_name", artist);
  const response = await request(`https://lrclib.net/api/search?${query}`);
  if (!response.ok) throw new Error("lrclib-search-unavailable");
  const songs = await response.json();
  return (Array.isArray(songs) ? songs : []).filter(song => song?.id && !song.instrumental &&
    isUsableLyricText(song.syncedLyrics || song.plainLyrics)).slice(0, 30).map(song => ({
      provider, id: String(song.id), title: song.trackName || "", artist: song.artistName || "",
      album: song.albumName || "", duration: Number(song.duration) || 0,
      text: song.syncedLyrics || song.plainLyrics
    }));
}

function canRetryLyricRequest(error, status = error?.status) {
  return status === 408 || status >= 500 || error instanceof TypeError || error?.name === "TimeoutError";
}

function searchManualSource(provider, title, artist, signal, fetchImplementation) {
  return withinDeadline(async sourceSignal => {
    let status;
    const query = searchArtist => withinDeadline(async attemptSignal => {
      const candidates = await fetchManualCandidates(provider, title, searchArtist, async (url, init = {}) => {
        const response = await fetchImplementation(url, {
          ...init,
          signal: init.signal ? AbortSignal.any([attemptSignal, init.signal]) : attemptSignal
        });
        status = response.status;
        return response;
      });
      return candidates.filter(candidate => candidate.id && candidate.title);
    }, sourceSignal, REQUEST_TIMEOUT_MS);

    // Allow one more query per source within the original search deadline.
    let candidates;
    try {
      candidates = await query(artist);
    } catch (error) {
      if (sourceSignal.aborted || !canRetryLyricRequest(error, status)) {
        throw error;
      }
      return { candidates: await query(artist) };
    }
    if (candidates.length || !artist) return { candidates };
    return { candidates: await query(""), titleOnly: true };
  }, signal, SOURCE_SEARCH_TIMEOUT_MS);
}

/**
 * @param {any} rawOptions
 * @param {{ signal?: AbortSignal, fetchImplementation?: typeof fetch }} [requestOptions]
 */
async function searchManualLyrics(rawOptions, { signal, fetchImplementation = fetch } = {}) {
  const options = normalizeLyricOptions(rawOptions || {});
  const { title, artist } = options;
  if (!title) return { candidates: [], failedSources: [], titleOnlySources: [] };
  const providers = MANUAL_PROVIDERS.includes(options.provider) ? [options.provider] : MANUAL_PROVIDERS;
  const searches = await Promise.all(providers.map(async provider => {
    try {
      const { candidates, titleOnly } = await searchManualSource(provider, title, artist, signal, fetchImplementation);
      return { provider, titleOnly, candidates: candidates.map(candidate => ({
        ...candidate, key: `${provider}:${candidate.id}`,
        score: scoreLyricCandidate(candidate, options)
      })) };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { provider, candidates: [], failed: true };
    }
  }));
  // Manual choices include recordings that automatic matching would reject.
  const unique = new Map(searches.flatMap(result => result.candidates).map(candidate => [candidate.key, candidate]));
  return {
    candidates: [...unique.values()].sort((left, right) => right.score - left.score),
    failedSources: searches.filter(result => result.failed).map(result => result.provider),
    titleOnlySources: searches.filter(result => result.titleOnly && result.candidates.length).map(result => result.provider)
  };
}

/**
 * @param {any} candidate
 * @param {{ signal?: AbortSignal, fetchImplementation?: typeof fetch }} [requestOptions]
 */
async function readManualLyrics(candidate, { signal, fetchImplementation = fetch } = {}) {
  return withinDeadline(async operationSignal => {
    const request = (url, init = {}) => fetchImplementation(url, {
      ...init,
      signal: AbortSignal.any([operationSignal, AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(init.signal ? [init.signal] : [])])
    });
    let text = "", translation = null;
    if (candidate.provider === "qq") {
      const readQrc = () => fetchQrcBySongId(candidate.songId, request);
      try {
        text = await readQrc().catch(error => {
          operationSignal.throwIfAborted();
          if (canRetryLyricRequest(error)) return readQrc();
          return null;
        }) || "";
      } catch { operationSignal.throwIfAborted(); }
      if (!isUsableLyricText(text)) {
        const line = await fetchLineLyricWithTranslation(candidate.mid, request);
        text = line?.lyric || ""; translation = line?.translation;
      }
    } else if (candidate.provider === "netease") {
      const payload = await fetchNeteaseNewLyrics(candidate.id, request);
      text = hasNativeWordTiming(payload?.yrc?.lyric) && isUsableLyricText(payload.yrc.lyric)
        ? payload.yrc.lyric : payload?.lrc?.lyric || "";
      translation = neteaseTranslation(payload, text);
    } else if (candidate.provider === "lrclib") text = candidate.text;
    if (!isUsableLyricText(text)) return null;
    return {
      text, source: candidate.provider === "lrclib" ? "lrclib" : `${candidate.provider}-${hasNativeWordTiming(text) ? "word" : "line"}`,
      translationId: candidate.provider === "qq" ? candidate.mid : candidate.id,
      ...(translation?.some(Boolean) ? { translation } : {}),
      match: { title: candidate.title, artist: candidate.artist, album: candidate.album, duration: candidate.duration }
    };
  }, signal, 10000);
}

function createLyricSelections(filename) {
  let selections, loading, writing = Promise.resolve();
  let damaged = false;
  const load = async () => {
    if (selections) return selections;
    loading ||= fs.readFile(filename, "utf8").then(text => {
      try {
        const value = JSON.parse(text);
        if (value && typeof value === "object" && !Array.isArray(value)) return value;
      } catch { /* Preserve an unreadable document before the next edit. */ }
      damaged = true;
      return {};
    }, error => {
      if (error.code !== "ENOENT") throw error;
      return {};
    }).then(value => (selections = value)).finally(() => { loading = null; });
    return loading;
  };
  const keyFor = filePath => path.resolve(filePath).toLowerCase();
  const change = update => {
    const operation = writing.then(async () => {
      const current = await load();
      const next = update(current);
      if (next === current) return;
      await fs.mkdir(path.dirname(filename), { recursive: true });
      if (damaged) {
        await fs.copyFile(filename, filename + ".damaged-" + randomUUID(), fs.constants.COPYFILE_EXCL);
        damaged = false;
      }
      await writeAtomic(filename, JSON.stringify(next));
      selections = next;
    });
    writing = operation.catch(() => {});
    return operation;
  };
  return {
    async get(filePath) {
      // A temporary read error must not disable automatic lyric lookup or
      // become an empty, writable selection map.
      const selected = (await load().catch(() => ({})))[keyFor(filePath)];
      return isUsableLyricText(selected?.text) ? { ...selected, manual: true, retryAt: Number.MAX_SAFE_INTEGER } : null;
    },
    async snapshot() { await writing; return { ...await load() }; },
    replaceAll: values => change(() => ({ ...values })),
    save: (filePath, value) => change(current => ({ ...current, [keyFor(filePath)]: value })),
    clear: filePath => change(current => {
      const key = keyFor(filePath);
      if (!Object.hasOwn(current, key)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    })
  };
}

module.exports = { searchManualLyrics, readManualLyrics, createLyricSelections };
