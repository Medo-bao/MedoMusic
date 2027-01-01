// A request owns resolution and decoder readiness. currentIndex describes only
// the attached source. Queue, library and navigation code never set this index.
let lastPreviousRestartAt = 0;
let playbackFadePauseTimer = null;
let pendingTrackHistoryId = null;
let lastPlaybackStateSave = 0;
let lastMediaSessionUpdate = 0;
const playbackFailedIds = new Set();
/** @type {{ from: number, to: number, startedAt: number, duration: number } | null} */
let playbackFadeEnvelope = null;

function publishPlaybackState(playing) {
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  AppEvents.emit("playback:state", playing);
}

function setPlaybackFadeEnabled(enabled) {
  AppState.playbackFadeEnabled = Boolean(enabled);
  SettingsStore.set("medo.playbackFadeEnabled", String(AppState.playbackFadeEnabled));
  if (!AppState.playbackFadeEnabled) {
    const shouldPause = AppState.playbackPausePending;
    resetPlaybackFade(shouldPause || AppState.audio.paused ? 0 : 1);
    if (shouldPause) AppState.audio.pause();
  }
}

// All interactive seeks share the same clock boundary, view update and save.
function seekPlaybackTo(seconds) {
  if (!Number.isFinite(seconds)) return;
  const duration = AppState.audio.duration;
  stopListeningTime();
  AppState.audio.currentTime = Math.max(0, Number.isFinite(duration) ? Math.min(seconds, duration) : seconds);
  AppEvents.emit("playback:scrubbed");
  schedulePersist("playback");
}

function playbackFadeValue() {
  if (!playbackFadeEnvelope) return AppState.outputFadeGain?.gain.value ?? 1;
  const { from, to, startedAt, duration } = playbackFadeEnvelope;
  const progress = duration ? Math.max(0, Math.min(1, (AppState.outputAudioContext.currentTime - startedAt) / duration)) : 1;
  return from + (to - from) * progress;
}

function setPlaybackFadeTarget(value, duration = 0) {
  if (!AppState.outputFadeGain) return;
  const now = AppState.outputAudioContext.currentTime;
  const from = playbackFadeValue();
  const gain = AppState.outputFadeGain.gain;
  if (duration > 0) {
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(from, now);
    gain.linearRampToValueAtTime(value, now + duration);
  } else {
    // An immediate transport change supersedes all earlier automation. A
    // scheduled value alone can still read as the old gain until the next buffer.
    gain.cancelScheduledValues(0);
    gain.value = value;
  }
  playbackFadeEnvelope = { from, to: value, startedAt: now, duration };
}

function resetPlaybackFade(value = 1) {
  clearTimeout(playbackFadePauseTimer);
  playbackFadePauseTimer = null;
  AppState.playbackPausePending = false;
  setPlaybackFadeTarget(value);
}

function resumePlayback() {
  ensureAudioProcessing();
  if (AppState.playbackPausePending) {
    clearTimeout(playbackFadePauseTimer);
    playbackFadePauseTimer = null;
    AppState.playbackPausePending = false;
    setPlaybackFadeTarget(1, AppState.playbackFadeEnabled ? .24 : 0);
    publishPlaybackState(true);
  } else if (AppState.audio.paused) {
    resetPlaybackFade(AppState.playbackFadeEnabled ? 0 : 1);
  }
  return AppState.audio.play();
}

function pausePlayback() {
  if (AppState.pendingTrackPlayback) {
    AppState.pendingTrackPlayback.shouldPlay = false;
    publishPlaybackState(false);
  }
  if (AppState.audio.paused || AppState.playbackPausePending) return;
  if (!AppState.playbackFadeEnabled || !AppState.outputFadeGain || AppState.outputAudioContext.state !== "running" || AppState.audio.ended) {
    // Gate the final output as well as the media element; queued media frames
    // and effect tails must not keep sounding after an immediate pause.
    resetPlaybackFade(0);
    AppState.audio.pause();
    return;
  }
  AppState.playbackPausePending = true;
  setPlaybackFadeTarget(0, .24);
  publishPlaybackState(false);
  playbackFadePauseTimer = setTimeout(() => {
    // Let the media event settle the fade, including a natural end during it.
    if (AppState.playbackPausePending) AppState.audio.pause();
  }, 240);
}

function recoverPlaybackFailure(track, shouldPlay = AppState.pendingTrackPlayback?.shouldPlay ?? (!AppState.audio.paused || !AppState.audio.src)) {
  if (!track || playbackFailedIds.has(track.id)) return;
  playbackFailedIds.add(track.id);
  const queue = AppState.playbackQueueIds.map(trackById).filter(Boolean);
  const start = queue.findIndex((item) => item.id === track.id);
  const listOnce = AppState.playMode === "list-once";
  const limit = listOnce ? queue.length - start - 1 : queue.length;
  for (let offset = 1; offset <= limit; offset += 1) {
    const candidate = queue[(start + offset) % queue.length];
    if (!playbackFailedIds.has(candidate.id)) {
      showPlaybackError(track);
      playTrack(trackIndexById(candidate.id), true, false, shouldPlay);
      return;
    }
  }
  showPlaybackError(track, listOnce ? "后续没有可播放的歌曲" : "队列中没有可播放的文件");
}

function startShuffledPlayback(shuffleQueueOrder = false) {
  const ids = visibleTracks().map(track => track.id);
  if (!ids.length) return;
  const first = prepareShuffledQueue(ids, shuffleQueueOrder);
  playbackFailedIds.clear();
  return playTrack(trackIndexById(first), true);
}

function removeTrackFromPlaybackQueue(trackId) {
  const currentId = playbackTargetId();
  const shouldPlay = playbackIntent();
  const removed = dropQueueTrack(trackId);
  if (!removed) return;
  AppEvents.emit("queue:removed", trackId, removed.replacement);
  if (trackId !== currentId) return;
  const index = trackIndexById(removed.replacement);
  if (index >= 0) return playTrack(index, true, false, shouldPlay);
  clearCurrentPlayback();
  persist("playback");
}

function clearPlaybackQueue() {
  const queue = AppState.playbackQueueIds;
  const next = AppState.playNextIds;
  const { track, currentTime } = capturePlaybackPosition();
  replacePlaybackQueue([]);
  clearCurrentPlayback();
  playbackFailedIds.clear();
  resetShuffle();
  lastPreviousRestartAt = 0;
  persist(["queue", "playback"]);
  if (!queue.length) return;
  const clearedAt = AppState.playbackGeneration;
  showActionFeedback(`已清空播放队列 · ${queue.length} 首`, async () => {
    if (AppState.playbackGeneration !== clearedAt || AppState.playbackQueueIds.length) {
      showActionFeedback("播放队列已更新，已保留新队列");
      return;
    }
    const available = trackPositions();
    const restored = queue.filter(id => available.has(id));
    if (!restored.length) return showActionFeedback("原队列中的歌曲已移出音乐库");
    replacePlaybackQueue(restored, next);
    persist("queue");
    showActionFeedback(`已恢复 ${restored.length} 首歌曲`);
    if (track && restored.includes(track.id)) await restorePausedTrack(track.id, currentTime);
  });
}

/** @param {PlaybackRequest | null} request */
function setPendingTrack(request) {
  // Retire the old event listeners immediately, including a stalled decoder.
  AppState.pendingTrackPlayback?.cancelLoad?.();
  AppState.pendingTrackPlayback = request;
  AppEvents.emit("playback:pending", Boolean(request));
}

/** @param {PlaybackRequest} request @param {string} path */
async function resolveTrackSource(request, path) {
  // IPC itself may finish later. Stop awaiting it immediately on skip/clear.
  /** @type {Promise<null>} */
  const cancelled = new Promise(resolve => { request.cancelLoad = () => resolve(null); });
  try {
    return await Promise.race([window.medo.resolveMediaSource(path), cancelled]);
  } catch {
    return null;
  } finally {
    request.cancelLoad = null;
  }
}

/** @param {PlaybackRequest} request */
function waitForPlayableTrack(request) {
  const audio = AppState.audio;
  if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return true;
  return new Promise(resolve => {
    const finish = ready => {
      clearTimeout(timeout);
      audio.removeEventListener("canplay", onReady);
      audio.removeEventListener("error", onError);
      request.cancelLoad = null;
      resolve(ready);
    };
    const onReady = () => finish(true);
    const onError = () => finish(false);
    const timeout = setTimeout(onError, 10000);
    request.cancelLoad = onError;
    audio.addEventListener("canplay", onReady);
    audio.addEventListener("error", onError);
  });
}

async function playTrack(index, preserveQueue = false, preservePreviousNavigation = false, shouldPlay = true) {
  const requestedTrack = AppState.tracks[index];
  if (!requestedTrack) return;
  ensureAudioProcessing();
  if (!preserveQueue) playbackFailedIds.clear();
  else playbackFailedIds.delete(requestedTrack.id);
  prepareTrackQueue(requestedTrack.id, preserveQueue);
  return switchPlaybackSource(requestedTrack, { shouldPlay, preservePreviousNavigation });
}

async function restorePausedTrack(trackId, position) {
  const track = trackById(trackId);
  if (!track) return;
  prepareTrackQueue(trackId, true);
  await switchPlaybackSource(track, { shouldPlay: false, position: Number.isFinite(position) && position > 0 ? position : 0 });
}

/**
 * @param {Track} requestedTrack
 * @param {{shouldPlay: boolean, preservePreviousNavigation?: boolean, position?: number}} options
 */
async function switchPlaybackSource(requestedTrack, { shouldPlay, preservePreviousNavigation, position }) {
  const restoring = position !== undefined;
  AppState.playbackGeneration++;
  /** @type {PlaybackRequest} */
  const request = { trackId: requestedTrack.id, shouldPlay, restorePosition: position, cancelLoad: null };
  setPendingTrack(request);
  AppEvents.emit("playback:state", shouldPlay);
  const resolvedSource = await resolveTrackSource(request, requestedTrack.path);
  if (request !== AppState.pendingTrackPlayback) return;
  const index = trackIndexById(request.trackId);
  const track = AppState.tracks[index];
  if (!track || !resolvedSource) {
    if (track && !restoring) recoverPlaybackFailure(track);
    finishTrackSwitch(request);
    return;
  }

  resetPlaybackFade(0);
  stopListeningTime();
  AppState.audio.pause();
  if (request !== AppState.pendingTrackPlayback) return;
  AppState.currentIndex = index;
  pendingTrackHistoryId = restoring ? null : track.id;
  if (!preservePreviousNavigation) lastPreviousRestartAt = 0;
  AppState.audio.src = resolvedSource;
  applyOutputVolume();
  AppState.audio.load();
  const readiness = waitForPlayableTrack(request);
  loadMetadata(track).catch(() => {});
  // Publish the attached source before the decoder can stall or be superseded.
  AppEvents.emit("playback:selected", track);
  const ready = await readiness;
  if (request !== AppState.pendingTrackPlayback) return;
  // Rebuilding the library can replace a track object during canplay.
  const active = AppState.tracks[AppState.currentIndex];
  if (active?.id !== request.trackId) return finishTrackSwitch(request);
  if (!ready) {
    if (!restoring) recoverPlaybackFailure(active);
    if (AppState.pendingTrackPlayback !== request) return;
    pendingTrackHistoryId = null;
    finishTrackSwitch(request);
  } else {
    if (position > 0) {
      const duration = AppState.audio.duration;
      AppState.audio.currentTime = Number.isFinite(duration) ? Math.min(position, Math.max(0, duration - .1)) : position;
    }
    setPendingTrack(null);
    if (request.shouldPlay) startPlayback(active);
    else if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  }
  schedulePersist("playback");
}

/** @param {PlaybackRequest} request */
function finishTrackSwitch(request) {
  if (AppState.pendingTrackPlayback !== request) return;
  // If a pending destination disappears, keep the outgoing source only
  // while it still belongs to the queue. It may have been removed separately.
  const current = AppState.tracks[AppState.currentIndex];
  if (current && !AppState.playbackQueueIds.includes(current.id)) {
    clearCurrentPlayback();
    schedulePersist("playback");
    return;
  }
  setPendingTrack(null);
  const playing = playbackIntent() && !AppState.audio.ended;
  publishPlaybackState(playing);
  if (AppState.currentIndex < 0) AppEvents.emit("playback:empty");
}

function playbackIntent() {
  return AppState.pendingTrackPlayback?.shouldPlay ??
    Boolean(AppState.audio.src && !AppState.audio.paused && !AppState.playbackPausePending);
}

function startPlayback(track) {
  const generation = AppState.playbackGeneration;
  resumePlayback().then(() => {
    if (generation === AppState.playbackGeneration && track) playbackFailedIds.delete(track.id);
  }).catch((error) => {
    if (generation === AppState.playbackGeneration && error?.name !== "AbortError") recoverPlaybackFailure(track, true);
  });
}

function togglePlayback() {
  if (playbackIntent()) pausePlayback();
  else requestPlayback();
}

function playDefaultQueue() {
  // Starting from the transport must preserve the same order as picking the first row.
  const visible = visibleTracks().filter(track => !track.transient);
  const tracks = visible.length ? visible : AppState.tracks.filter(track => !track.transient);
  if (!tracks.length) return AppEvents.emit("playback:no-tracks");
  replacePlaybackQueue(tracks.map(track => track.id));
  return playTrack(trackIndexById(tracks[0].id), true);
}

function requestPlayback() {
  if (AppState.pendingTrackPlayback) {
    AppState.pendingTrackPlayback.shouldPlay = true;
    publishPlaybackState(true);
    return;
  }
  playbackFailedIds.clear();
  if (!AppState.audio.src) {
    const indexes = trackPositions();
    const firstQueuedId = AppState.playbackQueueIds.find(id => indexes.has(id));
    if (firstQueuedId !== undefined) return playTrack(indexes.get(firstQueuedId), true);
    return playDefaultQueue();
  } else if (AppState.audio.paused || AppState.playbackPausePending) {
    startPlayback(AppState.tracks[AppState.currentIndex]);
  }
}

// Reindex by ID after a catalog mutation. Retire only the source/request that
// disappeared: the outgoing audio and a still-resolving destination can differ.
/** @param {string | undefined} currentId @param {ReadonlyMap<string, number>} indexes */
function reconcilePlayback(currentId, indexes) {
  const pending = AppState.pendingTrackPlayback;
  AppState.currentIndex = indexes.get(currentId) ?? -1;
  const lostCurrent = currentId != null && AppState.currentIndex < 0;
  const lostDestination = pending && !indexes.has(pending.trackId);
  if (!lostCurrent && !lostDestination) return;
  schedulePersist("playback");
  if (lostDestination) {
    if (lostCurrent) return clearCurrentPlayback();
    AppState.playbackGeneration++;
    finishTrackSwitch(pending);
    return;
  }
  if (pending) releasePlaybackSource();
  else clearCurrentPlayback();
}

function clearCurrentPlayback() {
  AppState.playbackGeneration++;
  setPendingTrack(null);
  releasePlaybackSource();
  AppEvents.emit("playback:empty");
}

function releasePlaybackSource() {
  pendingTrackHistoryId = null;
  resetPlaybackFade(0);
  stopListeningTime();
  AppState.audio.pause();
  AppState.audio.removeAttribute("src");
  AppState.audio.load();
  AppState.currentIndex = -1;
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = "paused";
    navigator.mediaSession.metadata = null;
  }
  AppEvents.emit("playback:cleared");
  AppEvents.emit("playback:state", playbackIntent());
}

function nextTrack(direction = 1) {
  const indexes = trackPositions();
  const ids = AppState.playbackQueueIds.filter(id => indexes.has(id));
  if (!ids.length) return direction > 0 ? playDefaultQueue() : undefined;

  const currentId = playbackTargetId();
  let continuingPrevious = false;
  if (direction < 0 && currentId && !AppState.audio.paused && !AppState.pendingTrackPlayback) {
    const now = Date.now();
    continuingPrevious = lastPreviousRestartAt > 0 && now - lastPreviousRestartAt <= 3000;
    lastPreviousRestartAt = now;
    if (!continuingPrevious) {
      seekPlaybackTo(0);
      return;
    }
  } else lastPreviousRestartAt = 0;

  let nextId;
  if (AppState.playMode === "shuffle" && ids.length > 1) {
    nextId = nextShuffledId(ids, currentId, direction);
  } else {
    const current = ids.indexOf(currentId);
    const next = current < 0 ? (direction < 0 ? ids.length - 1 : 0) : (current + direction + ids.length) % ids.length;
    nextId = ids[next];
  }
  if (nextId !== undefined) return playTrack(indexes.get(nextId), true, continuingPrevious);
}

async function restorePlaybackState() {
  const saved = window.MedoProfileRecords.playback(SettingsStore.getJson("medo.playbackState", {}));
  if (saved.volume !== undefined) setPlaybackVolume(saved.volume);
  setOutputMuted(saved.muted);
  return restorePausedTrack(saved.trackId, saved.currentTime);
}

function setPlaybackVolume(value) {
  AppState.desiredVolume = Math.min(1, Math.max(0, value));
  applyOutputVolume();
  AppEvents.emit("playback:volume");
}

function syncMediaPosition(position = AppState.audio.currentTime) {
  const session = navigator.mediaSession;
  if (!session?.setPositionState) return;
  const { duration, playbackRate, error } = AppState.audio;
  lastMediaSessionUpdate = performance.now();
  if (error || !Number.isFinite(duration) || duration <= 0 || !playbackRate) {
    session.setPositionState();
    return;
  }
  session.setPositionState({ duration, playbackRate, position: Math.min(position, duration) });
}

function updateMediaSession(track) {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    album: track.album,
    artist: track.artist || "未知艺术家",
    artwork: track.cover ? [{ src: track.cover }] : []
  });
}

let playbackWaiting = false;
function playbackAdvancing() {
  return !AppState.audio.paused && !AppState.audio.seeking && !AppState.audio.ended && !playbackWaiting && AppState.audio.readyState >= 2;
}

// Bind audio events only after the controller and views have been loaded.
function bindPlaybackEvents() {
  for (const name of ["playing", "waiting", "seeking", "seeked", "pause", "ratechange", "ended", "emptied", "error"]) {
    AppState.audio.addEventListener(name, () => {
      if (name === "waiting" || name === "error") playbackWaiting = true;
      if (name === "playing" || name === "emptied" || name === "seeked") playbackWaiting = false;
      AppEvents.emit("playback:clock", name);
    });
  }
  for (const name of ["durationchange", "seeked", "ratechange", "pause", "emptied", "error"]) {
    AppState.audio.addEventListener(name, () => syncMediaPosition());
  }
  AppState.audio.addEventListener("play", () => {
    publishPlaybackState(playbackIntent());
  });
  AppState.audio.addEventListener("pause", () => {
    if (!AppState.audio.paused) return;
    // On natural completion Chromium delivers pause before ended. Preserve an
    // explicit fade-out request until ended can distinguish it from auto-advance.
    if (!AppState.audio.ended || !AppState.playbackPausePending) resetPlaybackFade(0);
    if (AppState.pendingTrackPlayback?.shouldPlay) return;
    publishPlaybackState(false);
    schedulePersist("playback");
  });
  AppState.audio.addEventListener("timeupdate", () => {
    const now = performance.now();
    const { currentTime } = AppState.audio;
    if (now - lastPlaybackStateSave > 5000) {
      lastPlaybackStateSave = now;
      persistPlaybackState(currentTime);
    } else {
      accumulateListeningTime(currentTime);
    }
    if (now - lastMediaSessionUpdate > 1000) syncMediaPosition(currentTime);
  });
  AppState.audio.addEventListener("playing", () => {
    if (AppState.playbackFadeEnabled && !AppState.playbackPausePending) setPlaybackFadeTarget(1, .24);
    startListeningTime();
    const track = AppState.tracks[AppState.currentIndex];
    if (!AppState.audio.paused && track && pendingTrackHistoryId === track.id) {
      pendingTrackHistoryId = null;
      recordTrackPlayback(track);
    }
  });
  AppState.audio.addEventListener("seeked", startListeningTime);
  AppState.audio.addEventListener("ratechange", () => accumulateListeningTime());
  ["pause", "waiting", "seeking", "ended", "emptied", "error", "abort"].forEach(eventName => {
    AppState.audio.addEventListener(eventName, stopListeningTime);
  });
  AppState.audio.addEventListener("ended", () => {
    if (AppState.playbackPausePending) return resetPlaybackFade(0);
    if (AppState.pendingTrackPlayback) return;
    if (AppState.playMode === "repeat-one") return playTrack(AppState.currentIndex, true);
    if (AppState.playMode === "list-once") {
      const queueIndex = AppState.playbackQueueIds.indexOf(AppState.tracks[AppState.currentIndex]?.id);
      if (queueIndex < 0 || queueIndex >= AppState.playbackQueueIds.length - 1) return;
    }
    nextTrack();
  });
  AppState.audio.addEventListener("error", () => {
    if (!AppState.pendingTrackPlayback) recoverPlaybackFailure(AppState.tracks[AppState.currentIndex]);
  });
}
