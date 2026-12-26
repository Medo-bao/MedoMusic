const { providerRows, alignTranslation, neteaseTranslation, cleanTranslation } = require("./lyric-alignment");
const { normalizeLyricOptions, rankLyricCandidates } = require("./lyrics-matching");
const { searchQqSongs, describeQqSong, fetchLineLyricWithTranslation } = require("./qq-music");
const { searchNeteaseSongs, rankNeteaseSongs } = require("./netease-eapi");

async function qqTranslations(options, rows, request) {
  let mid = options.source?.startsWith("qq-") && options.translationId;
  if (!mid) {
    const songs = await searchQqSongs([options.title, options.artist].filter(Boolean).join(" "), request);
    mid = rankLyricCandidates(songs.map(describeQqSong).filter(song => song.mid), options)[0]?.mid;
  }
  if (!mid) return null;
  const pair = await fetchLineLyricWithTranslation(mid, request);
  if (!pair?.translation?.some(Boolean)) return null;
  return alignTranslation(rows, providerRows(pair.lyric), pair.translation);
}

async function neteaseTranslations(options, rows, request) {
  let id = options.source?.startsWith("netease-") && options.translationId;
  if (!id) {
    const songs = await searchNeteaseSongs(options, request);
    const candidates = rankNeteaseSongs(songs, options).filter(item => item.song.id);
    id = rankLyricCandidates(candidates, options)[0]?.song.id;
  }
  if (!id) return null;
  const query = new URLSearchParams({ id, lv: "-1", kv: "-1", tv: "-1" });
  const response = await request("https://music.163.com/api/song/lyric?" + query, {
    headers: { Referer: "https://music.163.com/", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MedoMusic" }
  });
  return response.ok ? neteaseTranslation(await response.json(), rows) : null;
}

/**
 * @param {any} rawOptions
 * @param {{ cached?: any[], onProgress?: (values: string[]) => void, fetchImplementation?: typeof fetch, signal?: AbortSignal }} [options]
 */
async function translateLyrics(rawOptions, {
  cached = [], onProgress, fetchImplementation = fetch, signal
} = {}) {
  const options = normalizeLyricOptions(rawOptions);
  const rows = options.lines.map((text, i) => ({ text, start: options.starts?.[i] }));
  const values = rows.map(({ text }, i) => cleanTranslation(cached[i], text));
  if (values.every(Boolean)) return values;
  if (values.some(Boolean)) onProgress?.(values.slice());
  // Fetch a QQ recording's companion LRC only when translations are enabled.
  // Older lyric caches lack recording IDs, so use the ordinary song matcher.
  const providers = options.source?.startsWith("qq-")
    ? [qqTranslations, neteaseTranslations] : [neteaseTranslations, qqTranslations];
  for (const provider of providers) {
    if (signal?.aborted || !options.title) break;
    const deadline = AbortSignal.timeout(5500);
    const request = (url, init = {}) => fetchImplementation(url, {
      ...init, signal: AbortSignal.any([signal, deadline, init.signal].filter(Boolean))
    });
    let translated;
    try { translated = await provider(options, rows, request); }
    catch { continue; }
    if (!translated?.some(Boolean)) continue;
    let changed = false;
    translated.forEach((value, i) => {
      if (!value || values[i]) return;
      values[i] = value;
      changed = true;
    });
    if (values.every(Boolean)) return values;
    if (changed) onProgress?.(values.slice());
  }
  return values;
}

// Keep machine results separate from provider translations, including repeated
// verses. The caller decides whether the user has opted in to sending the gaps.
/**
 * @param {string[]} lines
 * @param {(string | null | undefined)[]} provider
 * @param {{ fetchImplementation?: typeof fetch, signal?: AbortSignal }} [options]
 */
async function translateMissingWithGoogle(lines, provider, { fetchImplementation = fetch, signal } = {}) {
  const missing = [...new Set(lines.filter((text, i) => text && !provider[i]))];
  const results = new Map();
  for (let start = 0; start < missing.length && !signal?.aborted;) {
    // Bound the encoded GET request as well as the number of lines.
    const batch = missing.slice(start, start + 24);
    while (batch.length > 1 && batch.join("\n").length > 700) batch.pop();
    start += batch.length;
    const url = new URL("https://translate.googleapis.com/translate_a/single");
    url.search = new URLSearchParams({
      client: "gtx", sl: "auto", tl: "zh-CN", dt: "t",
      q: batch.map(text => text.replace(/[\r\n]+/g, " ")).join("\n")
    }).toString();
    try {
      const timeout = AbortSignal.timeout(4500);
      const response = await fetchImplementation(url, {
        headers: { "User-Agent": "MedoMusic/1.0" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
      if (!response.ok) break;
      const [segments] = await response.json();
      if (signal?.aborted || !Array.isArray(segments)) break;
      const text = segments.map(part => part?.[0] || "").join("");
      const translated = text.replace(/\r?\n$/, "").split(/\r?\n/);
      // Never shift a translation onto a neighbouring lyric if Google merged lines.
      if (translated.length !== batch.length) continue;
      batch.forEach((original, i) => results.set(original, cleanTranslation(translated[i], original)));
    } catch {
      // Offline, timed out or blocked. Keep the rows already obtained, without retries.
      break;
    }
  }
  return lines.map((text, i) => provider[i] ? "" : results.get(text) || "");
}

module.exports = { translateLyrics, translateMissingWithGoogle };
