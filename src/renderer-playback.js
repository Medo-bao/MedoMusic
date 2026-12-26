// Renderer playback. Loaded before renderer.js; shares its application state.

function formatListeningTime(milliseconds) {
  const totalMinutes = Math.floor(milliseconds / 60000);
  const hours = Math.floor(totalMinutes / 60);
  return `${hours} 小时 ${String(totalMinutes % 60).padStart(2, "0")} 分钟`;
}

function updateListeningTimeDisplay() {
  const formatted = formatListeningTime(AppState.listeningTimeMs);
  for (const id of ["recent-listening-time", "settings-listening-time"]) {
    const label = document.getElementById(id);
    if (label.textContent !== formatted) label.textContent = formatted;
  }
  document.querySelector("#reset-listening-time").disabled = AppState.listeningTimeMs <= 0;
  if (AppState.currentView === "settings") renderListeningCalendar();
}

function recordListeningTime(milliseconds, endedAt = Date.now()) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0 || !Number.isFinite(endedAt)) return;
  const duration = Math.floor(milliseconds + AppState.listeningFractionalMs);
  const end = Math.floor(endedAt);
  if (!Number.isFinite(new Date(end - duration).getTime()) || !Number.isFinite(new Date(end).getTime())) return;
  AppState.listeningFractionalMs = milliseconds + AppState.listeningFractionalMs - duration;
  let cursor = end - duration;
  while (cursor < end) {
    const date = new Date(cursor);
    const key = listeningDateKey(date);
    date.setHours(24, 0, 0, 0);
    const next = Math.min(end, date.getTime());
    AppState.listeningDailyMs[key] = (AppState.listeningDailyMs[key] || 0) + next - cursor;
    AppState.listeningTimeMs += next - cursor;
    cursor = next;
  }
}

function compactListeningTime(milliseconds) {
  if (!milliseconds) return "—";
  const minutes = Math.floor(milliseconds / 60000);
  if (minutes < 1) return "不足 1 分";
  if (minutes < 60) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}`;
}

function showListeningMonth(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || Number(month.slice(0, 4)) < 1) {
    return;
  }
  const today = listeningDateKey(new Date());
  AppState.listeningCalendarMonth = month > today.slice(0, 7) ? today.slice(0, 7) : month;
  if (!AppState.listeningSelectedDate.startsWith(AppState.listeningCalendarMonth)) {
    AppState.listeningSelectedDate = AppState.listeningCalendarMonth === today.slice(0, 7) ? today : `${AppState.listeningCalendarMonth}-01`;
  }
  renderListeningCalendar();
}

function positionListeningMonthPicker() {
  const picker = document.querySelector("#listening-month-picker");
  const anchor = document.querySelector("#listening-calendar-month").getBoundingClientRect();
  const width = picker.offsetWidth, height = picker.offsetHeight;
  const left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8));
  const below = anchor.bottom + height + 16 <= innerHeight;
  const top = below ? anchor.bottom + 8 : Math.max(8, anchor.top - height - 8);
  picker.style.transformOrigin = `${Math.max(0, Math.min(width, anchor.left + anchor.width / 2 - left))}px ${below ? "top" : "bottom"}`;
  picker.style.setProperty("--menu-y", below ? "-4px" : "4px");
  picker.style.left = `${left}px`;
  picker.style.top = `${top}px`;
}

function renderListeningMonthPicker() {
  const today = listeningDateKey(new Date());
  const yearInput = document.querySelector("#listening-picker-year");
  yearInput.value = AppState.listeningPickerYear;
  yearInput.max = today.slice(0, 4);
  document.querySelector("#listening-picker-previous-year").disabled = AppState.listeningPickerYear <= 1;
  document.querySelector("#listening-picker-next-year").disabled = AppState.listeningPickerYear >= Number(today.slice(0, 4));
  const grid = document.querySelector("#listening-picker-months");
  if (!grid.children.length) {
    for (let month = 1; month <= 12; month += 1) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `${month} 月`;
      button.addEventListener("click", () => {
        showListeningMonth(`${String(AppState.listeningPickerYear).padStart(4, "0")}-${String(month).padStart(2, "0")}`);
        document.querySelector("#listening-month-picker").hidePopover();
        document.querySelector("#listening-calendar-month").focus({ preventScroll: true });
      });
      grid.append(button);
    }
  }
  for (const [index, button] of [...grid.children].entries()) {
    const key = `${String(AppState.listeningPickerYear).padStart(4, "0")}-${String(index + 1).padStart(2, "0")}`;
    button.dataset.listeningMonth = key;
    button.setAttribute("aria-label", `${AppState.listeningPickerYear} 年 ${index + 1} 月`);
    button.setAttribute("aria-pressed", String(key === AppState.listeningCalendarMonth));
    if (key === today.slice(0, 7)) button.setAttribute("aria-current", "date");
    else button.removeAttribute("aria-current");
    button.disabled = key > today.slice(0, 7);
  }
}

function moveListeningMonth(offset) {
  const date = new Date(`${AppState.listeningCalendarMonth}-01T12:00:00`);
  date.setMonth(date.getMonth() + offset);
  showListeningMonth(listeningDateKey(date).slice(0, 7));
}

function scheduleListeningCalendarRollover() {
  clearTimeout(AppState.listeningCalendarRolloverTimer);
  const nextDay = new Date();
  nextDay.setHours(24, 0, 0, 0);
  AppState.listeningCalendarRolloverTimer = setTimeout(() => {
    updateListeningTimeDisplay();
    scheduleListeningCalendarRollover();
  }, nextDay.getTime() - Date.now() + 50);
}

function renderListeningCalendar() {
  const today = listeningDateKey(new Date());
  if (today !== AppState.listeningCalendarToday) {
    if (AppState.listeningSelectedDate === AppState.listeningCalendarToday) {
      AppState.listeningSelectedDate = today;
      AppState.listeningCalendarMonth = today.slice(0, 7);
    }
    AppState.listeningCalendarToday = today;
  }
  const [year, month] = AppState.listeningCalendarMonth.split("-").map(Number);
  let monthMilliseconds = 0;
  let yearMilliseconds = 0;
  const monthDays = [];
  for (const [key, milliseconds] of Object.entries(AppState.listeningDailyMs)) {
    if (key.startsWith(AppState.listeningCalendarMonth)) {
      monthMilliseconds += milliseconds;
      monthDays.push([key, Math.floor(milliseconds / 60000), milliseconds > 0]);
    }
    if (key.startsWith(`${String(year).padStart(4, "0")}-`)) yearMilliseconds += milliseconds;
  }
  const signature = JSON.stringify([today, AppState.listeningCalendarMonth, AppState.listeningSelectedDate, monthDays,
    Math.floor(monthMilliseconds / 60000), Math.floor(yearMilliseconds / 60000)]);
  if (signature === AppState.listeningCalendarSignature) return;
  AppState.listeningCalendarSignature = signature;
  const grid = document.querySelector("#listening-calendar");
  if (grid.dataset.month !== AppState.listeningCalendarMonth) {
    grid.dataset.month = AppState.listeningCalendarMonth;
    const cells = document.createDocumentFragment();
    const firstDay = new Date(`${AppState.listeningCalendarMonth}-01T12:00:00`);
    const offset = (firstDay.getDay() + 6) % 7;
    const lastDay = new Date(firstDay);
    lastDay.setMonth(lastDay.getMonth() + 1, 0);
    const days = lastDay.getDate();
    const slots = Math.ceil((offset + days) / 7) * 7;
    for (let index = 0; index < slots; index += 1) {
      const day = index - offset + 1;
      if (day < 1 || day > days) {
        const blank = document.createElement("span");
        blank.setAttribute("aria-hidden", "true");
        cells.append(blank);
        continue;
      }
      const button = document.createElement("button");
      button.className = "listening-calendar-day";
      button.dataset.listeningDate = `${AppState.listeningCalendarMonth}-${String(day).padStart(2, "0")}`;
      button.innerHTML = `<span>${day}</span><small></small>`;
      button.addEventListener("click", () => {
        AppState.listeningSelectedDate = button.dataset.listeningDate;
        renderListeningCalendar();
      });
      cells.append(button);
    }
    grid.replaceChildren(cells);
  }
  for (const button of grid.querySelectorAll("[data-listening-date]")) {
    const key = button.dataset.listeningDate;
    const milliseconds = AppState.listeningDailyMs[key] || 0;
    const formatted = compactListeningTime(milliseconds);
    const label = button.querySelector("small");
    if (label.textContent !== formatted) label.textContent = formatted;
    button.classList.toggle("has-listening", milliseconds > 0);
    button.classList.toggle("selected", key === AppState.listeningSelectedDate);
    button.setAttribute("aria-pressed", String(key === AppState.listeningSelectedDate));
    if (key === today) button.setAttribute("aria-current", "date");
    else button.removeAttribute("aria-current");
    button.disabled = key > today;
    button.setAttribute("aria-label", `${key}，听歌 ${formatListeningTime(milliseconds)}`);
  }
  const monthLabel = `${year}年${String(month).padStart(2, "0")}月`;
  document.querySelector("#listening-calendar-month-label").textContent = monthLabel;
  document.querySelector("#listening-calendar-month").setAttribute("aria-label", `选择统计月份，当前 ${monthLabel}`);
  document.querySelector("#listening-calendar-previous").disabled = AppState.listeningCalendarMonth === "0001-01";
  document.querySelector("#listening-calendar-next").disabled = AppState.listeningCalendarMonth >= today.slice(0, 7);
  document.querySelector("#listening-day-label").textContent = AppState.listeningSelectedDate === today ? "今日" : `${Number(AppState.listeningSelectedDate.slice(5, 7))} 月 ${Number(AppState.listeningSelectedDate.slice(8))} 日`;
  document.querySelector("#listening-month-label").textContent = AppState.listeningCalendarMonth === today.slice(0, 7) ? "本月" : `${month} 月`;
  document.querySelector("#listening-year-label").textContent = String(year) === today.slice(0, 4) ? "今年" : `${year} 年`;
  for (const [id, milliseconds] of [
    ["listening-day-time", AppState.listeningDailyMs[AppState.listeningSelectedDate] || 0],
    ["listening-month-time", monthMilliseconds],
    ["listening-year-time", yearMilliseconds]
  ]) {
    const label = document.getElementById(id);
    const formatted = formatListeningTime(milliseconds);
    if (label.textContent !== formatted) label.textContent = formatted;
  }
}

function accumulateListeningTime() {
  if (AppState.listeningPosition === null) return;
  const position = AppState.audio.currentTime;
  // The media clock stops during buffering and sleep. Seeking never counts as
  // listening, while replaying a section counts again after playback resumes.
  const previousMinute = Math.floor(AppState.listeningTimeMs / 60000);
  if (!AppState.audio.seeking && position > AppState.listeningPosition && AppState.listeningPlaybackRate > 0) {
    recordListeningTime((position - AppState.listeningPosition) * 1000 / AppState.listeningPlaybackRate);
  }
  AppState.listeningPosition = position;
  AppState.listeningPlaybackRate = AppState.audio.playbackRate;
  updateListeningTimeDisplay();
  if (Math.floor(AppState.listeningTimeMs / 60000) !== previousMinute) storeListeningDays(AppState.listeningDailyMs);
}
AppEvents.on("listening:accumulate", () => accumulateListeningTime());

function seekPlaybackTo(seconds) {
  accumulateListeningTime();
  AppState.audio.currentTime = seconds;
}

function startListeningTime() {
  if (AppState.audio.paused || AppState.audio.ended || AppState.audio.seeking || AppState.audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return;
  accumulateListeningTime();
  AppState.listeningPosition = AppState.audio.currentTime;
  AppState.listeningPlaybackRate = AppState.audio.playbackRate;
}

function stopListeningTime() {
  accumulateListeningTime();
  AppState.listeningPosition = null;
  persistListeningTime();
}

function resetListeningTime() {
  accumulateListeningTime();
  if (!storeListeningDays({})) return false;
  AppState.listeningTimeMs = 0;
  AppState.listeningDailyMs = {};
  AppState.listeningFractionalMs = 0;
  if (AppState.listeningPosition !== null) AppState.listeningPosition = AppState.audio.currentTime;
  updateListeningTimeDisplay();
  return true;
}

function playbackFadeValue() {
  if (!AppState.playbackFadeEnvelope) return AppState.outputFadeGain?.gain.value ?? 1;
  const { from, to, startedAt, duration } = AppState.playbackFadeEnvelope;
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
  AppState.playbackFadeEnvelope = { from, to: value, startedAt: now, duration };
}

function resetPlaybackFade(value = 1) {
  clearTimeout(AppState.playbackFadePauseTimer);
  AppState.playbackFadePauseTimer = null;
  AppState.playbackPausePending = false;
  setPlaybackFadeTarget(value);
}

function resumePlayback() {
  ensureAudioProcessing();
  if (AppState.playbackPausePending) {
    clearTimeout(AppState.playbackFadePauseTimer);
    AppState.playbackFadePauseTimer = null;
    AppState.playbackPausePending = false;
    setPlaybackFadeTarget(1, AppState.playbackFadeEnabled ? .24 : 0);
    updatePlayButtonState(true);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
  } else if (AppState.audio.paused) {
    resetPlaybackFade(AppState.playbackFadeEnabled ? 0 : 1);
  }
  return AppState.audio.play();
}

function pausePlayback() {
  if (AppState.pendingTrackPlayback) {
    AppState.pendingTrackPlayback.shouldPlay = false;
    updatePlayButtonState(false);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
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
  updatePlayButtonState(false);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  AppState.playbackFadePauseTimer = setTimeout(() => {
    if (!AppState.playbackPausePending) return;
    AppState.audio.pause();
    resetPlaybackFade(0);
  }, 240);
}

function showPlaybackError(track, message = "播放失败，已自动跳到下一首") {
  let toast = document.querySelector("#playback-error-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "playback-error-toast";
    toast.className = "playback-error-toast";
    document.body.append(toast);
  }
  const mediaError = AppState.audio.error;
  const errorNames = { 1: "播放已中止", 2: "文件读取错误", 3: "音频解码失败", 4: "格式不受支持" };
  const detail = mediaError ? `（${errorNames[mediaError.code] || `错误 ${mediaError.code}`}）` : "";
  toast.textContent = `${track?.title || "歌曲"}：${message}${detail}`;
  toast.classList.add("visible");
  clearTimeout(showPlaybackError.timer);
  showPlaybackError.timer = setTimeout(() => toast.classList.remove("visible"), 4200);
}

function recoverPlaybackFailure(track, shouldPlay = AppState.pendingTrackPlayback?.shouldPlay ?? (!AppState.audio.paused || !AppState.audio.src)) {
  if (!track || AppState.playbackFailedIds.has(track.id)) return;
  AppState.playbackFailedIds.add(track.id);
  const tracksById = new Map(AppState.tracks.map((item) => [item.id, item]));
  const queue = AppState.playbackQueueIds.map((id) => tracksById.get(id)).filter(Boolean);
  const start = queue.findIndex((item) => item.id === track.id);
  const listOnce = AppState.playMode === "list-once";
  const limit = listOnce ? queue.length - start - 1 : queue.length;
  for (let offset = 1; offset <= limit; offset += 1) {
    const candidate = queue[(start + offset) % queue.length];
    if (!AppState.playbackFailedIds.has(candidate.id)) {
      showPlaybackError(track);
      playTrack(AppState.tracks.findIndex((item) => item.id === candidate.id), true, false, shouldPlay);
      return;
    }
  }
  showPlaybackError(track, listOnce ? "后续没有可播放的歌曲" : "队列中没有可播放的文件");
}

function replacePlaybackQueue(ids) {
  AppState.playbackQueueIds = ids;
  AppState.playNextIds = [];
}

function shuffleTrackIds(ids) {
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

function startShuffledPlayback(shuffleQueueOrder = false) {
  const ids = visibleTracks().map(track => track.id);
  if (!ids.length) return;
  const order = shuffleTrackIds([...ids]);
  const first = order[0];
  replacePlaybackQueue(shuffleQueueOrder ? order : ids);
  AppState.playbackFailedIds.clear();
  AppState.playMode = "shuffle";
  AppState.shuffleQueueSignature = [...ids].sort().join("\u001f");
  AppState.shuffleHistoryIds = [first];
  AppState.shuffleHistoryIndex = 0;
  AppState.shuffleRemainingIds = order.slice(1).reverse();
  updatePlayModeButton();
  schedulePersist(["queue", "settings"]);
  return playTrack(AppState.tracks.findIndex(track => track.id === first), true);
}

function playbackTargetId() {
  return AppState.pendingTrackPlayback?.trackId ?? AppState.tracks[AppState.currentIndex]?.id;
}

function enqueueTracks(ids, playNext) {
  const currentId = playbackTargetId();
  const requested = new Set(ids);
  requested.delete(currentId);
  if (!requested.size) return 0;
  const remaining = AppState.playbackQueueIds.filter(id => !requested.has(id));
  if (currentId && !remaining.includes(currentId)) remaining.unshift(currentId);
  const insertAt = playNext ? remaining.indexOf(currentId) + 1 : remaining.length;
  AppState.playbackQueueIds = [...remaining.slice(0, insertAt), ...requested, ...remaining.slice(insertAt)];
  AppState.playNextIds = AppState.playNextIds.filter(id => !requested.has(id));
  if (playNext) AppState.playNextIds = [...requested, ...AppState.playNextIds];
  return requested.size;
}

async function removeTrackFromPlaybackQueue(trackId) {
  const position = AppState.playbackQueueIds.indexOf(trackId);
  if (position < 0) return;
  const currentId = playbackTargetId();
  const shouldPlay = AppState.pendingTrackPlayback?.shouldPlay ?? (!AppState.audio.paused && !AppState.playbackPausePending);
  const focused = document.activeElement?.closest("#detail-queue-list .queue-item")?.dataset.trackId === trackId;
  AppState.playbackQueueIds = AppState.playbackQueueIds.filter((id) => id !== trackId);
  AppState.playNextIds = AppState.playNextIds.filter((id) => id !== trackId);
  persist("queue");
  renderPlaybackDetail();

  const indexes = new Map(AppState.tracks.map((track, index) => [track.id, index]));
  const replacement = AppState.playbackQueueIds.slice(position).find((id) => indexes.has(id)) ??
    AppState.playbackQueueIds.slice(0, position).findLast((id) => indexes.has(id));
  if (focused) {
    const neighbor = document.querySelector(`#detail-queue-list .queue-item[data-track-id="${CSS.escape(replacement ?? "")}"]`);
    (neighbor || AppState.detailQueueToggle).focus({ preventScroll: true });
  }
  if (trackId !== currentId) return;
  if (replacement !== undefined) {
    await playTrack(indexes.get(replacement), true, false, shouldPlay);
    if (AppState.pendingTrackPlayback || AppState.playbackQueueIds.includes(AppState.tracks[AppState.currentIndex]?.id)) return;
  }
  clearCurrentPlayback();
  persist("playback");
  closePlaybackDetail();
}

async function playTrack(index, preserveQueue = false, preservePreviousNavigation = false, shouldPlay = true) {
  const requestedTrack = AppState.tracks[index];
  if (!requestedTrack) return;
  ensureAudioProcessing();
  if (!preserveQueue) AppState.playbackFailedIds.clear();
  else AppState.playbackFailedIds.delete(requestedTrack.id);
  const generation = ++AppState.playbackGeneration;
  const request = { trackId: requestedTrack.id, shouldPlay };
  if (!preserveQueue && AppState.currentView !== "now") {
    replacePlaybackQueue(visibleTracks().map((track) => track.id));
  }
  if (!AppState.playbackQueueIds.length) replacePlaybackQueue([requestedTrack.id]);
  AppState.pendingTrackPlayback = request;
  updatePlayButtonState(shouldPlay);
  if (AppState.playNextIds.includes(requestedTrack.id)) {
    AppState.playNextIds = AppState.playNextIds.filter(id => id !== requestedTrack.id);
    schedulePersist("queue");
  }
  sendLyricsWindowState({ noLyrics: false, playing: request.shouldPlay && !AppState.audio.paused });
  const resolvedSource = await window.medo.resolveMediaSource(requestedTrack.path).catch(() => null);
  if (generation !== AppState.playbackGeneration) return;
  index = AppState.tracks.findIndex((candidate) => candidate.id === requestedTrack.id);
  if (index < 0) {
    finishTrackSwitch(request);
    return;
  }
  const track = AppState.tracks[index];
  if (!resolvedSource) {
    recoverPlaybackFailure(track);
    finishTrackSwitch(request);
    return;
  }
  track.url = resolvedSource;
  loadMetadata(track).catch(() => {});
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
  resetPlaybackFade(0);
  stopListeningTime();
  AppState.audio.pause();
  if (generation !== AppState.playbackGeneration) return;
  AppState.currentIndex = index;
  AppState.pendingTrackHistoryId = track.id;
  if (!preservePreviousNavigation) {
    AppState.lastPreviousRestartAt = 0;
    AppState.lastPreviousRestartTrackId = null;
  }
  AppState.audio.src = track.url;
  applyOutputVolume();
  AppState.audio.load();
  const ready = await new Promise((resolve, reject) => {
    if (AppState.audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
      resolve();
      return;
    }
    const cleanup = () => {
      clearTimeout(timeout);
      AppState.audio.removeEventListener("canplay", onReady);
      AppState.audio.removeEventListener("error", onError);
    };
    const onReady = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(AppState.audio.error); };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("media-load-timeout"));
    }, 10000);
    AppState.audio.addEventListener("canplay", onReady, { once: true });
    AppState.audio.addEventListener("error", onError, { once: true });
  }).catch(() => false);
  if (generation !== AppState.playbackGeneration) return;
  if (ready === false) {
    recoverPlaybackFailure(track);
    if (AppState.pendingTrackPlayback !== request) return;
    finishTrackSwitch(request);
  } else {
    AppState.pendingTrackPlayback = null;
    if (request.shouldPlay) startPlayback(track);
  }
  try {
    updateNowPlaying(track);
  } catch {
    // Visual metadata, artwork and lyrics are isolated from audio playback.
  }
  schedulePersist(["queue", "playback"]);
  if (AppState.currentView === "now") {
    render();
  } else {
    document.querySelectorAll(".track-row").forEach((row) => {
      const active = row.dataset.trackId === track.id;
      row.classList.toggle("active", active);
      if (active) revealSurface(row.querySelector(".row-cover"), { from: "scale(.9)", duration: 230 });
    });
  }
}

function finishTrackSwitch(request) {
  if (AppState.pendingTrackPlayback !== request) return;
  AppState.pendingTrackPlayback = null;
  const playing = request.shouldPlay && !AppState.audio.paused && !AppState.audio.ended && !AppState.playbackPausePending;
  updatePlayButtonState(playing);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
}

function recordTrackPlayback(track) {
  if (track.transient) return;
  const identity = normalizedSongIdentity(track);
  const nextCount = mergedPlayCount(track) + 1;
  AppState.playStats[identity] = nextCount;
  const versions = tracksWithSameSongIdentity(track);
  for (const version of versions) {
    version.playCount = nextCount;
  }
  const preferred = versions.find(version => String(version.format).toUpperCase() === "FLAC") || versions[0] || track;
  const remaining = new Set(AppState.recent);
  for (const version of versions) remaining.delete(version.id);
  const valid = new Set();
  if (remaining.size) {
    for (const item of AppState.tracks) if (remaining.has(item.id)) valid.add(item.id);
  }
  AppState.recent = [preferred.id, ...AppState.recent.filter(id => valid.has(id))].slice(0, 100);
  schedulePersist(["tracks", "recent"]);
  if (AppState.currentView === "recent") render();
}

function startPlayback(track) {
  const generation = AppState.playbackGeneration;
  resumePlayback().then(() => {
    if (generation === AppState.playbackGeneration && track) AppState.playbackFailedIds.delete(track.id);
  }).catch((error) => {
    if (generation === AppState.playbackGeneration && error?.name !== "AbortError") recoverPlaybackFailure(track, true);
  });
}

function togglePlayback() {
  const playing = AppState.pendingTrackPlayback?.shouldPlay ?? Boolean(AppState.audio.src && !AppState.audio.paused && !AppState.playbackPausePending);
  if (playing) pausePlayback();
  else requestPlayback();
}

function requestPlayback() {
  if (AppState.pendingTrackPlayback) {
    AppState.pendingTrackPlayback.shouldPlay = true;
    updatePlayButtonState(true);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    return;
  }
  AppState.playbackFailedIds.clear();
  if (!AppState.audio.src) {
    const indexes = new Map(AppState.tracks.map((track, index) => [track.id, index]));
    const firstQueuedId = AppState.playbackQueueIds.find(id => indexes.has(id));
    if (firstQueuedId !== undefined) return playTrack(indexes.get(firstQueuedId), true);
    const first = visibleTracks().find((track) => !track.transient) || AppState.tracks.find((track) => !track.transient);
    if (first) {
      replacePlaybackQueue([first.id]);
      persist(["queue", "playback"]);
      return playTrack(indexes.get(first.id), true);
    }
  } else if (AppState.audio.paused || AppState.playbackPausePending) {
    startPlayback(AppState.tracks[AppState.currentIndex]);
  }
}

function clearCurrentPlayback() {
  stopCoverFlight();
  AppState.lastDesktopLyricsState = null;
  AppState.renderedLyricElements = [];
  cancelPendingLyrics();
  AppState.playbackGeneration += 1;
  AppState.pendingTrackPlayback = null;
  AppState.pendingTrackHistoryId = null;
  resetPlaybackFade(0);
  stopListeningTime();
  AppState.audio.pause();
  AppState.audio.removeAttribute("src");
  AppState.audio.load();
  AppState.currentIndex = -1;
  applyCoverTheme(AppState.missingArt);
  updateMiniCoverState();
  AppState.activeLyricIndex = null;
  AppState.renderedLyricsState = null;
  clearTimeout(AppState.lyricInspectionRestoreTimer);
  AppState.lyricInspectionActive = false;
  AppState.lyricFollowAnimation?.cancel();
  AppState.lyricsStage.classList.remove("inspecting");
  renderLyricStatus(null);
  document.querySelectorAll(".track-row.active").forEach((row) => row.classList.remove("active"));
  updatePlayButtonState(false);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  updateProgressDisplay(0, 0);
  document.querySelector("#now-title").textContent = "未选择歌曲";
  document.querySelector("#now-album").textContent = "MedoMusic";
  document.querySelector("#now-title").removeAttribute("title");
  document.querySelector("#now-album").removeAttribute("title");
  document.querySelector("#mini-cover").src = AppState.missingArt;
  updateFavoriteButton();
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
  window.medo.updateLyricsWindow({
    title: "MedoMusic",
    current: "等待播放歌曲",
    next: "",
    playing: false
  });
}

function nextTrack(direction = 1) {
  const tracksById = new Map(AppState.tracks.map((track) => [track.id, track]));
  const queue = AppState.playbackQueueIds.map((id) => tracksById.get(id)).filter(Boolean);
  const currentId = playbackTargetId();
  if (!queue.length && direction > 0) {
    const available = visibleTracks().filter((track) => track && !track.transient);
    const candidate = available[0] || AppState.tracks.find((track) => !track.transient);
    if (candidate) {
      const queueIds = queue.map((track) => track.id);
      if (!queueIds.includes(candidate.id)) {
        queueIds.splice(0, 0, candidate.id);
        AppState.playbackQueueIds = queueIds;
        persist(["queue", "playback"]);
      }
      return playTrack(AppState.tracks.findIndex((track) => track.id === candidate.id), true);
    }
  }
  if (!queue.length) return;
  let continuingPreviousNavigation = false;
  if (direction < 0 && currentId && !AppState.audio.paused && !AppState.pendingTrackPlayback) {
    const now = Date.now();
    const repeatedPrevious = AppState.lastPreviousRestartAt > 0 && now - AppState.lastPreviousRestartAt <= 3000;
    if (!repeatedPrevious) {
      seekPlaybackTo(0);
      updateProgressDisplay(0);
      AppState.lastPreviousRestartAt = now;
      AppState.lastPreviousRestartTrackId = currentId;
      schedulePersist("playback");
      return;
    }
    continuingPreviousNavigation = true;
    AppState.lastPreviousRestartAt = now;
    AppState.lastPreviousRestartTrackId = currentId;
  }
  if (!continuingPreviousNavigation) {
    AppState.lastPreviousRestartAt = 0;
    AppState.lastPreviousRestartTrackId = null;
  }
  if (AppState.playMode === "shuffle") {
    if (queue.length === 1) {
      return playTrack(AppState.tracks.findIndex((track) => track.id === queue[0].id), true, continuingPreviousNavigation);
    }
    const queueIds = queue.map((track) => track.id);
    const signature = [...queueIds].sort().join("\u001f");
    if (AppState.shuffleQueueSignature !== signature) {
      AppState.shuffleQueueSignature = signature;
      AppState.shuffleHistoryIds = currentId && queueIds.includes(currentId) ? [currentId] : [];
      AppState.shuffleHistoryIndex = AppState.shuffleHistoryIds.length - 1;
      AppState.shuffleRemainingIds = shuffleTrackIds(queueIds.filter(id => id !== currentId));
    }
    if (currentId && AppState.shuffleHistoryIds[AppState.shuffleHistoryIndex] !== currentId) {
      AppState.shuffleHistoryIds = AppState.shuffleHistoryIds.slice(0, AppState.shuffleHistoryIndex + 1);
      AppState.shuffleHistoryIds.push(currentId);
      AppState.shuffleHistoryIndex = AppState.shuffleHistoryIds.length - 1;
      AppState.shuffleRemainingIds = AppState.shuffleRemainingIds.filter((id) => id !== currentId);
    }
    if (direction < 0 && AppState.shuffleHistoryIndex > 0) {
      AppState.shuffleHistoryIndex -= 1;
      const previousId = AppState.shuffleHistoryIds[AppState.shuffleHistoryIndex];
      return playTrack(AppState.tracks.findIndex((track) => track.id === previousId), true, continuingPreviousNavigation);
    }
    const scheduled = direction > 0 && AppState.playNextIds.find(id => queueIds.includes(id));
    if (!scheduled && direction > 0 && AppState.shuffleHistoryIndex < AppState.shuffleHistoryIds.length - 1) {
      AppState.shuffleHistoryIndex += 1;
      const forwardId = AppState.shuffleHistoryIds[AppState.shuffleHistoryIndex];
      return playTrack(AppState.tracks.findIndex((track) => track.id === forwardId), true);
    }
    if (!scheduled && !AppState.shuffleRemainingIds.length) {
      AppState.shuffleRemainingIds = shuffleTrackIds(queueIds.filter(id => id !== currentId));
      AppState.shuffleHistoryIds = currentId ? [currentId] : [];
      AppState.shuffleHistoryIndex = AppState.shuffleHistoryIds.length - 1;
    }
    const nextId = scheduled || AppState.shuffleRemainingIds.pop();
    if (!nextId) return;
    if (scheduled) AppState.shuffleRemainingIds = AppState.shuffleRemainingIds.filter(id => id !== scheduled);
    AppState.shuffleHistoryIds = AppState.shuffleHistoryIds.slice(0, AppState.shuffleHistoryIndex + 1);
    AppState.shuffleHistoryIds.push(nextId);
    AppState.shuffleHistoryIndex = AppState.shuffleHistoryIds.length - 1;
    return playTrack(AppState.tracks.findIndex((track) => track.id === nextId), true);
  }
  const queueIndex = queue.findIndex((track) => track.id === currentId);
  const nextIndex = queueIndex < 0
    ? (direction < 0 ? queue.length - 1 : 0)
    : (queueIndex + direction + queue.length) % queue.length;
  return playTrack(
    AppState.tracks.findIndex((track) => track.id === queue[nextIndex].id),
    true,
    direction < 0 && continuingPreviousNavigation
  );
}

async function restorePlaybackState() {
  const storedVolume = AppState.restoredPlaybackState.volume;
  const savedVolume = typeof storedVolume === "string" && storedVolume.trim() ? Number(storedVolume) : storedVolume;
  if (Number.isFinite(savedVolume)) AppState.desiredVolume = Math.min(1, Math.max(0, savedVolume));
  AppState.volume.value = AppState.desiredVolume;
  updateVolumeDisplay();
  setOutputMuted(AppState.restoredPlaybackState.muted === true || AppState.restoredPlaybackState.muted === "true");
  const index = AppState.tracks.findIndex((track) => track.id === AppState.restoredPlaybackState.trackId);
  if (index < 0) return;
  const track = AppState.tracks[index];
  const generation = ++AppState.playbackGeneration;
  const source = await window.medo.resolveMediaSource(track.path).catch(() => null);
  if (!source || generation !== AppState.playbackGeneration) return;
  const restoredIndex = AppState.tracks.findIndex((candidate) => candidate.id === track.id);
  if (restoredIndex < 0) return;
  AppState.currentIndex = restoredIndex;
  track.url = source;
  const position = Number(AppState.restoredPlaybackState.currentTime);
  AppState.audio.addEventListener("loadedmetadata", () => {
    if (generation !== AppState.playbackGeneration || !Number.isFinite(position) || position <= 0) return;
    const limit = Number.isFinite(AppState.audio.duration) ? Math.max(0, AppState.audio.duration - .1) : position;
    seekPlaybackTo(Math.min(position, limit));
  }, { once: true });
  AppState.audio.src = source;
  AppState.audio.load();
  updateNowPlaying(track);
  loadMetadata(track).catch(() => {});
  ensureLyrics(track);
  AppState.audio.pause();
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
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
