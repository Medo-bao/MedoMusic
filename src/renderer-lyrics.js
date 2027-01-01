// Lyric cache, translation, presentation and desktop synchronization.
function resetLibraryLyrics(playingTrack) {
  cancelPendingLyrics();
  const currentLyrics = playingTrack && AppState.lyricsCache.get(playingTrack.id);
  AppState.lyricsCache.clear();
  // Keep the active timeline usable while refreshed tags and lyrics are read.
  if (currentLyrics?.lines?.length) AppState.lyricsCache.set(playingTrack.id, { ...currentLyrics, retryAt: 0 });
}

// A saved choice belongs to a track ID even if scanning replaced its object
// or the user moved on while the storage request was pending.
function applyStoredLyricChoice(trackId, result = null) {
  AppState.lyricsCache.delete(trackId);
  const track = AppState.tracks[AppState.currentIndex];
  if (track?.id !== trackId) return false;
  cancelAutomaticLyrics();
  if (result) {
    storeTrackLyrics(track, result, parseLyrics(result.text, track.duration), AppState.wordLyricsEnabled);
    invalidateLyricDisplay();
    sendLyricsWindowState({ title: track.title, artist: track.artist, album: track.album, noLyrics: false, playing: !AppState.audio.paused });
  } else ensureLyrics(track);
  if (AppState.currentView === "player") renderLyrics(track);
  if (result) updateLyricsAtTime();
  return true;
}

function invalidateLyricDisplay() {
  AppState.renderedLyricsState = null;
  AppState.activeLyricIndex = null;
}

function refreshLyricPosition() {
  AppState.activeLyricIndex = null;
  updateLyricsAtTime();
}

function preparePlaybackLyrics(track) {
  AppState.activeLyricIndex = null;
  ensureLyrics(track);
  window.medo.updateLyricsWindow({
    title: track.title,
    artist: track.artist,
    album: track.album,
    primary: AppState.desktopLyricPrimaryColor,
    secondary: AppState.desktopLyricSecondaryColor,
    noLyrics: false,
    playing: false
  });
}

function resetPlaybackLyrics() {
  lyricDrag?.cancel();
  observeKaraoke(null);
  AppState.lastDesktopLyricsState = null;
  AppState.renderedLyricElements = [];
  cancelPendingLyrics();
  AppState.activeLyricIndex = null;
  AppState.renderedLyricsState = null;
  clearTimeout(AppState.lyricInspectionRestoreTimer);
  AppState.lyricInspectionActive = false;
  AppState.lyricFollowAnimation?.cancel();
  AppState.lyricsStage.classList.remove("inspecting");
  renderLyricStatus(null);
  window.medo.updateLyricsWindow({
    title: "MedoMusic",
    current: "等待播放歌曲",
    next: "",
    playing: false
  });
}

AppEvents.on("lyrics:choice", (trackId, result) => {
  if (!applyStoredLyricChoice(trackId, result)) return;
  AppEvents.emit("feedback:show", result ? "已使用所选歌词，并为这首歌曲记住选择" : "已恢复自动匹配歌词");
});
AppEvents.on("lyrics:calibration", refreshLyricPosition);
AppEvents.on("playback:selected", preparePlaybackLyrics);
AppEvents.on("playback:cleared", resetPlaybackLyrics);
AppState.audio.addEventListener("play", refreshLyricPosition);
AppState.audio.addEventListener("pause", () => {
  if (AppState.audio.paused && !AppState.pendingTrackPlayback?.shouldPlay) refreshLyricPosition();
});

/**
 * @template K, V
 * @param {Map<K, V>} cache
 * @param {K} key
 * @param {V} value
 */
function setBoundedCache(cache, key, value, limit = 160) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}

const lyricsRequests = new Map();
const lyricRefreshProviders = new Map();
let lyricRetryState = null;
const lyricTranslations = new Map();
// Machine translations belong to this exact lyric timeline, never the source cache.
const googleLyricTranslations = new WeakMap();
const lyricTranslationRequests = new Map();
const hiddenLyricTranslations = new Set();
let lyricInspectionOffset = 0;
let selectedLyricElement = null;
let lyricDrag = null;
let lyricDragged = false;
const lyricTrailAnimations = new Map();
let lyricPresentationSuspended = true;
let nextLyricTimer = null;
let desktopLyricsVisible = false;
let lyricPointerInside = false;

function suspendLyricPresentation() {
  lyricPresentationSuspended = true;
}

function preserveLyricAnchorDuringReflow(canReflow, mutateDom) {
  const reflow = canReflow && !lyricsLines.classList.contains("unsynced");
  const anchor = reflow && (AppState.lyricInspectionActive
    ? nearestLyricLine(lyricInspectionOffset)
    : AppState.renderedLyricElements[AppState.activeLyricIndex]);
  const center = () => anchor.offsetTop + anchor.offsetHeight / 2;
  const previous = anchor && center();
  mutateDom();
  if (!anchor) return;
  const delta = previous - center();
  if (!delta) return;
  const offset = freezeLyricFollow() + delta;
  if (AppState.lyricInspectionActive) {
    lyricInspectionOffset = clampLyricInspectionOffset(offset);
    if (lyricDragged && lyricDrag) lyricDrag.startOffset += delta;
    lyricsLines.style.transform = `translateY(${lyricInspectionOffset}px)`;
  } else {
    lyricsLines.style.transform = `translateY(${offset}px)`;
    animateLyricFollow(lyricsLines, anchor);
  }
}

function lyricMetadataKey(track) {
  // Track identity for lyric caching. The track id already scopes the entry to a file, so the signature only needs the tags that change what a provider returns; including the path would invalidate entries whenever a caller synthesises a track without one.
  return JSON.stringify([track.title || "", track.artist || "", track.album || "", Math.round(track.duration || 0)]);
}

// Cache entries written by ensureLyrics carry the metadata signature plus a
// retry deadline. Seeds that only pass line data are completed here so a valid
// entry is never discarded just for missing bookkeeping fields.
function cacheLyricEntry(trackId, entry, track = trackById(trackId) || null) {
  if (!entry) return entry;
  if (track && !entry.metadataKey) entry.metadataKey = lyricMetadataKey(track);
  if (!Number.isFinite(entry.retryAt)) {
    entry.retryAt = Date.now() + (entry.error ? 15000 : entry.text || entry.lines?.length ? 30 * 86400000 : 120000);
  }
  return entry;
}

function clearLyricRetry() {
  clearTimeout(lyricRetryState?.timer);
  lyricRetryState = null;
}

function scheduleLyricRetry(track, mode = null) {
  const entry = AppState.lyricsCache.get(track.id);
  if (!AppState.wordLyricsEnabled || entry?.manual || AppState.tracks[AppState.currentIndex]?.id !== track.id ||
      !entry?.wordTimingRequested || MedoLyricSync.hasWordLevelLines(entry.lines)) {
    if (lyricRetryState?.trackId === track.id) clearLyricRetry();
    return;
  }
  if (lyricsRequests.has(track.id) || !Number.isFinite(entry.retryAt)) return;
  const metadataKey = lyricMetadataKey(track);
  if (!lyricRetryState || lyricRetryState.trackId !== track.id || lyricRetryState.metadataKey !== metadataKey) {
    clearLyricRetry();
    lyricRetryState = { trackId: track.id, metadataKey, attempts: 0, timer: null, mode: mode || "auto" };
  }
  const state = lyricRetryState;
  clearTimeout(state.timer);
  state.timer = null;
  if (state.attempts >= 3) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    if (lyricRetryState !== state) return;
    if (!AppState.wordLyricsEnabled || AppState.tracks[AppState.currentIndex]?.id !== track.id || lyricMetadataKey(track) !== state.metadataKey) {
      clearLyricRetry();
      return;
    }
    if (lyricsRequests.has(track.id)) return;
    if (AppState.lyricsCache.get(track.id)?.retryAt > Date.now()) {
      scheduleLyricRetry(track);
      return;
    }
    state.attempts++;
    ensureLyrics(track, false, state.mode === "auto" ? null : state.mode);
  }, Math.min(2147483647, Math.max(1, entry.retryAt - Date.now())));
}

function cancelPendingLyrics(exceptTrackId = null) {
  if (AppState.manualLyricDialog.open) closeManualLyricSearch(exceptTrackId);
  cancelAutomaticLyrics(exceptTrackId);
}

function cancelAutomaticLyrics(exceptTrackId = null) {
  if (!lyricTranslationRequests.has(exceptTrackId)) cancelLyricTranslation();
  if (!exceptTrackId || lyricRetryState?.trackId !== exceptTrackId) clearLyricRetry();
  let cancelled = false;
  for (const id of lyricsRequests.keys()) {
    if (id === exceptTrackId) continue;
    lyricsRequests.delete(id);
    cancelled = true;
  }
  if (cancelled) window.medo.cancelLyrics();
}

function storeTrackLyrics(track, result, parsed, requireWordTiming) {
  // Provider translations stay aligned with the same parsed lines in both
  // automatic lookup and a manually selected result.
  if (Array.isArray(result?.translation) && result.translation.length === parsed.lines.length) {
    parsed.lines.forEach((line, index) => {
      const value = window.MedoZhConvert.toSimplified(String(result.translation[index] || "").trim());
      if (value && value !== line.text) line.translations = { ...(line.translations || {}), "zh-hans": value };
    });
  }
  lyricTranslations.delete(track.id);
  cancelLyricTranslation();
  setBoundedCache(AppState.lyricsCache, track.id, {
    ...parsed, source: result?.source || null, confidence: result?.confidence || null,
    translationId: result?.translationId,
    match: result?.match || null, manual: result?.manual === true,
    wordTimingRequested: requireWordTiming, error: result?.error || null,
    metadataKey: lyricMetadataKey(track),
    retryAt: result?.retryAt || Date.now() + (result?.error ? 15000 : result?.text ? 30 * 86400000 : 120000)
  });
  if (AppState.lyricTranslationEnabled) ensureLyricTranslation(track);
  AppEvents.emit("lyrics:stored", track);
}

async function ensureLyrics(track, force = false, modeOverride = null) {
  if (!track) return;
  if (force) clearLyricRetry();
  cancelPendingLyrics(track.id);
  const requestMode = modeOverride || "auto";
  const requireWordTiming = requestMode !== "local" && (AppState.wordLyricsEnabled || requestMode === "network");
  const cachedLyrics = cacheLyricEntry(track.id, AppState.lyricsCache.get(track.id), track);
  const metadataKey = lyricMetadataKey(track);
  // Entries loaded by ensureLyrics always carry a metadataKey; seeds that only
  // supplied line data get one from cacheLyricEntry, so a missing key means
  // "older seed" rather than "different track". Only a real mismatch
  // invalidates the cache.
  const storedKey = cachedLyrics?.metadataKey;
  const metadataChanged = Boolean(cachedLyrics) && typeof storedKey === "string" && storedKey !== metadataKey;
  let previousLyrics = !metadataChanged && cachedLyrics?.lines?.length ? cachedLyrics : null;
  const compatibleCache = Boolean(cachedLyrics) && !metadataChanged && cachedLyrics.retryAt > Date.now() &&
    (!requireWordTiming || MedoLyricSync.hasWordLevelLines(cachedLyrics.lines) || cachedLyrics.wordTimingRequested === true);
  const existingRequest = lyricsRequests.get(track.id);
  const compatibleRequest = existingRequest && existingRequest.metadataKey === metadataKey &&
    (!requireWordTiming || existingRequest.wordTimingRequested === true);
  if (!force && (compatibleCache || compatibleRequest)) {
    scheduleLyricRetry(track);
    if (compatibleCache && !compatibleRequest && AppState.tracks[AppState.currentIndex]?.id !== track.id) ensureLyricTranslation(track);
    return existingRequest;
  }
  if (cachedLyrics && !compatibleCache && !previousLyrics) AppState.lyricsCache.delete(track.id);
  if (existingRequest) cancelAutomaticLyrics();
  if (metadataChanged) {
    clearLyricRetry();
    lyricTranslations.delete(track.id);
    cancelLyricTranslation();
  }
  const retainPreviousLyrics = result => {
    previousLyrics.wordTimingRequested = requireWordTiming;
    previousLyrics.refreshError = result?.error || (!result?.text ? "not-found" : null);
    previousLyrics.retryAt = result?.retryAt || Date.now() + (result?.error ? 15000 : 60000);
    setBoundedCache(AppState.lyricsCache, track.id, previousLyrics);
    if (force && AppState.tracks[AppState.currentIndex]?.id === track.id) {
      showActionFeedback(result?.error ? "歌词重新查找失败，已保留原歌词" :
        requireWordTiming && MedoLyricSync.hasWordLevelLines(previousLyrics.lines)
          ? "未找到新的逐字歌词，已保留原歌词" : "未找到可用歌词，已保留原歌词");
    }
  };
  const presentLyrics = () => {
    if (AppState.tracks[AppState.currentIndex]?.id !== track.id) return;
    sendLyricsWindowState({
      title: track.title,
      artist: track.artist,
      album: track.album,
      noLyrics: !AppState.lyricsCache.get(track.id)?.lines?.length,
      playing: !AppState.audio.paused
    });
    if (AppState.currentView === "player") renderLyrics(track);
    else {
      AppState.activeLyricIndex = null;
      updateLyricsAtTime();
    }
  };
  let request, localText;
  const previewLocal = local => {
    if (lyricsRequests.get(track.id) !== request || request.metadataKey !== lyricMetadataKey(track)) return;
    const parsed = parseLyrics(local.text, track.duration);
    if (!parsed.lines.length) return;
    // Keep the local lines visible while the same request seeks better timing.
    // An interrupted lookup must still be eligible for a retry on return.
    localText = local.text;
    storeTrackLyrics(track, local, parsed, false);
    previousLyrics = AppState.lyricsCache.get(track.id);
    presentLyrics();
  };
  request = (async () => {
    if (requestMode !== "local" && (!track.metadataLoaded || !track.duration)) {
      await loadMetadata(track);
    }
    if (request && lyricsRequests.get(track.id) !== request) return { cancelled: true };
    if (request) request.metadataKey = lyricMetadataKey(track);
    const playingDuration = AppState.tracks[AppState.currentIndex]?.id === track.id && Number.isFinite(AppState.audio.duration) ? AppState.audio.duration : 0;
    return window.medo.readLyrics({
      filePath: track.path,
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.duration || playingDuration,
      mode: requestMode,
      force,
      ignoreLocal: requestMode !== "local" && (force || Boolean(modeOverride)),
      requireWordTiming
    }, requireWordTiming && !previousLyrics && !force && !modeOverride ? previewLocal : undefined);
  })()
    .then((result) => {
      if (lyricsRequests.get(track.id) !== request || result?.cancelled) return;
      if (localText && result?.source === previousLyrics.source && result.text === localText) {
        previousLyrics.wordTimingRequested = true;
        previousLyrics.retryAt = result.retryAt || Date.now() + 60000;
        return;
      }
      const parsed = parseLyrics(result?.text, track.duration);
      const previousIsWord = previousLyrics && MedoLyricSync.hasWordLevelLines(previousLyrics.lines);
      if (previousLyrics && !result?.manual && (!parsed.lines.length ||
          ((requireWordTiming || !force && !modeOverride) && previousIsWord && !MedoLyricSync.hasWordLevelLines(parsed.lines)))) {
        retainPreviousLyrics(result);
        return;
      }
      storeTrackLyrics(track, result, parsed, requireWordTiming);
    })
    .catch(() => {
      if (lyricsRequests.get(track.id) !== request) return;
      if (previousLyrics) retainPreviousLyrics({ error: "network" });
      else setBoundedCache(AppState.lyricsCache, track.id, {
        synced: false, lines: [], wordTimingRequested: requireWordTiming, error: "network",
        metadataKey: lyricMetadataKey(track), retryAt: Date.now() + 15000
      });
    })
    .finally(() => {
      if (lyricsRequests.get(track.id) !== request) return;
      lyricsRequests.delete(track.id);
      if (AppState.tracks[AppState.currentIndex]?.id !== track.id) return;
      scheduleLyricRetry(track, requestMode);
      presentLyrics();
    });
  request.wordTimingRequested = requireWordTiming;
  request.metadataKey = lyricMetadataKey(track);
  lyricsRequests.set(track.id, request);
  return request;
}

function lineNeedsChineseTranslation(line, track) {
  if (line.information || pickChineseTranslation(line)) return false;
  if (/^(?:作?[词詞曲]|编曲|編曲|制作人|演唱|lyrics? by|composed by)\s*[:：]/iu.test(line.text)) return false;
  if (line.start != null && line.start < 2 && track?.title && line.text.includes(" - ")) {
    const key = value => window.MedoZhConvert.toSimplified(value).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const title = line.text.split(" - ")[0];
    if (key(title) === key(track.title) || key(title.replace(/\s*[(（].*?[)）]$/u, "")) === key(track.title)) return false;
  }
  const text = line.text.replace(/[♪\s\d\p{P}\p{S}]/gu, "");
  if (!text) return false;
  return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text) ||
    (text.match(/\p{Script=Han}/gu) || []).length / [...text].length < .45;
}

// Languages are normalized to lowercase in the parser, so `zh-hans`,
// `zh-cn` and `zh` all count as Chinese; Simplified wins over Traditional
// because the app's UI and the 简繁 conversion both target Simplified.
function translationLanguageScore(language) {
  const value = String(language || "").toLowerCase();
  if (value === "zh-hans" || value === "zh-cn" || value === "zh-sg") return 3;
  if (value === "zh") return 2;
  if (value === "zh-hant" || value === "zh-tw" || value === "zh-hk") return 1;
  return 0;
}

function pickChineseTranslation(line) {
  const translations = line?.translations;
  if (!translations || typeof translations !== "object") return null;
  let best = null;
  let bestScore = 0;
  for (const [language, value] of Object.entries(translations)) {
    const score = translationLanguageScore(language);
    if (!score || typeof value !== "string" || !/\p{Script=Han}/u.test(value) || value.trim() === line.text) continue;
    if (score > bestScore) {
      best = value.trim();
      bestScore = score;
    }
  }
  return best;
}

function cancelLyricTranslation() {
  if (!lyricTranslationRequests.size) return;
  lyricTranslationRequests.clear();
  window.medo.cancelLyricTranslation?.();
}

function hasLyricTranslation(trackId, lyrics) {
  return lyrics.lines.some((_, index) => Boolean(lyricTranslationFor(trackId, lyrics, index)));
}

async function ensureLyricTranslation(track) {
  const lyrics = AppState.lyricsCache.get(track?.id);
  if (!AppState.lyricTranslationEnabled || !track || !lyrics?.lines?.length) return;
  if (lyricTranslationRequests.has(track.id)) return lyricTranslationRequests.get(track.id);
  // A replacement lyric can lose all cached translations. Keep the user's
  // hidden state, but allow the new source to make the toggle available again.
  if (hiddenLyricTranslations.has(track.id) && hasLyricTranslation(track.id, lyrics)) return;
  const indices = lyrics.lines.map((line, index) => !lyricTranslationFor(track.id, lyrics, index) &&
    lineNeedsChineseTranslation(line, track) ? index : -1).filter(index => index >= 0);
  if (!indices.length) return;
  const texts = indices.map(index => lyrics.lines[index].text);
  const starts = indices.map(index => lyrics.lines[index].start);
  let request;
  const apply = result => {
    if (lyricTranslationRequests.get(track.id) !== request || AppState.lyricsCache.get(track.id) !== lyrics) return;
    const translated = Array.isArray(result) ? result : result?.provider;
    if (!Array.isArray(translated) || translated.length !== indices.length) return;
    const previous = lyricTranslations.get(track.id);
    const map = previous instanceof Map ? new Map(previous) : new Map();
    const values = [...(map.get('zh') || (Array.isArray(previous) ? previous : []))];
    let changed = false;
    indices.forEach((index, position) => {
      const value = window.MedoZhConvert.toSimplified(translated[position] || "");
      if (!value || value === values[index]) return;
      values[index] = value;
      changed = true;
    });
    if (changed) {
      map.set('zh', values);
      setBoundedCache(lyricTranslations, track.id, map);
    }
    if (AppState.googleLyricTranslationEnabled && result.google?.some(Boolean)) {
      const fallback = [...(googleLyricTranslations.get(lyrics) || [])];
      indices.forEach((index, position) => {
        if (result.google[position]) fallback[index] = window.MedoZhConvert.toSimplified(result.google[position]);
      });
      googleLyricTranslations.set(lyrics, fallback);
      changed = true;
    }
    if (!changed) return;
    if (AppState.tracks[AppState.currentIndex]?.id !== track.id) return;
    AppState.activeLyricIndex = null;
    if (AppState.currentView === "player") renderLyrics(track);
    else updateLyricsAtTime();
  };
  request = window.medo.translateLyrics({
    source: lyrics.source, translationId: lyrics.translationId,
    title: lyrics.manual && lyrics.match?.title || track.title,
    artist: lyrics.manual && lyrics.match?.artist || track.artist,
    album: lyrics.manual && lyrics.match?.album || track.album,
    duration: track.duration || AppState.audio.duration,
    starts, lines: texts, googleFallback: AppState.googleLyricTranslationEnabled
  }, apply).then(apply).catch(error => {
    console.warn("Could not load lyric translations", error);
  }).finally(() => {
    if (lyricTranslationRequests.get(track.id) === request) lyricTranslationRequests.delete(track.id);
  });
  lyricTranslationRequests.set(track.id, request);
  return request;
}

// Resolve one line's translation from the per-track language map, preferring
// the line's own provider translation when it exists. Older callers and tests
// stored a plain array for the default language; both shapes are accepted.
function lyricTranslationFor(trackId, lyrics, index) {
  const inline = pickChineseTranslation(lyrics?.lines?.[index]);
  if (inline) return inline;
  const map = lyricTranslations.get(trackId);
  const fallback = AppState.lyricTranslationEnabled && AppState.googleLyricTranslationEnabled
    ? googleLyricTranslations.get(lyrics)?.[index] || null : null;
  if (Array.isArray(map)) return map[index] || fallback;
  if (!(map instanceof Map)) return fallback;
  const best = [...map.keys()].filter(key => translationLanguageScore(key) > 0).sort((left, right) =>
    translationLanguageScore(right) - translationLanguageScore(left));
  for (const language of best) {
    const lines = map.get(language);
    if (Array.isArray(lines) && lines[index]) return lines[index];
  }
  return fallback;
}

function renderLyricStatus(lyrics) {
  const status = document.querySelector("#lyric-status");
  const hasLines = Boolean(lyrics?.lines?.length);
  const level = hasLines ? lyrics.level || MedoLyricSync.lyricSyncLevel(lyrics.lines, lyrics.synced) : null;
  const failure = lyrics?.refreshError || lyrics?.error;
  let message = "";
  if (failure) {
    message = hasLines
      ? failure === "not-found" ? "未找到新歌词，已保留原歌词" : "歌词重新查找失败，已保留原歌词"
      : failure === "timeout" ? "歌词搜索超时，请重新查找" : "歌词加载失败，请重新查找";
  } else if (AppState.wordLyricsEnabled && (level === "plain" || level === "line")) {
    if (!lyricsRequests.has(AppState.tracks[AppState.currentIndex]?.id)) message = "暂未找到逐字歌词";
  } else if (AppState.wordLyricsEnabled && level === "mixed") {
    const ordinary = lyrics.lines.filter(line => !line.information && !MedoLyricSync.hasNativeLineTiming(line)).length;
    message = `部分逐字，其余 ${ordinary} 行逐行`;
  }
  // Source information accompanies an exceptional state, never a normal song.
  status.hidden = !message;
  if (status.hidden) {
    status.querySelector(".lyric-status-message").textContent = "";
    status.querySelector(".lyric-status-source").textContent = "";
    status.removeAttribute("title");
    return;
  }
  const source = lyrics.source || "";
  const sourceName = source === "embedded" ? "内嵌歌词" : source === "sidecar" ? "本地 LRC"
    : source === "qq" || source.startsWith("qq-") ? "QQ 音乐"
    : source === "netease" || source.startsWith("netease-") ? "网易云音乐"
    : source === "lrclib" ? "LRCLIB" : "未知来源";
  const kind = { plain: "纯文本歌词", line: "逐行歌词", mixed: "混合歌词", word: "逐字歌词" }[level];
  status.querySelector(".lyric-status-message").textContent = message;
  status.querySelector(".lyric-status-source").textContent = hasLines ? `${sourceName} · ${kind}${lyrics.manual ? " · 手动选择" : ""}` : "";
  const match = lyrics.match?.title ? `匹配曲目：${[lyrics.match.title, lyrics.match.artist].filter(Boolean).join(" · ")}` : "";
  status.title = [message, status.querySelector(".lyric-status-source").textContent, match].filter(Boolean).join("\n");
}

function nearestLyricLine(offset) {
  return AppState.renderedLyricElements.filter(line => line.hasAttribute("data-start")).reduce((nearest, line) =>
    !nearest || Math.abs(line.offsetTop + line.offsetHeight / 2 + offset) <
      Math.abs(nearest.offsetTop + nearest.offsetHeight / 2 + offset) ? line : nearest, null);
}

function measureLyricLayout(track, lyrics) {
  if (!lyrics?.lines?.length || AppState.renderedLyricsState?.[1] === lyrics) return;
  lyricsLines.classList.add("positioning");
  try {
    renderLyrics(track);
    if (lyrics.synced) {
      const position = AppState.audio.currentTime + lyricOffsetMs(track) / 1000;
      positionLyrics(lyrics, lyricIndexAtTime(lyrics.lines, position), position);
      lyricPresentationSuspended = true;
    }
  } finally {
    lyricsLines.classList.remove("positioning");
  }
}

function karaokeText(text) {
  const layer = document.createElement("span");
  layer.className = "lyric-karaoke";
  const base = document.createElement("span");
  base.className = "lyric-karaoke-base";
  base.textContent = text;
  const fill = document.createElement("span");
  fill.className = "lyric-karaoke-fill";
  fill.textContent = text;
  fill.setAttribute("aria-hidden", "true");
  layer.append(base, fill);
  return layer;
}

function renderLyrics(track) {
  const container = document.querySelector("#lyrics-lines");
  const lyrics = AppState.lyricsCache.get(track.id);
  const google = AppState.googleLyricTranslationEnabled && googleLyricTranslations.get(lyrics);
  renderLyricCalibration(track, lyrics);
  renderLyricStatus(lyrics);
  const state = [track.id, lyrics, lyricTranslations.get(track.id), AppState.lyricTranslationEnabled,
    hiddenLyricTranslations.has(track.id), AppState.wordLyricsEnabled, google];
  if (AppState.renderedLyricsState?.every((value, index) => value === state[index])) {
    updateLyricsAtTime();
    return;
  }
  const preserveInspection = AppState.renderedLyricsState?.[0] === track.id && AppState.lyricInspectionActive && lyrics?.synced;
  const selectedStart = selectedLyricElement?.dataset.start;
  const oldOffset = preserveInspection ? freezeLyricFollow() : 0;
  if (!preserveInspection) {
    lyricDrag?.cancel();
    clearLyricTrails();
    AppState.lyricFollowAnimation?.cancel();
    AppState.lyricFollowAnimation = null;
    lyricPresentationSuspended = true;
  }
  const anchor = preserveInspection && nearestLyricLine(oldOffset);
  const anchorPosition = anchor ? anchor.offsetTop + anchor.offsetHeight / 2 + oldOffset : 0;
  AppState.renderedLyricsState = state;
  observeKaraoke(null);
  AppState.renderedLyricElements = [];
  if (!preserveInspection) {
    clearTimeout(AppState.lyricInspectionRestoreTimer);
    AppState.lyricInspectionActive = false;
    lyricInspectionOffset = 0;
    AppState.lyricsStage.classList.remove("inspecting");
  }
  selectedLyricElement?.classList.remove("selected");
  selectedLyricElement = null;
  const translationButton = document.querySelector("#lyric-translation-toggle");
  AppState.activeLyricIndex = null;
  container.style.transform = "translateY(0)";
  container.classList.remove("unsynced");
  if (!lyrics) {
    translationButton.hidden = true;
    container.innerHTML = '<p class="lyrics-empty">正在查找歌词</p>';
    return;
  }
  if (!lyrics.lines.length) {
    translationButton.hidden = true;
    container.innerHTML = '<div class="lyrics-empty"><strong>未找到歌词</strong><span>可将同名 .lrc 文件放在歌曲旁边</span></div>';
    if (lyrics.error) {
      container.querySelector("strong").textContent = "歌词加载失败";
      container.querySelector("span").textContent = lyrics.error === "timeout"
        ? "搜索超时，请检查网络后重新查找。"
        : "网络或歌词服务暂时不可用，请稍后重试。";
    }
    const retry = document.createElement("button");
    retry.className = "secondary-button lyric-retry";
    retry.textContent = "重新查找";
    retry.onclick = () => { ensureLyrics(track, true); renderLyrics(track); };
    container.querySelector(".lyrics-empty").append(retry);
    sendLyricsWindowState({
      title: track.title,
      artist: track.artist,
      album: track.album,
      noLyrics: true,
      playing: !AppState.audio.paused
    });
    return;
  }
  // A requestable foreign line is not yet a translation the user can toggle.
  const available = AppState.lyricTranslationEnabled && hasLyricTranslation(track.id, lyrics);
  const showTranslations = available && !hiddenLyricTranslations.has(track.id);
  translationButton.hidden = !available;
  const translationTitle = showTranslations ? "隐藏中文翻译" : "显示中文翻译";
  translationButton.title = translationTitle;
  translationButton.setAttribute("aria-label", translationTitle);
  translationButton.classList.toggle("active", showTranslations);
  if (AppState.lyricTranslationEnabled) ensureLyricTranslation(track);
  container.classList.toggle("unsynced", !lyrics.synced);
  const fragment = document.createDocumentFragment();
  lyrics.lines.forEach((line, lineIndex) => {
    const item = document.createElement(lyrics.synced ? "button" : "p");
    item.className = "lyric-line";
    if (line.start !== null) item.dataset.start = String(line.start);
    const timed = AppState.wordLyricsEnabled && MedoLyricSync.hasNativeLineTiming(line);
    if (timed) item.append(karaokeText(line.text));
    else item.textContent = line.text;
    if (showTranslations) {
      const translationText = lyricTranslationFor(track.id, lyrics, lineIndex);
      if (translationText) {
        const translation = timed ? karaokeText(translationText) : document.createElement("span");
        translation.classList.add("lyric-translation");
        if (timed) translation.classList.add("lyric-translation-karaoke");
        else translation.textContent = translationText;
        item.append(translation);
      }
    }
    if (line.subline?.text) {
      const background = document.createElement("span");
      background.className = "lyric-subline";
      background.textContent = line.subline.text;
      item.append(background);
    }
    fragment.append(item);
    AppState.renderedLyricElements.push(item);
  });
  container.replaceChildren(fragment);
  if (preserveInspection) {
    const lines = AppState.renderedLyricElements.filter(line => line.hasAttribute("data-start"));
    const nextAnchor = lines.find((line) => line.dataset.start === anchor?.dataset.start);
    lyricInspectionOffset = clampLyricInspectionOffset(nextAnchor
      ? anchorPosition - nextAnchor.offsetTop - nextAnchor.offsetHeight / 2 : oldOffset);
    container.style.transform = `translateY(${lyricInspectionOffset}px)`;
    selectedLyricElement = lines.find((line) => line.dataset.start === selectedStart) || null;
    selectedLyricElement?.classList.add("selected");
  }
  updateLyricsAtTime();
}

// Keep the single-line CSS wipe. Wrapped text needs the actual break positions
// of each layer, including centred short rows and translations of different lengths.
const wrappedKaraoke = new Map();
const karaokeLayout = new ResizeObserver(entries => {
  for (const entry of entries) {
    const fill = /** @type {HTMLElement} */ (entry.target);
    const rows = Math.round(entry.contentRect.height / parseFloat(getComputedStyle(fill).lineHeight));
    if (rows < 2 || !entry.contentRect.width) {
      fill.style.removeProperty("clip-path");
      wrappedKaraoke.delete(fill);
      continue;
    }
    const box = fill.getBoundingClientRect();
    const range = document.createRange();
    const cells = [];
    let offset = 0;
    // Match wordProgress's Unicode code points. Percentages cancel the live
    // lyric scale and translation, so animation frames never need layout reads.
    for (const char of fill.textContent) {
      range.setStart(fill.firstChild, offset);
      offset += char.length;
      range.setEnd(fill.firstChild, offset);
      const rect = range.getBoundingClientRect();
      const row = Math.max(0, Math.min(rows - 1, Math.floor((rect.top + rect.height / 2 - box.top) * rows / box.height)));
      cells.push({ x: (rect.left - box.left) * 100 / box.width, width: rect.width * 100 / box.width,
        top: row * 100 / rows, bottom: (row + 1) * 100 / rows });
    }
    wrappedKaraoke.set(fill, cells);
    paintWrappedKaraoke(fill, cells, parseFloat(getComputedStyle(fill).getPropertyValue("--line-progress")) || 0);
  }
});

function observeKaraoke(element) {
  karaokeLayout.disconnect();
  for (const fill of wrappedKaraoke.keys()) fill.style.removeProperty("clip-path");
  wrappedKaraoke.clear();
  for (const fill of element?.querySelectorAll(".lyric-karaoke-fill") || []) karaokeLayout.observe(fill);
}

function paintWrappedKaraoke(fill, cells, progress) {
  const cursor = cells.length * progress / 100;
  const index = Math.floor(cursor);
  const cell = cells[index];
  if (!cell || progress <= 0) {
    fill.style.clipPath = progress > 0 ? "inset(0)" : "inset(0 100% 0 0)";
    return;
  }
  const x = cell.x + cell.width * (cursor - index);
  fill.style.clipPath = `polygon(0 0, 100% 0, 100% ${cell.top}%, ${x}% ${cell.top}%, ${x}% ${cell.bottom}%, 0 ${cell.bottom}%)`;
}

function updateWordHighlight(line, element, position) {
  if (!AppState.wordLyricsEnabled || !element || !MedoLyricSync.hasNativeLineTiming(line)) return;
  const progress = MedoLyricSync.wordProgress(line.words, position);
  const value = progress.toFixed(3) + "%";
  if (element.style.getPropertyValue("--line-progress") === value) return;
  element.style.setProperty("--line-progress", value);
  for (const [fill, cells] of wrappedKaraoke) paintWrappedKaraoke(fill, cells, progress);
}

function syncDesktopLyricsVisibility(visible) {
  desktopLyricsVisible = Boolean(visible);
  const button = document.querySelector("#desktop-lyrics-button");
  button.classList.toggle("active", desktopLyricsVisible);
  button.setAttribute("aria-pressed", String(desktopLyricsVisible));
  button.title = desktopLyricsVisible ? "隐藏桌面歌词" : "显示桌面歌词";
  AppState.lastDesktopLyricsState = null;
  updateLyricsAtTime();
}
window.medo.onLyricsWindowVisibility(syncDesktopLyricsVisibility);

function sendLyricsWindowState(payload) {
  AppState.lastDesktopLyricsState = null;
  window.medo.updateLyricsWindow(payload);
}

/** @param {Track} track @param {LyricTimeline} lyrics @param {number} index @param {number} position */
function updateDesktopLyrics(track, lyrics, index, position) {
  const line = lyrics.lines[index];
  const translation = AppState.lyricTranslationEnabled && !hiddenLyricTranslations.has(track.id)
    ? lyricTranslationFor(track.id, lyrics, index) : null;
  const clock = { position, playing: !AppState.audio.paused, seeking: AppState.audio.seeking, playbackRate: AppState.audio.playbackRate,
    advancing: playbackAdvancing(), clockTime: performance.timeOrigin + performance.now() };
  const state = [track.id, lyrics, index, AppState.wordLyricsEnabled, translation, AppState.desktopLyricPrimaryColor,
    AppState.desktopLyricSecondaryColor, track.title, track.artist, track.album, !AppState.audio.paused];
  if (AppState.lastDesktopLyricsState?.every((value, offset) => value === state[offset])) {
    if (desktopLyricsVisible && AppState.wordLyricsEnabled && MedoLyricSync.hasNativeLineTiming(line)) {
      window.medo.updateLyricsWindow({ positionOnly: true, ...clock });
    }
    return;
  }
  AppState.lastDesktopLyricsState = state;
  window.medo.updateLyricsWindow({
    current: line?.text,
    trackId: track.id,
    lineIndex: index,
    words: AppState.wordLyricsEnabled && MedoLyricSync.hasNativeLineTiming(line) ? line.words.map((word) => ({ start: word.start, end: word.end, text: word.text })) : [],
    currentTranslation: translation,
    subline: line?.subline?.text || null,
    next: lyrics.lines[index + 1]?.text,
    title: track.title,
    artist: track.artist,
    album: track.album,
    primary: AppState.desktopLyricPrimaryColor,
    secondary: AppState.desktopLyricSecondaryColor,
    noLyrics: false,
    ...clock
  });
}

function animateLyricFollow(container, active) {
  const offset = active ? -active.offsetTop - active.offsetHeight / 2 : 0;
  const target = `translateY(${offset}px)`;
  const liveTransform = lyricPresentationSuspended ? "none" : getComputedStyle(container).transform;
  AppState.lyricFollowAnimation?.cancel();
  if (lyricPresentationSuspended || liveTransform === "none") {
    container.style.transform = target;
    lyricPresentationSuspended = false;
    return;
  }
  container.style.transform = target;
  const delta = new DOMMatrixReadOnly(liveTransform).m42 - offset;
  const distance = Math.abs(delta);
  if (distance < .5) return;
  const crossScreen = distance > AppState.lyricsStage.clientHeight;
  AppState.lyricFollowAnimation = container.animate(
    [
      crossScreen ? { transform: `translateY(${offset + Math.sign(delta) * 18}px)`, opacity: .45 } : { transform: liveTransform },
      { transform: target, opacity: 1 }
    ],
    { duration: crossScreen ? 185 : Math.min(345, 215 + distance * .48), easing: "cubic-bezier(.2,.8,.24,1)" }
  );
}

function clearLyricTrails() {
  for (const animation of lyricTrailAnimations.values()) animation.cancel();
  lyricTrailAnimations.clear();
}

function trailUpcomingLyrics(elements, index) {
  // A short line can become current before its preview motion settles.
  const active = elements[index];
  lyricTrailAnimations.get(active)?.cancel();
  lyricTrailAnimations.delete(active);
  for (let depth = 1; depth <= 2; depth++) {
    const line = elements[index + depth];
    if (!line) continue;
    const previous = lyricTrailAnimations.get(line);
    const from = previous ? getComputedStyle(line).translate : "none";
    previous?.cancel();
    const animation = line.animate([
      { translate: from }, { translate: `0 ${depth * 4}px`, offset: .32 }, { translate: "none" }
    ], { duration: 215 + depth * 24, easing: "cubic-bezier(.32,.72,0,1)" });
    lyricTrailAnimations.set(line, animation);
    animation.finished.then(() => {
      if (lyricTrailAnimations.get(line) === animation) lyricTrailAnimations.delete(line);
    }).catch(() => {});
  }
}

function updateLyricsAtTime(frame = false) {
  if (nextLyricTimer !== null) {
    clearTimeout(nextLyricTimer);
    nextLyricTimer = null;
  }
  const track = AppState.tracks[AppState.currentIndex];
  const lyrics = track && AppState.lyricsCache.get(track.id);
  if (AppState.manualLyricDialog.open && track) syncManualLyricPreview(track);
  if (!lyrics?.synced || !lyrics.lines.length) return;
  const position = AppState.audio.currentTime + lyricOffsetMs(track) / 1000;
  const index = lyricIndexAtTime(lyrics.lines, position);
  if (!frame || index !== AppState.activeLyricIndex) {
    renderLyricCalibrationLine(track, lyrics.lines[index]);
    updateDesktopLyrics(track, lyrics, index, position);
  }
  if (AppState.backgroundMode || AppState.currentView !== "player") {
    lyricPresentationSuspended = true;
    // The desktop window interpolates its own fill. Only wake at a line boundary
    // between media events, even when the main window is minimized.
    const next = lyrics.lines[index + 1]?.start;
    if (desktopLyricsVisible && playbackAdvancing() && AppState.audio.playbackRate > 0 && Number.isFinite(next)) {
      nextLyricTimer = setTimeout(updateLyricsAtTime, Math.max(12, (next - .08 - position) * 1000 / AppState.audio.playbackRate));
    }
    return;
  }
  positionLyrics(lyrics, index, position, frame);
}

function positionLyrics(lyrics, index, position, frame = false) {
  if (frame && index === AppState.activeLyricIndex) {
    updateWordHighlight(lyrics.lines[index], AppState.renderedLyricElements[index], position);
    return;
  }
  const container = document.querySelector("#lyrics-lines");
  if (AppState.renderedLyricElements[0]?.parentElement !== container) AppState.renderedLyricElements = [...container.querySelectorAll(".lyric-line")];
  const elements = AppState.renderedLyricElements;
  const active = elements[index];
  if (index === AppState.activeLyricIndex) {
    updateWordHighlight(lyrics.lines[index], active, position);
    if (lyricPresentationSuspended && !AppState.lyricInspectionActive) animateLyricFollow(container, active);
    return;
  }
  // Explicit resets (seeks, calibration and inspection) may leave a prior active row.
  const previousIndex = AppState.activeLyricIndex ?? elements.findIndex(element => element.classList.contains("active"));
  const adjacent = previousIndex >= 0 && index >= 0 && Math.abs(index - previousIndex) === 1;
  AppState.activeLyricIndex = index;
  const first = previousIndex < 0 ? 0 : Math.max(0, Math.min(index, previousIndex) - 1);
  const end = Math.min(elements.length, Math.max(index, previousIndex) + 2);
  for (let itemIndex = first; itemIndex < end; itemIndex++) {
    const element = elements[itemIndex];
    element.classList.toggle("active", itemIndex === index);
    element.classList.toggle("past", itemIndex < index);
    element.classList.toggle("near", Math.abs(itemIndex - index) === 1);
    if (itemIndex !== index && (itemIndex === previousIndex || !adjacent)) element.style.removeProperty("--line-progress");
  }
  observeKaraoke(active);
  updateWordHighlight(lyrics.lines[index], active, position);
  if (!AppState.lyricInspectionActive && (active || (index === -1 && elements.length))) {
    if (adjacent && index > previousIndex && !lyricPresentationSuspended && !AppState.audio.paused && !AppState.audio.seeking) {
      trailUpcomingLyrics(elements, index);
    } else {
      clearLyricTrails();
    }
    animateLyricFollow(container, active);
  }
}

const lyricsLines = document.querySelector("#lyrics-lines");
const lyricLayoutObserver = new ResizeObserver(() => {
  if (AppState.currentView !== "player" || AppState.lyricInspectionActive || lyricsLines.classList.contains("unsynced")) return;
  const active = lyricsLines.querySelector(".lyric-line.active");
  if (active && lyricsLines.style.transform !== `translateY(${-active.offsetTop - active.offsetHeight / 2}px)`) {
    animateLyricFollow(lyricsLines, active);
  }
});
lyricLayoutObserver.observe(lyricsLines);
lyricLayoutObserver.observe(lyricsLines.parentElement);
function freezeLyricFollow() {
  clearLyricTrails();
  const transform = getComputedStyle(lyricsLines).transform;
  const offset = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
  AppState.lyricFollowAnimation?.cancel();
  AppState.lyricFollowAnimation = null;
  lyricsLines.style.transform = `translateY(${offset}px)`;
  return offset;
}

function restoreLyricFollow() {
  clearTimeout(AppState.lyricInspectionRestoreTimer);
  selectedLyricElement?.classList.remove("selected");
  selectedLyricElement = null;
  AppState.lyricInspectionActive = false;
  lyricInspectionOffset = 0;
  AppState.activeLyricIndex = null;
  AppState.lyricsStage.classList.remove("inspecting");
  updateLyricsAtTime();
}

function scheduleLyricFollowRestore() {
  clearTimeout(AppState.lyricInspectionRestoreTimer);
  if (lyricPointerInside || lyricDrag) return;
  AppState.lyricInspectionRestoreTimer = setTimeout(restoreLyricFollow, 5000);
}
AppState.lyricsStage.addEventListener("pointerenter", (event) => {
  if (event.pointerType === "touch") return;
  lyricPointerInside = true;
  clearTimeout(AppState.lyricInspectionRestoreTimer);
});
function leaveLyricStage() {
  lyricPointerInside = false;
  if (AppState.lyricInspectionActive) scheduleLyricFollowRestore();
}
AppState.lyricsStage.addEventListener("pointerleave", leaveLyricStage);
window.addEventListener("blur", leaveLyricStage);
document.querySelector("#restore-lyric-follow").addEventListener("click", restoreLyricFollow);
function lyricInspectionBounds() {
  const firstLine = AppState.renderedLyricElements.find(line => line.hasAttribute("data-start"));
  const lastLine = AppState.renderedLyricElements.findLast(line => line.hasAttribute("data-start"));
  if (!firstLine) return null;
  return {
    max: -(firstLine.offsetTop + firstLine.offsetHeight / 2),
    min: -(lastLine.offsetTop + lastLine.offsetHeight / 2)
  };
}
function clampLyricInspectionOffset(offset) {
  const bounds = lyricInspectionBounds();
  if (!bounds) return offset;
  return Math.max(bounds.min, Math.min(bounds.max, offset));
}
function rubberBandLyricOffset(offset, bounds) {
  if (!bounds) return offset;
  if (offset >= bounds.min && offset <= bounds.max) return offset;
  const over = offset > bounds.max ? offset - bounds.max : offset - bounds.min;
  const limit = Math.min(96, Math.max(48, AppState.lyricsStage.clientHeight * .16));
  const resistance = (limit * Math.abs(over)) / (limit + Math.abs(over) * .55);
  return (offset > bounds.max ? bounds.max : bounds.min) + Math.sign(over) * resistance;
}
function settleLyricDrag(release, samples) {
  const bounds = lyricInspectionBounds();
  if (!bounds) return;
  const current = lyricInspectionOffset;
  const clamped = Math.max(bounds.min, Math.min(bounds.max, current));
  if (Math.abs(current - clamped) > .5) {
    lyricInspectionOffset = clamped;
    lyricsLines.style.transform = `translateY(${clamped}px)`;
    AppState.lyricFollowAnimation = lyricsLines.animate(
      [{ transform: `translateY(${current}px)` }, { transform: `translateY(${clamped}px)` }],
      { duration: release ? 280 : 200, easing: "cubic-bezier(.22,1,.36,1)" }
    );
    return;
  }
  if (!release) return;
  let velocity = 0;
  const last = samples.at(-1);
  if (samples.length >= 2 && last && release.timeStamp - last.t <= 60) {
    const first = samples[0];
    const dt = last.t - first.t;
    if (dt > 4) velocity = Math.max(-3.2, Math.min(3.2, (last.y - first.y) / dt));
  }
  if (Math.abs(velocity) <= .18) return;
  const distance = velocity * 190;
  const projected = current + distance;
  if (projected >= bounds.min && projected <= bounds.max) {
    const duration = Math.round(Math.max(220, Math.min(620, 180 + Math.abs(distance) * .55)));
    lyricInspectionOffset = projected;
    lyricsLines.style.transform = `translateY(${projected}px)`;
    AppState.lyricFollowAnimation = lyricsLines.animate(
      [{ transform: `translateY(${current}px)` }, { transform: `translateY(${projected}px)` }],
      { duration, easing: "cubic-bezier(.16,1,.3,1)" }
    );
  } else {
    const end = Math.max(bounds.min, Math.min(bounds.max, projected));
    const overshoot = Math.sign(projected - end) * Math.min(28, Math.abs(projected - end) * .18);
    lyricInspectionOffset = end;
    lyricsLines.style.transform = `translateY(${end}px)`;
    AppState.lyricFollowAnimation = lyricsLines.animate(
      [
        { transform: `translateY(${current}px)` },
        { offset: .58, transform: `translateY(${end + overshoot}px)` },
        { transform: `translateY(${end}px)` }
      ],
      { duration: 380, easing: "cubic-bezier(.22,1,.36,1)" }
    );
  }
}
AppState.lyricsStage.addEventListener("pointerdown", event => {
  if (lyricDrag || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
  lyricDragged = false;
  if (event.target.closest("button:not(.lyric-line)") ||
      !AppState.lyricsCache.get(AppState.tracks[AppState.currentIndex]?.id)?.synced) return;
  const samples = [{ y: event.clientY, t: event.timeStamp }];
  const { cancel } = watchPointerEnd(AppState.lyricsStage, event.pointerId, release => {
    lyricDrag = null;
    if (lyricDragged) settleLyricDrag(release, samples);
    if (AppState.lyricInspectionActive) scheduleLyricFollowRestore();
  });
  lyricDrag = { id: event.pointerId, startY: event.clientY, startOffset: 0, samples, cancel };
  clearTimeout(AppState.lyricInspectionRestoreTimer);
});
AppState.lyricsStage.addEventListener("pointermove", event => {
  if (event.pointerId !== lyricDrag?.id) return;
  if (!(event.buttons & 1)) return lyricDrag.cancel();
  const delta = event.clientY - lyricDrag.startY;
  if (!lyricDragged) {
    if (Math.abs(delta) <= 5) return;
    lyricDrag.startOffset = freezeLyricFollow();
    lyricDragged = true;
    AppState.lyricInspectionActive = true;
    AppState.lyricsStage.classList.add("inspecting");
    AppState.lyricsStage.setPointerCapture(event.pointerId);
  }
  event.preventDefault();
  const { samples } = lyricDrag;
  samples.push({ y: event.clientY, t: event.timeStamp });
  const cutoff = event.timeStamp - 90;
  while (samples.length > 2 && samples[0].t < cutoff) samples.shift();
  lyricInspectionOffset = rubberBandLyricOffset(lyricDrag.startOffset + delta, lyricInspectionBounds());
  lyricsLines.style.transform = `translateY(${lyricInspectionOffset}px)`;
});
AppState.lyricsStage.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest("button:not(.lyric-line)")) return;
  if (lyricDragged && event.detail) {
    event.preventDefault();
    event.stopPropagation();
    lyricDragged = false;
    return;
  }
  const line = event.target.closest(".lyric-line[data-start]");
  if (!line) return;
  if (selectedLyricElement !== line) {
    lyricInspectionOffset = freezeLyricFollow();
    selectedLyricElement?.classList.remove("selected");
    selectedLyricElement = line;
    selectedLyricElement.classList.add("selected");
    AppState.lyricInspectionActive = true;
    AppState.lyricsStage.classList.add("inspecting");
    scheduleLyricFollowRestore();
    return;
  }
  selectedLyricElement.classList.remove("selected");
  selectedLyricElement = null;
  clearTimeout(AppState.lyricInspectionRestoreTimer);
  AppState.lyricInspectionActive = false;
  AppState.activeLyricIndex = null;
  AppState.lyricsStage.classList.remove("inspecting");
  seekPlaybackTo(Number(line.dataset.start) - lyricOffsetMs(AppState.tracks[AppState.currentIndex]) / 1000);
}, true);
AppState.lyricsStage.addEventListener("wheel", (event) => {
  if (!AppState.lyricsCache.get(AppState.tracks[AppState.currentIndex]?.id)?.synced || event.ctrlKey || !event.deltaY) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? AppState.lyricsStage.clientHeight : 1;
  const delta = event.deltaY * unit * .72;
  const liveOffset = freezeLyricFollow();
  // Reverse immediately instead of finishing the previous wheel movement first.
  if (!AppState.lyricInspectionActive || Math.sign(lyricInspectionOffset - liveOffset) === Math.sign(delta)) {
    lyricInspectionOffset = liveOffset;
  }
  AppState.lyricInspectionActive = true;
  AppState.lyricsStage.classList.add("inspecting");
  lyricInspectionOffset = clampLyricInspectionOffset(lyricInspectionOffset - delta);
  const target = `translateY(${lyricInspectionOffset}px)`;
  lyricsLines.style.transform = target;
  if (Math.abs(lyricInspectionOffset - liveOffset) > .5) {
    AppState.lyricFollowAnimation = lyricsLines.animate(
      [{ transform: `translateY(${liveOffset}px)` }, { transform: target }],
      { duration: 200, easing: "cubic-bezier(.16,1,.3,1)" }
    );
  }
  scheduleLyricFollowRestore();
}, { passive: false });
