const path = require("node:path");
const fs = require("node:fs/promises");
const { decodeTextBuffer } = require("./text-decoder");
const { hasNativeWordTiming, lyricTimingQuality } = require("./lyrics-timing");
const { createOnlineLyricsSearch, LYRICS_CACHE_VERSION } = require("./lyrics-search");
const { translateLyrics, translateMissingWithGoogle } = require("./lyric-translation");
const { cleanLyricTag, isUsableLyricText } = require("./lyrics-matching");
const { resolveOnlineLyricProviders, selectLocalLyrics } = require("./lyrics-source-priority");
const { searchManualLyrics, readManualLyrics, createLyricSelections } = require("./manual-lyrics");

function trimRecord(record, limit) {
  const keys = Object.keys(record || {});
  for (let index = 0; index < keys.length - limit; index += 1) delete record[keys[index]];
}

function registerLyricsIpc({ app, ipcMain }) {
  let onlineLyricsCache = null;
  let onlineLyricsCacheLoad = null;
  let onlineLyricsCacheWriteTimer = null;
  let lyricTranslationCache = null;
  let lyricTranslationCacheWriteTimer = null;
  const lyricSearchRequests = new Map();
  const translationRequests = new Map();
  const manualLyricSessions = new Map();
  const userData = app.getPath("userData");
  const lyricSelections = createLyricSelections(path.join(userData, "lyric-selections.json"));
  // Older translation entries mixed sources without identifying each row.
  const providerTranslationPath = path.join(userData, "lyric-provider-translations.json");

  async function getOnlineLyricsCache() {
    if (onlineLyricsCache) return onlineLyricsCache;
    if (!onlineLyricsCacheLoad) {
      onlineLyricsCacheLoad = (async () => {
        try {
          const saved = JSON.parse(await fs.readFile(path.join(app.getPath("userData"), "online-lyrics-cache.json"), "utf8"));
          onlineLyricsCache = Object.fromEntries(Object.entries(saved || {}).filter(([, entry]) =>
            entry?.version === LYRICS_CACHE_VERSION && entry.expiresAt > Date.now()));
        } catch {
          onlineLyricsCache = {};
        }
        return onlineLyricsCache;
      })().finally(() => { onlineLyricsCacheLoad = null; });
    }
    return onlineLyricsCacheLoad;
  }

  function scheduleOnlineLyricsCacheWrite() {
    trimRecord(onlineLyricsCache, 400);
    clearTimeout(onlineLyricsCacheWriteTimer);
    onlineLyricsCacheWriteTimer = setTimeout(async () => {
      try {
        await fs.writeFile(
          path.join(app.getPath("userData"), "online-lyrics-cache.json"),
          JSON.stringify(onlineLyricsCache || {}),
          "utf8"
        );
      } catch {
        // Online lyrics remain optional when the cache cannot be persisted.
      }
    }, 800);
  }

  async function getLyricTranslationCache() {
    if (lyricTranslationCache) return lyricTranslationCache;
    try {
      const saved = JSON.parse(await fs.readFile(providerTranslationPath, "utf8"));
      lyricTranslationCache ||= saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    } catch {
      lyricTranslationCache ||= {};
    }
    return lyricTranslationCache;
  }

  function scheduleLyricTranslationCacheWrite() {
    trimRecord(lyricTranslationCache, 600);
    clearTimeout(lyricTranslationCacheWriteTimer);
    lyricTranslationCacheWriteTimer = setTimeout(async () => {
      try {
        const entries = Object.entries(lyricTranslationCache || {}).slice(-600);
        await fs.writeFile(providerTranslationPath, JSON.stringify(Object.fromEntries(entries)), "utf8");
      } catch {
        // Translation remains optional when its cache cannot be written.
      }
    }, 800);
  }

  const searchOnlineLyrics = createOnlineLyricsSearch({
    getCache: getOnlineLyricsCache,
    onCacheChange: scheduleOnlineLyricsCacheWrite,
    userAgent: `MedoMusic/${app.getVersion()} (local Windows music player)`
  });

  function manualLyricSession(sender) {
    if (!manualLyricSessions.has(sender.id)) {
      const session = { candidates: new Map(), controller: null };
      manualLyricSessions.set(sender.id, session);
      sender.once("destroyed", () => {
        session.controller?.abort();
        manualLyricSessions.delete(sender.id);
      });
    }
    return manualLyricSessions.get(sender.id);
  }

  async function runManualLyricRequest(sender, operation) {
    const session = manualLyricSession(sender);
    session.controller?.abort();
    const controller = new AbortController();
    session.controller = controller;
    try { return await operation(session, controller.signal); }
    catch { return controller.signal.aborted ? { cancelled: true } : { error: "network" }; }
    finally {
      controller.abort();
      if (session.controller === controller) session.controller = null;
    }
  }

  ipcMain.on("music:cancel-lyrics", (event) => {
    lyricSearchRequests.get(event.sender.id)?.abort();
  });

  ipcMain.on("music:cancel-manual-lyrics", (event) => {
    const session = manualLyricSessions.get(event.sender.id);
    session?.controller?.abort();
    session?.candidates.clear();
  });

  ipcMain.handle("music:search-lyrics-candidates", (event, options) => runManualLyricRequest(event.sender, async (session, signal) => {
    session.candidates.clear();
    const publishMatch = (result, remembered = false) => {
      const provider = result.source.split("-")[0];
      const candidate = {
        key: `${remembered ? "remembered" : "auto"}:${provider}`, provider,
        title: result.match?.title || options.title, artist: result.match?.artist || options.artist || "",
        album: result.match?.album || options.album || "", duration: result.match?.duration || options.duration || 0
      };
      session.candidates.set(candidate.key, { candidate, result });
      return {
        candidates: [candidate], failedSources: [], preferredKey: candidate.key,
        provider: remembered ? provider : "auto", remembered
      };
    };
    if (options?.initial && typeof options.filePath === "string") {
      const selected = await lyricSelections.get(options.filePath);
      if (signal.aborted) return { cancelled: true };
      if (selected) return publishMatch(selected, true);
    }
    if (options?.provider === "auto") {
      const result = await searchOnlineLyrics({ ...options, mode: "auto", force: !options.initial }, { signal });
      if (signal.aborted || result.cancelled) return { cancelled: true };
      return result.text ? publishMatch(result) : { candidates: [], failedSources: [], error: result.error || null };
    }
    const result = await searchManualLyrics(options, { signal });
    if (signal.aborted) return { cancelled: true };
    result.candidates.forEach((candidate) => session.candidates.set(candidate.key, { candidate, result: null }));
    return {
      candidates: result.candidates.map(({ key, provider, title, artist, album, duration }) => ({ key, provider, title, artist, album, duration })),
      failedSources: result.failedSources,
      titleOnlySources: result.titleOnlySources
    };
  }));

  ipcMain.handle("music:preview-lyrics-candidate", (event, key) => runManualLyricRequest(event.sender, async (session, signal) => {
    const entry = session.candidates.get(key);
    if (!entry) return { error: "not-found" };
    const result = entry.result || await readManualLyrics(entry.candidate, { signal });
    if (signal.aborted) return { cancelled: true };
    if (!result) return { error: "no-lyrics" };
    entry.result = result;
    return result;
  }));

  ipcMain.handle("music:apply-lyrics-candidate", async (event, options = {}) => {
    const entry = manualLyricSessions.get(event.sender.id)?.candidates.get(options.key);
    if (typeof options.filePath !== "string" || !options.filePath.trim() || !entry?.result) return { error: "not-found" };
    try {
      await lyricSelections.save(options.filePath, entry.result);
      return { ...entry.result, manual: true, retryAt: Number.MAX_SAFE_INTEGER };
    } catch { return { error: "storage" }; }
  });

  ipcMain.handle("music:clear-lyrics-selection", async (_event, filePath) => {
    if (typeof filePath !== "string" || !filePath.trim()) return { error: "invalid-file" };
    try { await lyricSelections.clear(filePath); return { ok: true }; }
    catch { return { error: "storage" }; }
  });

  ipcMain.handle("music:lyrics", async (event, rawOptions, requestId) => {
    const options = typeof rawOptions === "string" ? { filePath: rawOptions, mode: "auto" } : rawOptions || {};
    const { filePath } = options;
    if (typeof filePath !== "string") return { text: "", source: null };
    const senderId = event.sender.id;
    lyricSearchRequests.get(senderId)?.abort();
    const controller = new AbortController();
    lyricSearchRequests.set(senderId, controller);
    const cancel = () => controller.abort();
    event.sender.once("destroyed", cancel);
    try {
      const lrcPath = path.join(path.dirname(filePath), `${path.basename(filePath, path.extname(filePath))}.lrc`);
      const mode = options.mode || "auto";
      if (mode === "auto" && !options.force && !options.ignoreLocal) {
        const selected = await lyricSelections.get(filePath);
        if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
        if (selected) return selected;
      }
      const requireWordTiming = mode === "network" || options.requireWordTiming === true;
      const onlineProviders = resolveOnlineLyricProviders(mode, requireWordTiming);
      let embeddedText = "";
      let sidecarText = "";
      if (mode === "local" || (!options.force && !options.ignoreLocal)) {
        try {
          const { parseFile } = await import("music-metadata");
          const metadata = await parseFile(filePath, { duration: false, skipCovers: true });
          const lyrics = metadata.common.lyrics;
          embeddedText = Array.isArray(lyrics)
            ? lyrics.map((item) => typeof item === "string" ? item : item?.text || "").filter(Boolean).join("\n")
            : typeof lyrics === "string" ? lyrics : "";
        } catch {}
        if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
        try { sidecarText = decodeTextBuffer(await fs.readFile(lrcPath)); } catch {}
      }
      if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
      const local = selectLocalLyrics(
        isUsableLyricText(embeddedText) ? embeddedText : "",
        isUsableLyricText(sidecarText) ? sidecarText : ""
      );
      if (!onlineProviders.length || (local.text && (!requireWordTiming && mode === "auto" || hasNativeWordTiming(local.text)))) return local;
      if (local.text && mode === "auto" && Number.isSafeInteger(requestId) && !event.sender.isDestroyed()) {
        event.sender.send("music:local-lyrics", requestId, local);
      }
      const found = await searchOnlineLyrics({
        ...options,
        title: cleanLyricTag(options.title) || path.basename(filePath, path.extname(filePath))
      }, { signal: controller.signal });
      if (found.cancelled) return found;
      if (found.text && (options.force || options.ignoreLocal)) {
        const selected = await lyricSelections.get(filePath);
        if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
        if (!requireWordTiming || !hasNativeWordTiming(selected?.text) || hasNativeWordTiming(found.text)) {
          await lyricSelections.clear(filePath);
        }
      }
      // Automatic word lookup upgrades local lyrics only when synchronization
      // improves. Keep the online retry deadline for a local fallback.
      if (local.text && lyricTimingQuality(local.text) >= lyricTimingQuality(found.text)) {
        return { ...local, retryAt: found.retryAt };
      }
      return found;
    } finally {
      controller.abort();
      event.sender.removeListener("destroyed", cancel);
      if (lyricSearchRequests.get(senderId) === controller) lyricSearchRequests.delete(senderId);
    }
  });

  ipcMain.on("lyrics:cancel-translation", (event) => translationRequests.get(event.sender.id)?.abort());

  ipcMain.handle("lyrics:translate", async (event, options = {}, requestId) => {
    const lines = Array.isArray(options.lines) ? options.lines.map((line) => String(line || "").trim()) : [];
    if (!lines.length) return [];
    const senderId = event.sender.id;
    translationRequests.get(senderId)?.abort();
    const controller = new AbortController();
    translationRequests.set(senderId, controller);
    const cancel = () => controller.abort();
    event.sender.once("destroyed", cancel);
    try {
      const cache = await getLyricTranslationCache();
      if (controller.signal.aborted) return [];
      const key = JSON.stringify([options.title, options.artist, options.album, options.starts, lines,
        options.source, options.translationId]);
      const saved = cache[key];
      const cached = Array.isArray(saved) && saved.length === lines.length ? saved : [];
      const translated = await translateLyrics({ ...options, lines }, {
        cached, signal: controller.signal,
        onProgress(values) {
          if (requestId && !controller.signal.aborted) event.sender.send("lyrics:translation-progress", requestId, values);
        }
      });
      if (controller.signal.aborted) return [];
      if (translated.some(Boolean) && translated.some((value, i) => value !== cached[i])) {
        cache[key] = translated;
        scheduleLyricTranslationCacheWrite();
      }
      // Only source translations go to disk. A cancelled or failed experiment
      // must not replace the provider cache or delay its persistence.
      if (options.googleFallback === true && translated.some((value) => !value)) {
        const google = await translateMissingWithGoogle(lines, translated, { signal: controller.signal });
        if (controller.signal.aborted) return [];
        return { provider: translated, google };
      }
      return translated;
    } finally {
      event.sender.removeListener("destroyed", cancel);
      if (translationRequests.get(senderId) === controller) translationRequests.delete(senderId);
    }
  });

  return { lyricSelections };
}

module.exports = { registerLyricsIpc };
