// Transport controls share one play state, seek gesture and volume display.
const playButton = document.querySelector("#play-button");
const progress = document.querySelector("#progress");
const seekPreview = document.querySelector("#seek-preview");
const seekMarker = document.querySelector("#seek-marker");
const elapsedLabel = document.querySelector("#current-time");
const durationLabel = document.querySelector("#duration");
let seekPointerX = null;
let seekDrag = null;
let modeStatusTimer = null;
const favoriteButton = document.querySelector("#favorite-button");
let volumeBubbleHideTimer = null;
let volumePointerActive = false;
const lyricAudioToggle = document.querySelector("#lyric-audio-toggle");
const lyricAudioSeek = document.querySelector("#lyric-audio-seek");
const lyricAudioPosition = document.querySelector("#lyric-audio-position");
const lyricAudioDuration = document.querySelector("#lyric-audio-duration");

AppEvents.on("playback:mode", updatePlayModeButton);
AppEvents.on("playback:state", updatePlayButtonState);
AppEvents.on("playback:muted", updateMuteButton);
AppEvents.on("playback:volume", updateVolumeDisplay);
AppEvents.on("playback:pending", loading => {
  if (loading) playButton.setAttribute("aria-busy", "true");
  else playButton.removeAttribute("aria-busy");
});

function updatePlayButtonState(playing) {
  document.body.classList.toggle("is-playing", playing);
  if (AppState.manualLyricDialog.open) updateLyricAudioToggle(playing);
  const action = playing ? "暂停" : "播放";
  if (playButton.title === action) return;
  playButton.title = action;
  playButton.setAttribute("aria-label", action);
}

function syncFavoriteControl(button, track) {
  const active = Boolean(track && AppState.favorites.has(track.id));
  button.disabled = !track || Boolean(track.transient && !active);
  button.classList.toggle("active", active);
  button.setAttribute("aria-pressed", String(active));
  button.title = !track ? "请先选择歌曲" : button.disabled ? "添加到音乐库后可收藏" : active ? "取消收藏" : "收藏";
  button.setAttribute("aria-label", track ? `${button.title} · ${track.title}` : button.title);
  button.textContent = active ? "♥" : "♡";
}

function updateFavoriteButton() {
  syncFavoriteControl(favoriteButton, AppState.tracks[AppState.currentIndex]);
}

function updateMuteButton() {
  const button = document.querySelector("#volume-button");
  const muted = AppState.playbackMuted;
  button.innerHTML = muted ? "&#xE74F;" : "&#xE767;";
  button.title = muted ? "取消静音" : "静音";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(muted));
  updateVolumeDisplay();
}

function updatePlayModeButton(announce = false) {
  const button = document.querySelector("#play-mode-button");
  const modes = {
    "list-once": "列表播放（播放完暂停）",
    sequence: "列表循环",
    shuffle: "随机播放",
    "repeat-one": "单曲循环"
  };
  const current = modes[AppState.playMode] || modes.sequence;
  button.title = current;
  button.setAttribute("aria-label", `播放模式 · ${current}`);
  button.dataset.mode = modes[AppState.playMode] ? AppState.playMode : "sequence";
  button.classList.toggle("active", AppState.playMode !== "list-once");
  const status = document.querySelector("#play-mode-status");
  if (!status.hidden || (announce && !AppState.backgroundMode)) {
    status.textContent = current;
    status.hidden = false;
    clearTimeout(modeStatusTimer);
    modeStatusTimer = setTimeout(() => { status.hidden = true; }, 1050);
  }
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function updateRangeGradient(input, ratio) {
  const percent = Math.max(0, Math.min(100, ratio * 100));
  input.style.setProperty("--range-progress", `${percent}%`);
  input.style.setProperty("--range-mid", `${percent / 2}%`);
}

function updateLyricAudioToggle(playing) {
  const label = playing ? "暂停当前歌曲" : "播放当前歌曲";
  lyricAudioToggle.title = label;
  lyricAudioToggle.setAttribute("aria-label", label);
}

function updateLyricAudioProgress(available, ratio, current, end) {
  lyricAudioSeek.disabled = !available;
  lyricAudioSeek.value = String(ratio * 100);
  updateRangeGradient(lyricAudioSeek, ratio);
  if (lyricAudioPosition.textContent !== current || lyricAudioDuration.textContent !== end) {
    lyricAudioPosition.textContent = current;
    lyricAudioDuration.textContent = end;
    lyricAudioSeek.setAttribute("aria-valuetext", current + " / " + end);
  }
}
lyricAudioToggle.addEventListener("click", togglePlayback);

function updateSeekPreview() {
  if (progress.disabled || AppState.manualLyricDialog.open || (!seekDrag && seekPointerX === null && !progress.matches(":focus-visible"))) {
    seekPreview.hidden = true;
    return;
  }
  let ratio = Number(progress.value) / 100;
  if (!seekDrag && seekPointerX !== null) {
    const bounds = progress.getBoundingClientRect();
    ratio = Math.max(0, Math.min(1, (seekPointerX - bounds.left - 7) / Math.max(1, bounds.width - 14)));
  }
  const preview = formatTime(ratio * AppState.audio.duration);
  if (seekPreview.textContent !== preview) seekPreview.textContent = preview;
  seekMarker.style.setProperty("--seek-ratio", String(ratio));
  seekPreview.hidden = false;
}

function updateProgressDisplay(position = AppState.audio.currentTime, duration = AppState.audio.duration) {
  const available = Number.isFinite(duration) && duration > 0 && !AppState.audio.error;
  if (available && seekDrag && seekDrag.generation === AppState.playbackGeneration && seekDrag.ratio !== null) {
    position = seekDrag.ratio * duration;
  }
  const elapsed = available ? Math.min(duration, Math.max(0, position || 0)) : 0;
  const ratio = available ? elapsed / duration : 0;
  progress.disabled = !available;
  progress.value = String(ratio * 100);
  updateRangeGradient(progress, ratio);
  const current = formatTime(elapsed), end = formatTime(available ? duration : 0);
  if (AppState.manualLyricDialog.open) updateLyricAudioProgress(available, ratio, current, end);
  if (elapsedLabel.textContent !== current) elapsedLabel.textContent = current;
  if (durationLabel.textContent !== end) durationLabel.textContent = end;
  const description = current + " / " + end;
  if (progress.getAttribute("aria-valuetext") !== description) progress.setAttribute("aria-valuetext", description);
  if (!available) seekPreview.hidden = true;
  else if (seekDrag || seekPointerX !== null || document.activeElement === progress) updateSeekPreview();
}

function updateVolumeDisplay() {
  AppState.volume.value = String(AppState.desiredVolume);
  const percent = Math.round(Math.max(0, Math.min(1, AppState.desiredVolume)) * 100);
  const output = document.querySelector("#volume-percent");
  output.textContent = (AppState.playbackMuted ? "静音 " : "") + percent + "%";
  AppState.volume.setAttribute("aria-valuetext", output.textContent);
  output.style.setProperty("--volume-percent", String(percent));
  updateRangeGradient(AppState.volume, AppState.desiredVolume);
}

function setPlayerVolume(value) {
  const normalized = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
  if (normalized !== AppState.desiredVolume) {
    ensureAudioProcessing();
    setPlaybackVolume(normalized);
    schedulePersist("playback");
  }
  if (!AppState.backgroundMode) showVolumeBubble(!volumePointerActive);
}

function showVolumeBubble(autoHide = false) {
  const control = document.querySelector(".volume-control");
  clearTimeout(volumeBubbleHideTimer);
  control.classList.add("adjusting");
  if (autoHide) {
    volumeBubbleHideTimer = setTimeout(() => control.classList.remove("adjusting"), 780);
  }
}

function hideVolumeBubble() {
  clearTimeout(volumeBubbleHideTimer);
  volumeBubbleHideTimer = setTimeout(() => document.querySelector(".volume-control").classList.remove("adjusting"), 90);
}

function setSettingChoice(button, selected) {
  button.classList.toggle("active", selected);
  button.setAttribute("aria-checked", String(selected));
  button.tabIndex = selected ? 0 : -1;
}

function applyPlaybackFadeSetting(enabled) {
  setPlaybackFadeEnabled(enabled);
  document.querySelectorAll(".playback-fade-option").forEach(button => {
    setSettingChoice(button, (button.dataset.playbackFadeValue === "on") === AppState.playbackFadeEnabled);
  });
}

document.querySelectorAll(".playback-fade-option").forEach(button => {
  button.addEventListener("click", () => applyPlaybackFadeSetting(button.dataset.playbackFadeValue === "on"));
});

playButton.addEventListener("click", togglePlayback);
document.querySelector("#previous-button").addEventListener("click", () => nextTrack(-1));
document.querySelector("#next-button").addEventListener("click", () => nextTrack(1));
favoriteButton.addEventListener("click", () => toggleFavorite());

document.querySelector("#play-mode-button").addEventListener("click", () => {
  selectPlaybackMode(AppState.playMode === "list-once" ? "sequence" :
    AppState.playMode === "sequence" ? "shuffle" :
      AppState.playMode === "shuffle" ? "repeat-one" : "list-once");
});

AppState.audio.addEventListener("timeupdate", () => {
  if (!AppState.backgroundMode) updateProgressDisplay();
});
for (const name of ["loadedmetadata", "durationchange", "seeked"]) AppState.audio.addEventListener(name, () => updateProgressDisplay());
for (const name of ["emptied", "error"]) AppState.audio.addEventListener(name, () => updateProgressDisplay(0, 0));

// Both scrubbers preview a single pending seek on the current track.
for (const slider of [progress, lyricAudioSeek]) {
  slider.addEventListener("pointerdown", event => {
    if (slider.disabled || !event.isPrimary || event.button !== 0 || seekDrag) return;
    seekDrag = { id: event.pointerId, slider, generation: AppState.playbackGeneration, ratio: null };
    watchPointerEnd(slider, event.pointerId, finishSeekDrag);
  });
  slider.addEventListener("input", () => {
    if (slider.disabled) return;
    const ratio = Number(slider.value) / 100;
    // A range may keep sending pointer input after the window lost focus.
    if (!seekDrag && !slider.matches(":active")) return seekPlaybackTo(ratio * AppState.audio.duration);
    if (slider === seekDrag?.slider) seekDrag.ratio = ratio;
    updateProgressDisplay();
  });
  slider.addEventListener("keydown", event => {
    seekPointerX = null;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    if (!seekDrag) seekPlaybackTo(AppState.audio.currentTime + (event.key === "ArrowLeft" ? -5 : 5));
  });
}
function finishSeekDrag(event) {
  const drag = seekDrag;
  seekDrag = null;
  seekPointerX = event && progress.matches(":hover") ? event.clientX : null;
  const visible = drag.slider === progress ? !AppState.manualLyricDialog.open : AppState.manualLyricDialog.open;
  if (event && visible && !drag.slider.disabled && drag.ratio !== null && drag.generation === AppState.playbackGeneration) {
    seekPlaybackTo(drag.ratio * AppState.audio.duration);
  } else {
    updateProgressDisplay();
  }
  updateSeekPreview();
}
for (const name of /** @type {const} */ (["pointerenter", "pointermove"])) progress.addEventListener(name, event => {
  seekPointerX = event.clientX;
  updateSeekPreview();
});
for (const name of ["pointerleave", "pointercancel"]) progress.addEventListener(name, () => {
  seekPointerX = null;
  updateSeekPreview();
});
progress.addEventListener("focus", updateSeekPreview);
progress.addEventListener("blur", () => { seekPreview.hidden = true; });
AppState.volume.addEventListener("input", () => setPlayerVolume(Number(AppState.volume.value)));
let wheelDistance = 0, lastVolumeWheel = -Infinity;
AppState.volume.addEventListener("wheel", event => {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
  event.preventDefault();
  // Accumulate small touchpad events. One ordinary wheel notch is two percent.
  if (event.timeStamp - lastVolumeWheel > 250 || wheelDistance * event.deltaY < 0) wheelDistance = 0;
  lastVolumeWheel = event.timeStamp;
  const delta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : Math.sign(event.deltaY) * 100;
  wheelDistance += Math.max(-100, Math.min(100, delta));
  const steps = Math.trunc(wheelDistance / 50);
  wheelDistance -= steps * 50;
  if (steps) setPlayerVolume(AppState.desiredVolume - steps / 100);
}, { passive: false });
AppState.volume.addEventListener("pointerdown", event => {
  if (event.button !== 0 || !event.isPrimary || volumePointerActive) return;
  volumePointerActive = true;
  showVolumeBubble();
  watchPointerEnd(AppState.volume, event.pointerId, () => {
    volumePointerActive = false;
    hideVolumeBubble();
  });
});
AppState.volume.addEventListener("keydown", (event) => {
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
    showVolumeBubble();
  }
});
AppState.volume.addEventListener("keyup", hideVolumeBubble);
AppState.volume.addEventListener("blur", hideVolumeBubble);

updateRangeGradient(progress, 0);
