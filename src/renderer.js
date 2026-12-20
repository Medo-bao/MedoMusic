const audio = document.querySelector("#audio");
audio.crossOrigin = "anonymous";
const trackList = document.querySelector("#track-list");
const emptyState = document.querySelector("#empty-state");
const playButton = document.querySelector("#play-button");
const progress = document.querySelector("#progress");
const seekPreview = document.querySelector("#seek-preview");
const elapsedLabel = document.querySelector("#current-time");
const durationLabel = document.querySelector("#duration");
let seekPointerX = null;
const volume = document.querySelector("#volume");
const favoriteButton = document.querySelector("#favorite-button");
const surfaceAnimations = new WeakMap();
const detailTravelDuration = 320;
let detailTransition = null;
let pendingDetailClose = null;
let coverFlight = null;
let detailCoverBlend = null;
const missingArt = "../Groove/Assets/MissingAlbumArt.jpg";
const { completeWordTimings, resolveYrcWordStart, parseLyricMetadataLine, parseLyricInformationLine } = window.MedoLyricsTiming;

function updatePlayButtonState(playing) {
  document.body.classList.toggle("is-playing", playing);
  if (manualLyricDialog.open) updateLyricAudioToggle(playing);
  const action = playing ? "暂停" : "播放";
  if (playButton.title === action) return;
  playButton.title = action;
  playButton.setAttribute("aria-label", action);
}

let tracks = loadJson("medo.tracks", []);
for (const track of tracks) {
  if (track.metadataLoaded && !Object.hasOwn(track, "albumArtist")) track.metadataLoaded = false;
}
if (localStorage.getItem("medo.coverSizing") !== "proportional") {
  let refreshed = false;
  for (const track of tracks) {
    if (!track.cover?.startsWith("medo-media://local/cover?")) continue;
    track.cover = null;
    track.metadataLoaded = false;
    refreshed = true;
  }
  if (refreshed) localStorage.setItem("medo.tracks", JSON.stringify(tracks));
  localStorage.setItem("medo.coverSizing", "proportional");
}
let playlists = loadJson("medo.playlists", []);
let musicFolders = loadJson("medo.musicFolders", []);
const storedExcludedPaths = loadJson("medo.excludedLibraryPaths", []);
const excludedLibraryPaths = new Set(Array.isArray(storedExcludedPaths)
  ? storedExcludedPaths.filter(file => typeof file === "string" && file).map(normalizedWindowsPath)
  : []);
let favorites = new Set(loadJson("medo.favorites", []));
let manualFavoriteOrder = localStorage.getItem("medo.manualFavoriteOrder") === "true";
if (favorites.size) {
  const validIds = new Set(tracks.filter(track => !track.transient).map(track => track.id));
  favorites = new Set([...favorites].filter(id => validIds.has(id)));
}
let recent = loadJson("medo.recent", []);
let playStats = loadJson("medo.playStats", {});
const storedListeningStats = loadJson("medo.listeningStats", {});
let listeningDailyMs = normalizeListeningDays(storedListeningStats.dailyMs);
let listeningTimeMs = Object.values(listeningDailyMs).reduce((sum, milliseconds) => sum + milliseconds, 0);
let listeningFractionalMs = 0;
let listeningStatsSaveFailed = false;
let listeningPosition = null;
let listeningPlaybackRate = 1;
let listeningCalendarMonth = listeningDateKey(new Date()).slice(0, 7);
let listeningSelectedDate = listeningDateKey(new Date());
let listeningCalendarToday = listeningSelectedDate;
let listeningCalendarSignature = "";
let listeningCalendarRolloverTimer = null;
let listeningPickerYear = Number(listeningCalendarMonth.slice(0, 4));
let currentIndex = -1;
let playMode = localStorage.getItem("medo.playMode") || "sequence";
let currentView = "library";
let viewBeforePlayer = "library";
let viewBeforeSettings = null;
let currentPlaylist = null;
let playlistOverviewReturn = null;
let currentSort = "songs";
let librarySort = localStorage.getItem("medo.librarySort") || "added";
let recentSortByPlays = localStorage.getItem("medo.recentSortByPlays") === "true";
let currentCollection = null;
let query = "";
const metadataRequests = new Map();
const collectionMetadata = new WeakMap();
let metadataRenderTimer = null;
let theme = localStorage.getItem("medo.theme") || "system";
let themePrimaryColor = localStorage.getItem("medo.themePrimaryColor") || "#2864ff";
let themeSecondaryColor = localStorage.getItem("medo.themeSecondaryColor") || "#d934ff";
const defaultInactiveLyricMode = "smart";
let inactiveLyricColor = localStorage.getItem("medo.inactiveLyricColor");
if (!/^#[0-9a-f]{6}$/i.test(inactiveLyricColor || "")) inactiveLyricColor = null;
let inactiveLyricMode = localStorage.getItem("medo.inactiveLyricMode");
if (!["fixed", "smart", "custom"].includes(inactiveLyricMode) || (inactiveLyricMode === "custom" && !inactiveLyricColor)) {
  // Earlier versions saved a custom colour without an explicit mode.
  inactiveLyricMode = inactiveLyricColor ? "custom" : defaultInactiveLyricMode;
}
let desktopLyricPrimaryColor = localStorage.getItem("medo.desktopLyricPrimaryColor") || "#2864ff";
let desktopLyricSecondaryColor = localStorage.getItem("medo.desktopLyricSecondaryColor") || "#d934ff";
let displayMode = localStorage.getItem("medo.displayMode") || "thumbnail";
let coverFit = localStorage.getItem("medo.coverFit") || "cover";
let closeBehavior = localStorage.getItem("medo.closeBehavior") || "background";
let trayEnabled = localStorage.getItem("medo.trayEnabled") === "true";
let autoCheckUpdates = localStorage.getItem("medo.autoCheckUpdates") !== "false";
let globalPlayPauseShortcutEnabled = localStorage.getItem("medo.globalPlayPauseShortcutEnabled") !== "false";
let globalDesktopLyricsShortcutEnabled = localStorage.getItem("medo.globalDesktopLyricsShortcutEnabled") !== "false";
let globalLyricsRefreshShortcutEnabled = localStorage.getItem("medo.globalLyricsRefreshShortcutEnabled") !== "false";
let globalPreviousShortcutEnabled = localStorage.getItem("medo.globalPreviousShortcutEnabled") !== "false";
let globalNextShortcutEnabled = localStorage.getItem("medo.globalNextShortcutEnabled") !== "false";
let pendingShortcutFeedback = null;
const lastShortcutStates = new Map();
let globalShortcutBindings = loadJson("medo.globalShortcutBindings", {});
let lyricTranslationEnabled = localStorage.getItem("medo.lyricTranslationEnabled") !== "false";
let googleLyricTranslationEnabled = localStorage.getItem("medo.googleLyricTranslationEnabled") === "true";
const hasWordLyricsPreference = localStorage.getItem("medo.wordLyricsPreferenceSet") === "true";
let wordLyricsEnabled = hasWordLyricsPreference && localStorage.getItem("medo.wordLyricsEnabled") === "true";
let desktopLyricSize = Math.min(64, Math.max(16, Number(localStorage.getItem("medo.desktopLyricSize")) || 34));
let detailLyricSize = Math.min(38, Math.max(18, Number(localStorage.getItem("medo.detailLyricSize")) || 26));
let sidebarCollapsed = localStorage.getItem("medo.sidebarCollapsed") === "true";
let sidebarWidth = Math.min(360, Math.max(190, Number(localStorage.getItem("medo.sidebarWidth")) || 220));
let selectedTrackIds = new Set();
let multiSelectionMode = false;
let draggedTrackId = null;
let suppressRowClickUntil = 0;
let playbackTransitionId = 0;
let playbackQueueIds = loadJson("medo.playbackQueue", []);
let playNextIds = loadJson("medo.playNextIds", []);
let persistTimer = null;
let activeMetadataReads = 0;
const metadataWaiters = [];
let metadataObserver = null;
let searchTimer = null;
const lyricsCache = new Map();
const lyricsRequests = new Map();
const lyricRefreshProviders = new Map();
let lyricRetryState = null;
const automaticFolderScans = new Map();
const folderScanTickets = new Map();
let nextFolderScanTicket = 0;
let libraryFolderRevision = 0;
const lyricTranslations = new Map();
// Machine translations belong to this exact lyric timeline, never the source cache.
const googleLyricTranslations = new WeakMap();
const lyricTranslationRequests = new Map();
const hiddenLyricTranslations = new Set();
// null invalidates the view. -1 represents the time before the first lyric.
let activeLyricIndex = null;
let lyricInspectionActive = false;
let lyricInspectionOffset = 0;
let lyricInspectionRestoreTimer = null;
let selectedLyricElement = null;
let lyricDragPointerId = null;
let lyricDragStartY = 0;
let lyricDragStartOffset = 0;
let lyricDraggedDistance = 0;
let lyricFollowAnimation = null;
const lyricTrailAnimations = new Map();
let renderedLyricsState = null;
let renderedLyricElements = [];
let lastDesktopLyricsState = null;
let lyricPresentationSuspended = true;
let playbackVisualFrame = null;
let playbackWaiting = false;
let nextLyricTimer = null;
let lyricPointerInside = false;
const compactPlaybackDetail = window.matchMedia("(max-width: 1050px)");
let detailTrackVisible = true;
let wideDetailQueueVisible = true;
let detailQueueDrawerOpen = false;
let desktopLyricsLocked = false;
const INITIAL_TRACK_RENDER_LIMIT = 48;
let disposeTrackWindow = () => {};
let backgroundMode = document.hidden;
let nativeWindowVisible = true;
let lastBackgroundUiUpdate = 0;
let lastMediaSessionUpdate = 0;
let playbackGeneration = 0;
let pendingTrackPlayback = null;
let pendingTrackHistoryId = null;
const playbackFailedIds = new Set();
let lastPreviousRestartAt = 0;
let lastPreviousRestartTrackId = null;
let desiredVolume = Number(volume.value);
let outputAudioContext = null;
let outputAudioSource = null;
let outputFadeGain = null;
let playbackFadeEnabled = localStorage.getItem("medo.playbackFadeEnabled") === "true";
let playbackFadeEnvelope = null;
let playbackPausePending = false;
let playbackFadePauseTimer = null;
let soundEngine = null;
let soundInitialization = null;
let soundFailure = null;
let soundCompare = false;
let soundSettings = MedoSound.fromStorage(loadJson("medo.sound", {preset:"flat"}));
const soundPresetRecords = loadJson("medo.soundPresets", {});
for (const record of Object.values(soundPresetRecords)) {
  if (record?.settings) record.settings = MedoSound.fromStorage(record.settings);
}
localStorage.setItem("medo.soundPresets", JSON.stringify(soundPresetRecords));
const storedSoundCustom = loadJson("medo.soundCustom", null);
if (storedSoundCustom) localStorage.setItem("medo.soundCustom", JSON.stringify(MedoSound.fromStorage(storedSoundCustom)));
const deletedSoundPresets = new Set(loadJson("medo.deletedSoundPresets", []));
if (deletedSoundPresets.has(soundSettings.preset)) {
  soundSettings = MedoSound.normalize({...savedSoundPreset("flat"),preset:"flat",enabled:soundSettings.enabled});
}
function soundPresetSnapshot(settings) {
  const { enabled, preset, ...values } = MedoSound.normalize(settings);
  return JSON.stringify(values);
}
function savedSoundPreset(id) {
  return soundPresetRecords[id]?.settings || (id === "custom" ? MedoSound.fromStorage(loadJson("medo.soundCustom", {})) : MedoSound.presets[id]);
}
function saveSoundPresetRecords() {
  localStorage.setItem("medo.soundPresets", JSON.stringify(soundPresetRecords));
}

let selectionActionsHideTimer = null;
let selectionActionsShowFrame = null;
let volumeBubbleHideTimer = null;
let volumePointerActive = false;
let draggedPlaylistName = null;
let suppressPlaylistClickUntil = 0;
let draggedQueueTrackId = null;
let suppressQueueClickUntil = 0;
let detailQueueRenderFrame = null;
let pendingQueueEntry = null;
let detailQueueActiveTrackId = null;
let detailQueueActiveIndex = -1;
const detailQueueRows = new Map();
let shuffleRemainingIds = [];
let shuffleHistoryIds = [];
let shuffleHistoryIndex = -1;
let shuffleQueueSignature = "";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const rhythm = window.MedoAppearance.createRhythm();
const coverAtmosphere = window.MedoAppearance.create({
  getCurrentCover: () => tracks[currentIndex]?.cover || missingArt,
  missingArt
});
const favoriteMetadataPrimed = new Set();
const restoredPlaybackState = loadJson("medo.playbackState", {});
let lastPlaybackStateSave = 0;

function ensureAudioProcessing() {
  if (!outputAudioContext) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    // Transport controls need a short output buffer. Keep the prepared context
    // running during pauses so resuming never waits for the audio device to wake.
    outputAudioContext = new AudioContextClass({ latencyHint: "interactive" });
    outputAudioSource = outputAudioContext.createMediaElementSource(audio);
    outputFadeGain = outputAudioContext.createGain();
    outputAudioSource.connect(outputFadeGain).connect(outputAudioContext.destination);
  }
  if (!soundEngine && !soundInitialization && (!soundFailure || soundSettings.enabled)) {
    soundFailure = null;
    const restoreOriginalAudio = error => {
      soundEngine?.dispose();
      soundEngine = null;
      // Web Audio deduplicates an existing connection; this also covers a
      // failure before the initial dry connection was removed.
      outputAudioSource.connect(outputFadeGain);
      soundSettings.enabled = false;
      soundCompare = false;
      soundFailure = '声音增强暂不可用，已恢复原声，可重新开启重试';
      console.error('Sound processing failed', error);
      updateSoundSettings();
    };
    soundInitialization = MedoSound.prepare(outputAudioContext).then(() => {
      const engine = MedoSound.create(outputAudioContext, outputAudioSource, outputFadeGain, restoreOriginalAudio);
      try {
        engine.update(soundSettings, soundCompare, true);
        outputAudioSource.disconnect(outputFadeGain);
        soundEngine = engine;
      } catch (error) {
        engine.dispose();
        throw error;
      }
    }).catch(restoreOriginalAudio).finally(() => { soundInitialization = null; });
  }
  if (outputAudioContext.state === "suspended") {
    outputAudioContext.resume().catch(() => {});
  }
  applyOutputVolume();
}

function applyOutputVolume() {
  const normalizedVolume = Math.min(1, Math.max(0, desiredVolume));
  audio.volume = normalizedVolume;
}

function applyPlaybackFadeSetting(enabled) {
  playbackFadeEnabled = Boolean(enabled);
  localStorage.setItem("medo.playbackFadeEnabled", String(playbackFadeEnabled));
  document.querySelectorAll(".playback-fade-option").forEach(button => {
    const selected = (button.dataset.playbackFadeValue === "on") === playbackFadeEnabled;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-checked", String(selected));
  });
  if (!playbackFadeEnabled) {
    const shouldPause = playbackPausePending;
    resetPlaybackFade(shouldPause || audio.paused ? 0 : 1);
    if (shouldPause) audio.pause();
  }
}

document.querySelectorAll(".playback-fade-option").forEach(button => {
  button.addEventListener("click", () => applyPlaybackFadeSetting(button.dataset.playbackFadeValue === "on"));
});

function formatGainDb(value) {
  const db = Number(value) || 0;
  if (db === 0) return "0 dB";
  return `${db > 0 ? "+" : ""}${db} dB`;
}

function formatBalance(value) {
  const db = Number(value) || 0;
  if (db === 0) return "居中";
  return db > 0 ? `右 +${db} dB` : `左 +${Math.abs(db)} dB`;
}

let soundUpdateFrame = null;
function updateSoundControl(control) {
  if (!control.matches(":active, .is-dragging")) { updateSoundSettings(); return; }
  if (soundUpdateFrame === null) soundUpdateFrame = requestAnimationFrame(updateSoundSettings);
}
function flushSoundControl() {
  if (soundUpdateFrame !== null) updateSoundSettings();
}
for (const event of ["change", "pointerup", "pointercancel", "close"]) {
  document.querySelector("#sound-dialog").addEventListener(event, flushSoundControl, true);
}
window.addEventListener("blur", flushSoundControl);
window.addEventListener("beforeunload", flushSoundControl);

function updateSoundSettings() {
  if (soundUpdateFrame !== null) cancelAnimationFrame(soundUpdateFrame);
  soundUpdateFrame = null;
  soundSettings = MedoSound.normalize(soundSettings);
  soundEngine?.update(soundSettings, soundCompare);
  localStorage.setItem("medo.sound", JSON.stringify(soundSettings));
  document.querySelector("#sound-enabled").checked = soundSettings.enabled;
  document.querySelector("#sound-quick-enabled").checked = soundSettings.enabled;
  const presetSelect = document.querySelector("#sound-preset");
  for (const option of [...presetSelect.options]) {
    if (option.value !== "flat" && deletedSoundPresets.has(option.value)) option.remove();
  }
  for (const [id, record] of Object.entries(soundPresetRecords)) {
    if (id.startsWith("user-") && ![...presetSelect.options].some(option => option.value === id)) {
      presetSelect.add(new Option(record.name, id));
    }
  }
  const modified = soundPresetSnapshot(soundSettings) !== soundPresetSnapshot(savedSoundPreset(soundSettings.preset));
  document.querySelector("#sound-save").disabled = !modified;
  document.querySelector("#sound-save-as").disabled = !modified;
  for (const option of presetSelect.options) {
    const name = soundPresetRecords[option.value]?.name || MedoSound.presets[option.value]?.name || "自定义";
    option.textContent = name + (option.value === soundSettings.preset && modified ? " *" : "");
  }
  presetSelect.value = soundSettings.preset;
  document.querySelector("#sound-delete").disabled = soundSettings.preset === "flat";
  const compare = document.querySelector("#sound-compare");
  compare.disabled = !soundSettings.enabled;
  compare.setAttribute("aria-pressed", String(soundCompare));
  compare.textContent = soundCompare ? "返回增强" : "对比原声";
  const effectMax = MedoSound.EFFECT_RANGE.max;
  for (const key of MedoSound.EFFECT_KEYS) {
    const percent = soundSettings[key] / effectMax * 100;
    document.querySelector(`#sound-${key}`).value = percent;
    document.querySelector(`#sound-${key}`).style.setProperty("--fill", `${percent}%`);
    document.querySelector(`#sound-${key}-value`).textContent = `${Math.round(percent)}%`;
  }
  const gainRange = MedoSound.MASTER_GAIN_RANGE, balanceRange = MedoSound.BALANCE_RANGE;
  const gainFill = (soundSettings.masterGain - gainRange.min) / (gainRange.max - gainRange.min) * 100;
  const balanceFill = (soundSettings.balance - balanceRange.min) / (balanceRange.max - balanceRange.min) * 100;
  document.querySelector("#sound-master-gain").value = soundSettings.masterGain;
  document.querySelector("#sound-master-gain").style.setProperty("--fill", `${gainFill}%`);
  document.querySelector("#sound-master-gain-value").textContent = formatGainDb(soundSettings.masterGain);
  document.querySelector("#sound-balance").value = soundSettings.balance;
  document.querySelector("#sound-balance").style.setProperty("--fill", `${balanceFill}%`);
  document.querySelector("#sound-balance-value").textContent = formatBalance(soundSettings.balance);
  const normalization = document.querySelector("#sound-normalization");
  normalization.value = soundSettings.normalization;
  normalization.style.setProperty("--fill", `${(soundSettings.normalization + 40) / 40 * 100}%`);
  document.querySelector("#sound-normalization-value").textContent = soundSettings.normalization ? `${soundSettings.normalization} dBFS` : "关闭";
  const leveling = document.querySelector("#sound-volume-leveling");
  leveling.value = soundSettings.volumeLeveling;
  leveling.style.setProperty("--fill", `${soundSettings.volumeLeveling / 4 * 100}%`);
  document.querySelector("#sound-volume-leveling-value").textContent = soundSettings.volumeLeveling ? `${soundSettings.volumeLeveling.toFixed(1)} / 4` : "关闭";
  document.querySelectorAll(".sound-band").forEach((label, i) => {
    label.querySelector("input").value = soundSettings.eq[i];
    label.querySelector("output").textContent = `${soundSettings.eq[i] > 0 ? "+" : ""}${soundSettings.eq[i]} dB`;
    const hz = soundSettings.centers[i];
    label.querySelector(".sound-frequency").textContent = `${hz} Hz`;
    label.querySelector("input").setAttribute("aria-label", `${hz} Hz 增益`);
    const knob = label.querySelector(".frequency-knob");
    const [min, max] = MedoSound.frequencyRanges[i];
    const center = MedoSound.frequencies[i];
    const progress = hz <= center
      ? .5 * (hz - min) / (center - min)
      : .5 + .5 * (hz - center) / (max - center);
    knob.setAttribute("aria-valuenow", hz);
    knob.setAttribute("aria-valuetext", `${hz} Hz`);
    knob.querySelector(".knob-value").setAttribute("stroke-dasharray", `${progress * (300 / 360 * 100)} 100`);
    const angle = (120 + progress * 300) * Math.PI / 180;
    knob.querySelector(".knob-dot").setAttribute("cx", 22 + 17 * Math.cos(angle));
    knob.querySelector(".knob-dot").setAttribute("cy", 22 + 17 * Math.sin(angle));
  });
  // The 184px track has a 14px thumb: centers span 7..177, with 0 dB at 92.
  document.querySelector("#sound-eq-line").setAttribute("points", soundSettings.eq.map((gain, i) => `${(i + .5) * 100},${92 - gain * (85 / 12)}`).join(" "));
  document.querySelector("#sound-entry-status").textContent = soundSettings.enabled ? "已启用" : "已关闭";
  document.querySelector("#sound-settings-entry").dataset.enabled = String(soundSettings.enabled);
  document.querySelector("#sound-status").textContent = soundFailure || (!soundSettings.enabled ? "声音增强已关闭" : soundCompare ? "正在试听原声，音效设置已保留" : "声音增强已启用");
}
for (const [i, frequency] of MedoSound.frequencies.entries()) {
  const label = document.createElement("div");
  label.className = "sound-band";
  const text = frequency >= 1000 ? `${frequency / 1000} kHz` : `${frequency} Hz`;
  label.innerHTML = '<output></output><input type="range" min="-12" max="12" step="0.5"><span class="sound-frequency"></span>';
  label.querySelector("span").textContent = text;
  label.querySelector("input").setAttribute("aria-label", `${text} 增益`);
  label.querySelector("input").addEventListener("input", event => {
    soundSettings.eq[i] = Number(event.target.value); updateSoundControl(event.target);
  });
  label.querySelector("input").addEventListener("dblclick", () => {
    soundSettings.eq[i] = 0; updateSoundSettings();
  });
  const [min, max] = MedoSound.frequencyRanges[i];
  const knob = document.createElement("button");
  knob.type = "button";
  knob.className = "frequency-knob";
  knob.setAttribute("role", "slider");
  knob.setAttribute("aria-label", `第 ${i + 1} 段中心频率`);
  knob.setAttribute("aria-valuemin", min);
  knob.setAttribute("aria-valuemax", max);
  knob.dataset.soundHelp = `沿圆环拖动，按住 Shift 精细调节（${min}–${max} Hz），方向键调节，右键或双击恢复 ${frequency} Hz`;
  knob.style.setProperty("--knob-gradient", `url(#sound-knob-gradient-${i})`);
  knob.innerHTML = `<svg viewBox="0 0 44 44" aria-hidden="true"><defs><linearGradient id="sound-knob-gradient-${i}" x1="0" y1="0" x2="1" y2="1"><stop class="sound-gradient-start"/><stop class="sound-gradient-end" offset="1"/></linearGradient></defs><path class="knob-center-mark" d="M22 0v3"/><circle class="knob-face" cx="22" cy="22" r="11"/><circle class="knob-track" cx="22" cy="22" r="17" pathLength="100" stroke-dasharray="83.333 16.667" transform="rotate(120 22 22)"/><circle class="knob-value" cx="22" cy="22" r="17" pathLength="100" transform="rotate(120 22 22)"/><circle class="knob-dot" r="3.5"/></svg>`;
  const setFrequency = value => {
    const hz = Math.max(min, Math.min(max, Math.round(value)));
    if (hz === soundSettings.centers[i]) return;
    soundSettings.centers[i] = hz;
    updateSoundControl(knob);
  };
  const frequencyText = label.querySelector(".sound-frequency");
  frequencyText.tabIndex = 0;
  frequencyText.setAttribute("role", "button");
  frequencyText.setAttribute("aria-label", `编辑第 ${i + 1} 段频率`);
  frequencyText.title = `双击输入频率（${min}–${max} Hz），回车确认，Esc 取消`;
  const frequencyInput = document.createElement("input");
  frequencyInput.type = "number";
  frequencyInput.className = "sound-frequency-input";
  frequencyInput.min = min;
  frequencyInput.max = max;
  frequencyInput.step = 1;
  frequencyInput.required = true;
  frequencyInput.hidden = true;
  frequencyInput.setAttribute("aria-label", `第 ${i + 1} 段频率，${min} 至 ${max} Hz`);
  frequencyText.after(frequencyInput);
  const openFrequencyEditor = () => {
    frequencyInput.value = soundSettings.centers[i];
    frequencyText.hidden = true;
    frequencyInput.hidden = false;
    frequencyInput.focus(); frequencyInput.select();
  };
  const closeFrequencyEditor = (save, restoreFocus = false) => {
    if (frequencyInput.hidden) return;
    const valid = frequencyInput.validity.valid;
    if (save && !valid && restoreFocus) { frequencyInput.reportValidity(); return; }
    frequencyInput.hidden = true;
    frequencyText.hidden = false;
    if (save && valid) setFrequency(frequencyInput.valueAsNumber);
    if (restoreFocus) frequencyText.focus();
  };
  frequencyText.addEventListener("dblclick", openFrequencyEditor);
  frequencyText.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openFrequencyEditor(); }
  });
  frequencyInput.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      closeFrequencyEditor(event.key === "Enter", true);
    }
  });
  frequencyInput.addEventListener("blur", () => closeFrequencyEditor(true));
  let drag = null;
  const pointerAngle = event => {
    const rect = knob.getBoundingClientRect();
    const x = event.clientX - rect.left - rect.width / 2;
    const y = event.clientY - rect.top - rect.height / 2;
    return Math.hypot(x,y) < 5 ? null : Math.atan2(y,x) * 180 / Math.PI;
  };
  const stopDrag = () => {
    drag = null;
    knob.classList.remove("is-dragging");
    label.classList.remove("is-tuning");
  };
  knob.addEventListener("contextmenu", event => { event.preventDefault(); setFrequency(frequency); });
  knob.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault(); knob.focus();
    const hz = soundSettings.centers[i];
    const progress = hz <= frequency ? .5 * (hz-min)/(frequency-min) : .5 + .5*(hz-frequency)/(max-frequency);
    drag = {id:event.pointerId, lastAngle:pointerAngle(event), position:progress*300};
    knob.setPointerCapture(event.pointerId);
    knob.classList.add("is-dragging");
    label.classList.add("is-tuning");
  });
  knob.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    const angle = pointerAngle(event);
    if (angle === null) return;
    if (drag.lastAngle === null) { drag.lastAngle = angle; return; }
    const delta = ((angle-drag.lastAngle+540)%360)-180;
    drag.lastAngle = angle;
    drag.position = Math.max(0,Math.min(300,drag.position + delta * (event.shiftKey ? .2 : 1)));
    const position = !event.shiftKey && Math.abs(drag.position-150)<2 ? 150 : drag.position;
    const progress = position/300;
    setFrequency(progress <= .5 ? min+progress*2*(frequency-min) : frequency+(progress-.5)*2*(max-frequency));
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) knob.addEventListener(name, stopDrag);
  knob.addEventListener("dblclick", () => setFrequency(frequency));
  knob.addEventListener("keydown", event => {
    const directions = {ArrowUp:1, ArrowRight:1, ArrowDown:-1, ArrowLeft:-1};
    if (directions[event.key]) { event.preventDefault(); setFrequency(soundSettings.centers[i] + directions[event.key] * (event.shiftKey ? 10 : 1)); }
    else if (event.key === "Home" || event.key === "End") { event.preventDefault(); setFrequency(event.key === "Home" ? min : max); }
  });
  label.append(knob);
  document.querySelector("#sound-bands").append(label);
}
for (const key of MedoSound.EFFECT_KEYS) {
  document.querySelector(`#sound-${key}`).addEventListener("input", event => {
    soundSettings[key] = Number(event.target.value) / 100 * MedoSound.EFFECT_RANGE.max; updateSoundControl(event.target);
  });
  document.querySelector(`#sound-${key}`).addEventListener("dblclick", () => {
    soundSettings[key] = 0; updateSoundSettings();
  });
}
document.querySelector("#sound-master-gain").addEventListener("input", event => {
  soundSettings.masterGain = Number(event.target.value); updateSoundControl(event.target);
});
document.querySelector("#sound-master-gain").addEventListener("dblclick", () => {
  soundSettings.masterGain = 0; updateSoundSettings();
});
document.querySelector("#sound-balance").addEventListener("input", event => {
  soundSettings.balance = Number(event.target.value); updateSoundControl(event.target);
});
document.querySelector("#sound-balance").addEventListener("dblclick", () => {
  soundSettings.balance = 0; updateSoundSettings();
});
for (const [id, key] of [["sound-normalization", "normalization"], ["sound-volume-leveling", "volumeLeveling"]]) {
  document.querySelector(`#${id}`).addEventListener("input", event => {
    soundSettings[key] = Number(event.target.value); updateSoundControl(event.target);
  });
  document.querySelector(`#${id}`).addEventListener("dblclick", () => {
    soundSettings[key] = 0; updateSoundSettings();
  });
}
document.querySelectorAll("[data-sound-help]").forEach(element => {
  element.title = element.dataset.soundHelp;
});
document.querySelectorAll("#sound-enabled, #sound-quick-enabled").forEach(input => input.addEventListener("change", event => {
  soundSettings.enabled = event.target.checked; soundCompare = false; ensureAudioProcessing(); updateSoundSettings();
}));
document.querySelector("#sound-compare").addEventListener("click", () => { soundCompare = !soundCompare; updateSoundSettings(); });
document.querySelector("#sound-preset").addEventListener("change", event => {
  const preset = event.target.value;
  const values = savedSoundPreset(preset);
  soundSettings = MedoSound.normalize({...values, enabled: soundSettings.enabled, preset});
  soundCompare = false; updateSoundSettings();
});
document.querySelector("#sound-save").addEventListener("click", () => {
  const id = soundSettings.preset;
  soundPresetRecords[id] = {name:soundPresetRecords[id]?.name || MedoSound.presets[id]?.name || "自定义", settings:MedoSound.normalize(soundSettings)};
  saveSoundPresetRecords();
  updateSoundSettings();
  document.querySelector("#sound-status").textContent = "预设已保存";
});
const soundRenameDialog = document.querySelector("#sound-rename-dialog");
let soundPresetNameMode = "rename";
function openSoundPresetNameDialog(mode) {
  soundPresetNameMode = mode;
  const currentName = soundPresetRecords[soundSettings.preset]?.name || MedoSound.presets[soundSettings.preset]?.name || "自定义";
  document.querySelector("#sound-rename-form h2").textContent = mode === "create" ? "另存为新预设" : "重命名预设";
  document.querySelector('#sound-rename-form button[type="submit"]').textContent = mode === "create" ? "保存新预设" : "保存名称";
  document.querySelector("#sound-preset-name").value = mode === "create" ? `${currentName.slice(0, 34)} 副本` : currentName;
  document.querySelector("#sound-name-error").textContent = "";
  document.querySelector("#sound-preset-name").removeAttribute("aria-invalid");
  soundRenameDialog.showModal();
  document.querySelector("#sound-preset-name").select();
}
document.querySelector("#sound-rename").addEventListener("click", () => openSoundPresetNameDialog("rename"));
document.querySelector("#sound-save-as").addEventListener("click", () => openSoundPresetNameDialog("create"));

const soundDeleteDialog = document.querySelector("#sound-delete-dialog");
let soundPresetToDelete = null;
document.querySelector("#sound-delete").addEventListener("click", () => {
  if (soundSettings.preset === "flat") return;
  soundPresetToDelete = soundSettings.preset;
  const name = soundPresetRecords[soundPresetToDelete]?.name || MedoSound.presets[soundPresetToDelete]?.name || "自定义";
  document.querySelector("#sound-delete-message").textContent = `删除“${name}”？删除后将切换到默认预设。`;
  soundDeleteDialog.showModal();
});
document.querySelector("#sound-delete-cancel").addEventListener("click", () => soundDeleteDialog.close());
document.querySelector("#sound-delete-confirm").addEventListener("click", () => {
  const id = soundPresetToDelete;
  if (!id || id === "flat") return;
  delete soundPresetRecords[id];
  deletedSoundPresets.add(id);
  if (id === "custom") localStorage.removeItem("medo.soundCustom");
  saveSoundPresetRecords();
  localStorage.setItem("medo.deletedSoundPresets", JSON.stringify([...deletedSoundPresets]));
  soundSettings = MedoSound.normalize({...savedSoundPreset("flat"),preset:"flat",enabled:soundSettings.enabled});
  soundCompare = false;
  updateSoundSettings(); soundDeleteDialog.close();
  document.querySelector("#sound-status").textContent = "预设已删除，已切换到默认预设";
  document.querySelector("#sound-preset").focus();
});
soundDeleteDialog.addEventListener("close", () => { if (!soundDeleteDialog.open) soundPresetToDelete = null; });

const soundPresetMenu = document.querySelector("#sound-preset-menu");
document.querySelector("#sound-preset").addEventListener("contextmenu", event => {
  event.preventDefault();
  const id = event.target.closest("option")?.value || soundSettings.preset;
  if (id !== soundSettings.preset) {
    soundSettings = MedoSound.normalize({...savedSoundPreset(id),preset:id,enabled:soundSettings.enabled});
    soundCompare = false; updateSoundSettings();
  }
  soundPresetMenu.querySelector('[data-preset-action="delete"]').disabled = id === "flat";
  soundPresetMenu.showModal();
  const left = Math.max(8, Math.min(event.clientX, innerWidth - soundPresetMenu.offsetWidth - 8));
  const top = Math.max(8, Math.min(event.clientY, innerHeight - soundPresetMenu.offsetHeight - 8));
  soundPresetMenu.style.left = `${left}px`;
  soundPresetMenu.style.top = `${top}px`;
  soundPresetMenu.style.transformOrigin = `${Math.max(0, event.clientX - left)}px ${Math.max(0, event.clientY - top)}px`;
  soundPresetMenu.style.setProperty("--menu-y", event.clientY - top > soundPresetMenu.offsetHeight / 2 ? "4px" : "-4px");
});
soundPresetMenu.addEventListener("click", event => {
  const action = event.target.closest("[data-preset-action]")?.dataset.presetAction;
  if (!action) {
    const rect = soundPresetMenu.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) soundPresetMenu.close();
    return;
  }
  soundPresetMenu.close();
  if (action === "rename") openSoundPresetNameDialog("rename");
  else if (action === "delete") document.querySelector("#sound-delete").click();
  else if (action === "copy") {
    const currentName = soundPresetRecords[soundSettings.preset]?.name || MedoSound.presets[soundSettings.preset]?.name || "自定义";
    const names = new Set([...document.querySelector("#sound-preset").options].map(option => (soundPresetRecords[option.value]?.name || MedoSound.presets[option.value]?.name || "自定义").toLocaleLowerCase()));
    const baseName = `${currentName.slice(0,30)} 副本`;
    let name = baseName, number = 2;
    while (names.has(name.toLocaleLowerCase())) name = `${baseName} ${number++}`;
    const id = `user-${crypto.randomUUID()}`;
    soundSettings = MedoSound.normalize({...soundSettings,preset:id});
    soundPresetRecords[id] = {name,settings:MedoSound.normalize(soundSettings)};
    saveSoundPresetRecords(); updateSoundSettings();
    document.querySelector("#sound-status").textContent = `已复制为“${name}”`;
  }
});
soundPresetMenu.addEventListener("keydown", event => {
  if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
  event.preventDefault();
  const items = [...soundPresetMenu.querySelectorAll("button:not(:disabled)")];
  const index = items.indexOf(document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length-1 : (index+(event.key === "ArrowDown" ? 1 : -1)+items.length)%items.length;
  items[next].focus();
});
document.querySelector("#sound-rename-cancel").addEventListener("click", () => soundRenameDialog.close());
document.querySelector("#sound-rename-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = document.querySelector("#sound-preset-name").value.trim();
  const id = soundPresetNameMode === "create" ? `user-${crypto.randomUUID()}` : soundSettings.preset;
  const duplicate = [...document.querySelector("#sound-preset").options].some(option => option.value !== id && (soundPresetRecords[option.value]?.name || MedoSound.presets[option.value]?.name || "自定义").toLocaleLowerCase() === name.toLocaleLowerCase());
  if (!name || duplicate) {
    document.querySelector("#sound-preset-name").setAttribute("aria-invalid", "true");
    document.querySelector("#sound-name-error").textContent = !name ? "请输入预设名称" : "此名称已存在";
    return;
  }
  soundPresetRecords[id] = {name, settings:MedoSound.normalize(soundPresetNameMode === "create" ? {...soundSettings, preset:id} : savedSoundPreset(id))};
  if (soundPresetNameMode === "create") soundSettings.preset = id;
  saveSoundPresetRecords(); updateSoundSettings(); soundRenameDialog.close();
  document.querySelector("#sound-status").textContent = soundPresetNameMode === "create" ? `已另存为“${name}”` : "预设已重命名";
});
document.querySelector("#sound-reset").addEventListener("click", () => {
  soundSettings = MedoSound.normalize({...MedoSound.presets.flat, enabled: soundSettings.enabled, preset:"flat"});
  soundCompare = false; updateSoundSettings();
});
document.querySelector("#open-sound-settings").addEventListener("click", () => document.querySelector("#sound-dialog").showModal());
document.querySelector("#close-sound-settings").addEventListener("click", () => document.querySelector("#sound-dialog").close());
document.querySelector("#sound-dialog").addEventListener("close", event => {
  if (event.currentTarget.open) return;
  soundCompare = false; updateSoundSettings(); document.querySelector("#open-sound-settings").focus();
});
document.querySelector("#sound-eq-reset").addEventListener("click", () => {
  soundSettings.eq = Array(10).fill(0); soundSettings.centers = [...MedoSound.frequencies]; updateSoundSettings();
});
updateSoundSettings();

function setBoundedCache(cache, key, value, limit = 160) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}

function normalizedSongIdentity(track) {
  // Chinese has no locale-specific case mapping. Fold the joined key once.
  return [String(track?.title || "").trim(), String(track?.artist || "").trim(),
    String(track?.album || "").trim()].join("\u001f").toLowerCase();
}

function tracksWithSameSongIdentity(track) {
  const identity = normalizedSongIdentity(track);
  return tracks.filter((candidate) =>
    !candidate.transient && normalizedSongIdentity(candidate) === identity
  );
}

function mergedPlayCount(track) {
  if (!track || track.transient) return 0;
  const identity = normalizedSongIdentity(track);
  if (Number.isFinite(playStats[identity])) return playStats[identity];
  const initial = tracksWithSameSongIdentity(track)
    .reduce((total, candidate) => total + (Number(candidate.playCount) || 0), 0);
  playStats[identity] = initial;
  return initial;
}

function normalizeRecentVersions() {
  if (!recent.length) return [];
  // Resolve just the identities in history. Accumulate missing counts in the
  // same pass so a cold list never scans the library once per row or comparison.
  const wanted = new Set(recent);
  const byId = new Map();
  for (const track of tracks) {
    if (!track.transient && wanted.has(track.id)) byId.set(track.id, normalizedSongIdentity(track));
  }
  const groups = new Map();
  for (const id of recent) {
    const key = byId.get(id);
    if (key && !groups.has(key)) groups.set(key, { preferred: null, count: 0 });
    if (groups.size === 100) break;
  }
  for (const track of tracks) {
    if (track.transient) continue;
    const group = groups.get(byId.get(track.id) ?? normalizedSongIdentity(track));
    if (!group) continue;
    group.count += Number(track.playCount) || 0;
    if (!group.preferred || (String(track.format).toUpperCase() === "FLAC" &&
        String(group.preferred.format).toUpperCase() !== "FLAC")) group.preferred = track;
  }
  const result = [];
  for (const [identity, group] of groups) {
    if (!Number.isFinite(playStats[identity])) playStats[identity] = group.count;
    result.push(group.preferred);
  }
  recent = result.map(track => track.id);
  return result;
}

document.addEventListener("error", event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.src.startsWith("medo-media://local/cover?")) return;
  const affected = tracks.filter(track => track.cover === image.src);
  image.src = missingArt;
  for (const track of affected) {
    track.cover = null;
    track.metadataLoaded = false;
    loadMetadata(track).catch(() => {});
  }
}, true);

function scheduleMetadataRender() {
  if (metadataRenderTimer !== null) return;
  metadataRenderTimer = setTimeout(() => {
    metadataRenderTimer = null;
    render();
  }, 180);
}

function acquireMetadataSlot() {
  if (activeMetadataReads < 3) {
    activeMetadataReads += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => metadataWaiters.push(resolve));
}

function releaseMetadataSlot() {
  const next = metadataWaiters.shift();
  if (next) next();
  else activeMetadataReads -= 1;
}

function titleForView() {
  if (currentView === "playlists") return "播放列表";
  if (currentView === "favorites") return "喜欢";
  if (currentView === "settings") return "设置";
  if (currentPlaylist) return currentPlaylist;
  if (currentView === "recent") return "最近播放";
  if (currentView === "now") return "正在播放";
  return "我的音乐";
}

const systemLightScheme = window.matchMedia("(prefers-color-scheme: light)");
function applyTheme(nextTheme) {
  theme = ["system", "light", "dark"].includes(nextTheme) ? nextTheme : "system";
  const preferenceChanged = document.documentElement.dataset.themePreference !== theme;
  const resolvedTheme = theme === "system" ? (systemLightScheme.matches ? "light" : "dark") : theme;
  const previousTheme = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = resolvedTheme;
  document.documentElement.dataset.themePreference = theme;
  updateThemeInkColors();
  renderInactiveLyricColor();
  // The window needs the preference only. A system change already reached the page.
  if (preferenceChanged) window.medo.setTitleBarTheme(theme);
  document.querySelectorAll(".theme-option").forEach((button) => {
    const active = button.dataset.themeValue === theme;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  if (previousTheme && previousTheme !== resolvedTheme) {
    revealSurface(document.querySelector(".page-header"), { from: "translateY(3px)", duration: 180 });
  }
}

function themeInkPalette() {
  const channels = (hex) => hex.slice(1).match(/../g).map(value => parseInt(value, 16));
  const luminance = (rgb) => rgb.reduce((sum, value, index) => {
    const channel = value / 255;
    return sum + (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][index];
  }, 0);
  const contrast = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  const colors = [themePrimaryColor, themeSecondaryColor].map(value => channels(/^#[0-9a-f]{6}$/i.test(value) ? value : "#2864ff"));
  const adjustContrast = (rgb, target, reference, minimum) => {
    let adjusted = rgb;
    for (let step = 1; step <= 25 && contrast(luminance(adjusted), reference) < minimum; step += 1) {
      const mix = step / 25;
      adjusted = rgb.map(value => Math.round(value * (1 - mix) + target * mix));
    }
    return `rgb(${adjusted.join(" ")})`;
  };
  return { channels, luminance, contrast, colors, adjustContrast };
}

function updateThemeInkColors() {
  const root = document.documentElement;
  const light = root.dataset.theme === "light";
  const { channels, luminance, contrast, colors, adjustContrast } = themeInkPalette();
  const desktopGlass = ["transparent", "blur", "acrylic"].includes(root.dataset.windowMaterial);
  // Bound contrast against a black desktop in light mode and a white desktop
  // in dark mode after the 82% reading tint; no desktop pixels are sampled.
  const readingBase = desktopGlass ? (light ? "#c8cbce" : "#3d4148") : (light ? "#edf1f7" : "#1b2230");
  const background = luminance(channels(readingBase));
  const inkTarget = light ? 20 : 245;
  colors.forEach((rgb, index) => {
    const ink = adjustContrast(rgb, inkTarget, background, 5.2);
    const icon = adjustContrast(rgb, inkTarget, background, 3.2);
    root.style.setProperty(index ? "--accent-secondary-readable" : "--accent-readable", ink);
    root.style.setProperty(index ? "--accent-icon-end" : "--accent-icon-start", icon);
  });
  const contrastWith = value => Math.min(...colors.map(rgb => contrast(luminance(rgb), value)));
  const lightInk = contrastWith(1) >= contrastWith(luminance(channels("#1c2330")));
  const onAccent = lightInk ? "#ffffff" : "#1c2330";
  root.style.setProperty("--on-accent", onAccent);
  const foreground = luminance(channels(onAccent));
  const stops = colors.map(rgb => adjustContrast(rgb, lightInk ? 0 : 255, foreground, 4.6));
  root.style.setProperty("--primary-action-gradient", `linear-gradient(105deg in srgb-linear, ${stops.join(", ")})`);
}

function applyThemeColors(primary = themePrimaryColor, secondary = themeSecondaryColor, save = false) {
  const validColor = /^#[0-9a-f]{6}$/i;
  themePrimaryColor = validColor.test(primary) ? primary : "#2864ff";
  themeSecondaryColor = validColor.test(secondary) ? secondary : "#d934ff";
  updateThemeInkColors();
  const root = document.documentElement;
  root.style.setProperty("--accent", themePrimaryColor);
  root.style.setProperty("--accent-secondary", themeSecondaryColor);
  root.style.setProperty("--accent-soft", `color-mix(in srgb, ${themePrimaryColor} 15%, transparent)`);
  root.style.setProperty("--accent-gradient", `linear-gradient(105deg, ${themePrimaryColor} 0%, color-mix(in srgb, ${themePrimaryColor} 46%, ${themeSecondaryColor}) 50%, ${themeSecondaryColor} 100%)`);
  document.querySelector("#theme-primary-color").value = themePrimaryColor;
  document.querySelector("#theme-secondary-color").value = themeSecondaryColor;
  if (save) {
    localStorage.setItem("medo.themePrimaryColor", themePrimaryColor);
    localStorage.setItem("medo.themeSecondaryColor", themeSecondaryColor);
  }
}

function applyCoverFit(nextFit) {
  coverFit = ["cover", "contain", "fill"].includes(nextFit) ? nextFit : "cover";
  document.documentElement.style.setProperty("--cover-fit", coverFit);
  document.querySelector("#cover-fit").value = coverFit;
  document.querySelector("#cover-fit-description").textContent = {
    cover: "保持原始比例铺满封面区域，超出部分会被裁切。",
    contain: "完整显示封面，保留原始比例。",
    fill: "将封面拉伸铺满显示区域。"
  }[coverFit];
  localStorage.setItem("medo.coverFit", coverFit);
}

function applyDisplayMode(nextMode) {
  displayMode = nextMode === "compact" ? "compact" : "thumbnail";
  const main = document.querySelector("main");
  main.classList.toggle("display-compact", displayMode === "compact");
  main.classList.toggle("display-thumbnail", displayMode === "thumbnail");
  document.querySelectorAll("[data-display-value]").forEach((button) => {
    const active = button.dataset.displayValue === displayMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
}

function applyCloseBehavior(value) {
  closeBehavior = value === "quit" ? "quit" : "background";
  localStorage.setItem("medo.closeBehavior", closeBehavior);
  window.medo.setCloseBehavior(closeBehavior);
  document.querySelectorAll(".close-behavior-option").forEach((button) => {
    const active = button.dataset.closeValue === closeBehavior;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  const traySetting = document.querySelector("#tray-setting");
  if (traySetting) traySetting.hidden = closeBehavior !== "quit";
  if (closeBehavior !== "quit" && !trayEnabled) applyTrayEnabled(true);
}

function reloadCurrentLyrics({ networkProvider = null } = {}) {
  const track = tracks[currentIndex];
  if (!track) return Promise.resolve();
  cancelPendingLyrics();
  const request = ensureLyrics(track, true, networkProvider);
  if (currentView === "player") renderLyrics(track);
  return request;
}

function applyGlobalShortcutSettings(type, enabled) {
  pendingShortcutFeedback = type || null;
  if (type === "playPause") {
    globalPlayPauseShortcutEnabled = Boolean(enabled);
    localStorage.setItem("medo.globalPlayPauseShortcutEnabled", String(globalPlayPauseShortcutEnabled));
  } else if (type === "desktopLyrics") {
    globalDesktopLyricsShortcutEnabled = Boolean(enabled);
    localStorage.setItem("medo.globalDesktopLyricsShortcutEnabled", String(globalDesktopLyricsShortcutEnabled));
  } else if (type === "lyricsRefresh") {
    globalLyricsRefreshShortcutEnabled = Boolean(enabled);
    localStorage.setItem("medo.globalLyricsRefreshShortcutEnabled", String(globalLyricsRefreshShortcutEnabled));
  } else if (type === "previous") {
    globalPreviousShortcutEnabled = Boolean(enabled);
    localStorage.setItem("medo.globalPreviousShortcutEnabled", String(globalPreviousShortcutEnabled));
  } else if (type === "next") {
    globalNextShortcutEnabled = Boolean(enabled);
    localStorage.setItem("medo.globalNextShortcutEnabled", String(globalNextShortcutEnabled));
  }
  document.querySelectorAll(".global-play-shortcut-option").forEach((button) => {
    const active = (button.dataset.enabled === "true") === globalPlayPauseShortcutEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  document.querySelectorAll(".global-lyrics-shortcut-option").forEach((button) => {
    const active = (button.dataset.enabled === "true") === globalLyricsRefreshShortcutEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  document.querySelectorAll(".global-previous-shortcut-option").forEach((button) => {
    const active = (button.dataset.enabled === "true") === globalPreviousShortcutEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  document.querySelectorAll(".global-next-shortcut-option").forEach((button) => {
    const active = (button.dataset.enabled === "true") === globalNextShortcutEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  document.querySelectorAll(".global-desktop-lyrics-shortcut-option").forEach((button) => {
    const active = (button.dataset.enabled === "true") === globalDesktopLyricsShortcutEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  window.medo.setGlobalShortcuts({
    ...(!lastShortcutStates.size ? { bindings: globalShortcutBindings } : {}),
    desktopLyrics: globalDesktopLyricsShortcutEnabled,
    playPause: globalPlayPauseShortcutEnabled,
    lyricsRefresh: globalLyricsRefreshShortcutEnabled,
    previous: globalPreviousShortcutEnabled,
    next: globalNextShortcutEnabled
  });
}

function syncGlobalShortcutStatus(states) {
  const selectors = {
    playPause: ".global-play-shortcut-setting",
    desktopLyrics: ".global-desktop-lyrics-shortcut-setting",
    lyricsRefresh: ".global-lyrics-shortcut-setting",
    previous: ".global-previous-shortcut-setting",
    next: ".global-next-shortcut-setting"
  };
  const problems = [];
  const recovered = [];
  let feedback = null;
  const messageFor = (state) => !state.enabled ? `已关闭 ${state.preferredAccelerator} 快捷键` :
    !state.registered ? `${state.preferredAccelerator} 无法启用，可能被其他程序占用；可更改组合键，释放占用后也会自动恢复` :
    `${state.accelerator} 快捷键已启用`;
  for (const state of states) {
    const row = document.querySelector(selectors[state.type]);
    if (!row) continue;
    const previous = lastShortcutStates.get(state.type);
    const changed = !previous || previous.enabled !== state.enabled || previous.accelerator !== state.accelerator ||
      previous.registered !== state.registered || previous.preferredAccelerator !== state.preferredAccelerator;
    lastShortcutStates.set(state.type, { ...state });
    const description = row.querySelector("p");
    description.id = `shortcut-status-${state.type}`;
    description.setAttribute("role", "status");
    description.setAttribute("aria-atomic", "true");
    description.classList.add("shortcut-binding");
    row.dataset.shortcutState = !state.enabled ? "disabled" : !state.registered ? "unavailable" : "registered";
    const hasProblem = state.enabled && !state.registered;
    if (changed) {
      description.replaceChildren();
      if (hasProblem) {
        const tag = document.createElement("span");
        tag.className = "shortcut-status-tag";
        tag.textContent = "快捷键未生效";
        description.append(tag);
      }
      const label = document.createElement("span");
      label.textContent = !state.enabled ? "已关闭" : "快捷键";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "shortcut-edit";
      edit.setAttribute("aria-label", `更改${state.label}快捷键`);
      edit.title = "点击自定义组合键";
      const key = document.createElement("kbd");
      key.textContent = state.preferredAccelerator;
      edit.append(key);
      edit.addEventListener("click", () => window.MedoShortcutEditor.open(row, lastShortcutStates.get(state.type), result => {
        syncGlobalShortcutStatus(result.states);
        row.querySelector(".shortcut-edit").focus({ preventScroll: true });
        showActionFeedback(`${state.label}快捷键已保存：${result.accelerator}`);
      }));
      description.append(label, edit);

      let notice = row.querySelector(".shortcut-conflict");
      if (hasProblem && !notice) {
        notice = document.createElement("div");
        notice.className = "shortcut-conflict";
        notice.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 6v4.5m0 3h.01"/></svg><div><strong></strong><span></span></div><button type="button" class="secondary-button shortcut-retry">立即重试</button>';
        const retry = notice.querySelector("button");
        retry.setAttribute("aria-label", `重试 ${state.preferredAccelerator} 快捷键`);
        retry.addEventListener("click", () => applyGlobalShortcutSettings(state.type, true));
        row.append(notice);
      }
      if (notice) {
        if (hasProblem) {
          notice.id = `shortcut-conflict-${state.type}`;
          notice.querySelector("div").id = `${notice.id}-description`;
          notice.querySelector("strong").textContent = `${state.preferredAccelerator} 无法启用`;
          notice.querySelector("span").textContent = "可能被其他程序占用，可点击上方按键更改组合；释放占用后会自动恢复。";
          notice.title = "系统未返回占用程序名称。";
          notice.querySelector("button").setAttribute("aria-describedby", `${description.id} ${notice.id}-description`);
        } else if (notice.contains(document.activeElement)) {
          row.querySelector('[data-enabled="true"]').focus({ preventScroll: true });
        }
        notice.hidden = !hasProblem;
      }
    }
    row.querySelectorAll('[role="radio"]').forEach(button => button.setAttribute("aria-describedby",
      hasProblem ? `${description.id} shortcut-conflict-${state.type}-description` : description.id));
    if (state.type === pendingShortcutFeedback) {
      feedback = messageFor(state);
    } else if (changed && hasProblem) {
      problems.push(state);
    } else if (previous?.enabled && !previous.registered && state.enabled && state.registered && previous.preferredAccelerator === state.preferredAccelerator) {
      recovered.push(state.accelerator);
    }
  }
  pendingShortcutFeedback = null;
  globalShortcutBindings = Object.fromEntries([...lastShortcutStates.values()].map(state => [state.type, state.preferredAccelerator]));
  localStorage.setItem("medo.globalShortcutBindings", JSON.stringify(globalShortcutBindings));
  if (feedback) showActionFeedback(feedback);
  else if (problems.length) {
    showActionFeedback(problems.length === 1 ? messageFor(problems[0]) : `${problems.length} 项快捷键未能使用默认按键，请查看当前可用按键`, () => {
      if (currentView !== "settings") document.querySelector("#settings-button").click();
      requestAnimationFrame(() => {
        const row = document.querySelector(selectors[problems[0].type]);
        row.scrollIntoView({ block: "center" });
        (row.querySelector(".shortcut-conflict:not([hidden]) .shortcut-retry") || row.querySelector('[data-enabled="true"]')).focus({ preventScroll: true });
      });
    }, "查看设置");
  } else if (recovered.length) showActionFeedback(`快捷键已恢复：${recovered.join("、")}`);
}

window.medo.onGlobalShortcutStatus(syncGlobalShortcutStatus);

function refreshCurrentLyricsFromNetwork() {
  const track = tracks[currentIndex];
  if (!track) return Promise.resolve();
  const provider = lyricRefreshProviders.get(track.id) || "netease";
  lyricRefreshProviders.set(track.id, provider === "qq" ? "netease" : "qq");
  return reloadCurrentLyrics({ networkProvider: provider });
}

function applyLyricTranslationSetting(enabled, googleFallback = googleLyricTranslationEnabled) {
  const fallbackChanged = googleLyricTranslationEnabled !== googleFallback;
  lyricTranslationEnabled = Boolean(enabled);
  googleLyricTranslationEnabled = googleFallback === true;
  localStorage.setItem("medo.lyricTranslationEnabled", String(lyricTranslationEnabled));
  localStorage.setItem("medo.googleLyricTranslationEnabled", String(googleLyricTranslationEnabled));
  document.querySelectorAll(".lyric-translation-option").forEach((button) => {
    const active = (button.dataset.translationValue === "on") === lyricTranslationEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  document.querySelectorAll(".google-translation-option").forEach((button) => {
    const active = (button.dataset.googleTranslationValue === "on") === googleLyricTranslationEnabled;
    button.disabled = !lyricTranslationEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  const track = tracks[currentIndex];
  if (!lyricTranslationEnabled || fallbackChanged) cancelLyricTranslation();
  if (!track) return;
  if (lyricTranslationEnabled) ensureLyricTranslation(track);
  if (currentView === "player") renderLyrics(track);
  else updateLyricsAtTime();
}

function applyDesktopLyricSize(value) {
  desktopLyricSize = Math.min(64, Math.max(16, Number(value) || 34));
  localStorage.setItem("medo.desktopLyricSize", String(desktopLyricSize));
  const input = document.querySelector("#desktop-lyric-size");
  input.value = desktopLyricSize;
  updateRangeGradient(input, (desktopLyricSize - Number(input.min)) / (Number(input.max) - Number(input.min)));
  document.querySelector("#desktop-lyric-size-value").textContent = `${desktopLyricSize} px`;
  window.medo.setLyricsWindowSize(desktopLyricSize);
}

function applyDesktopLyricColors(primary = desktopLyricPrimaryColor, secondary = desktopLyricSecondaryColor, save = false) {
  const validColor = /^#[0-9a-f]{6}$/i;
  desktopLyricPrimaryColor = validColor.test(primary) ? primary : "#2864ff";
  desktopLyricSecondaryColor = validColor.test(secondary) ? secondary : "#d934ff";
  document.querySelector("#desktop-lyric-primary-color").value = desktopLyricPrimaryColor;
  document.querySelector("#desktop-lyric-secondary-color").value = desktopLyricSecondaryColor;
  if (save) {
    localStorage.setItem("medo.desktopLyricPrimaryColor", desktopLyricPrimaryColor);
    localStorage.setItem("medo.desktopLyricSecondaryColor", desktopLyricSecondaryColor);
  }
  sendLyricsWindowState({
    colorsOnly: true,
    primary: desktopLyricPrimaryColor,
    secondary: desktopLyricSecondaryColor
  });
}

function renderInactiveLyricColor() {
  const root = document.documentElement;
  const custom = inactiveLyricMode === "custom";
  const themeColor = getComputedStyle(root).getPropertyValue("--inactive-lyric-default").trim();
  root.dataset.inactiveLyricMode = inactiveLyricMode;
  root.toggleAttribute("data-custom-lyric-color", custom);
  if (custom) {
    inactiveLyricColor ||= themeColor;
    const channels = inactiveLyricColor.slice(1).match(/../g).map(value => parseInt(value, 16));
    root.style.setProperty("--inactive-lyric-custom-rgb", channels.join(", "));
  } else root.style.removeProperty("--inactive-lyric-custom-rgb");
  document.querySelector("#inactive-lyric-palette").hidden = !custom;
  document.querySelector("#inactive-lyric-color").value = custom ? inactiveLyricColor : themeColor;
  document.querySelector("#inactive-lyric-description").textContent = {
    fixed: "固定使用当前主题的歌词颜色，不随背景图片变化。",
    smart: "跟随「智能文字增强」。关闭增强或使用默认背景时，沿用固定配色。",
    custom: "为非播放歌词和译文指定颜色。切换模式会保留所选颜色。"
  }[inactiveLyricMode];
  for (const button of document.querySelectorAll("#inactive-lyric-mode button")) {
    const selected = button.value === inactiveLyricMode;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-checked", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
}

function setInactiveLyricMode(mode, save = true) {
  inactiveLyricMode = mode;
  renderInactiveLyricColor();
  if (save) {
    try {
      writeStoredValue("medo.inactiveLyricMode", mode);
      if (inactiveLyricColor) writeStoredValue("medo.inactiveLyricColor", inactiveLyricColor);
      else localStorage.removeItem("medo.inactiveLyricColor");
    } catch { showActionFeedback("无法保存非播放歌词颜色，请检查可用存储空间"); }
  }
}

function applyInactiveLyricColor(value, save = false) {
  inactiveLyricColor = /^#[0-9a-f]{6}$/i.test(value || "") ? value.toLowerCase() : null;
  setInactiveLyricMode(inactiveLyricColor ? "custom" : defaultInactiveLyricMode, save);
}

function applyDetailLyricSize(value) {
  detailLyricSize = Math.min(38, Math.max(18, Number(value) || 26));
  localStorage.setItem("medo.detailLyricSize", String(detailLyricSize));
  document.documentElement.style.setProperty("--detail-lyric-size", `${detailLyricSize}px`);
  const input = document.querySelector("#detail-lyric-size");
  input.value = detailLyricSize;
  updateRangeGradient(input, (detailLyricSize - Number(input.min)) / (Number(input.max) - Number(input.min)));
  document.querySelector("#detail-lyric-size-value").textContent = `${detailLyricSize} px`;
}

function syncDesktopLyricLockSetting(locked) {
  desktopLyricsLocked = Boolean(locked);
  document.querySelectorAll(".desktop-lyric-lock-option").forEach((button) => {
    const active = button.dataset.lockedValue === String(desktopLyricsLocked);
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
}

function syncDesktopLyricCaptureSetting(enabled) {
  document.querySelectorAll("[data-lyrics-capture]").forEach((button) => {
    const active = (button.dataset.lyricsCapture === "true") === enabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
}

function applyWordLyricsSetting(enabled, userInitiated = false) {
  wordLyricsEnabled = Boolean(enabled);
  if (!wordLyricsEnabled || userInitiated) clearLyricRetry();
  localStorage.setItem("medo.wordLyricsEnabled", String(wordLyricsEnabled));
  if (userInitiated) localStorage.setItem("medo.wordLyricsPreferenceSet", "true");
  document.querySelectorAll(".word-lyrics-option").forEach((button) => {
    const active = (button.dataset.wordLyricsValue === "on") === wordLyricsEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  const track = tracks[currentIndex];
  if (userInitiated && track) ensureLyrics(track);
  if (track && currentView === "player") renderLyrics(track);
  activeLyricIndex = null;
  updateLyricsAtTime();
}

function parseLyrics(text, duration = 0) {
  let offset = 0;
  const lines = [];
  // Offline TTML carries syllable timing, background vocals and per-line
  // translations in one document; when it is present every other branch is
  // skipped because the parser already produced the final line list.
  const ttml = typeof window !== "undefined" && window.MedoTtml
    ? window.MedoTtml.parseTtml(text)
    : null;
  if (ttml) {
    lines.push(...ttml.lines.filter(line => line.text));
    return finishLyricLines(lines, duration, ttml);
  }
  for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
    const information = parseLyricInformationLine(rawLine);
    if (information) {
      if (information.text) lines.push({ start: information.start + offset / 1000,
        text: information.text, information: true });
      continue;
    }
    const metadata = parseLyricMetadataLine(rawLine);
    if (metadata) {
      if (metadata.offset !== undefined && /^[+-]?\d+$/.test(metadata.offset.trim())) {
        offset = Number(metadata.offset) || 0;
      }
      continue;
    }
    const yrcLine = rawLine.match(/^\[(\d+),(\d+)\](.*)$/);
    if (yrcLine) {
      const rawLineStart = Number(yrcLine[1]) / 1000;
      const lineStart = rawLineStart + offset / 1000;
      // Parentheses in the lyrics (including an edition or backing vocal)
      // are ordinary text. Only numeric time markers delimit a word.
      let words = [...yrcLine[3].matchAll(/\((\d+),(\d+),\d+\)(.*?)(?=\(\d+,\d+,\d+\)|$)/g)].map((word) => {
        const rawStart = Number(word[1]) / 1000;
        const start = resolveYrcWordStart(rawLineStart, rawStart, offset);
        return { start, end: start + Number(word[2]) / 1000, text: word[3] };
      }).filter((word) => word.text);
      if (!words.length) {
        let cursor = 0;
        words = [...yrcLine[3].matchAll(/\((\d+),(\d+)\)/g)].map((word) => {
          const text = yrcLine[3].slice(cursor, word.index);
          cursor = word.index + word[0].length;
          const start = Number(word[1]) / 1000 + offset / 1000;
          return { start, end: start + Number(word[2]) / 1000, text };
        }).filter((word) => word.text);
      }
      const lyric = words.map((word) => word.text).join("").trim();
      if (lyric) lines.push({ start: lineStart, text: lyric, words });
      continue;
    }
    const stamps = [...rawLine.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const content = rawLine.replace(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g, "").trim();
    const wordMatches = [...content.matchAll(/<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)/g)];
    const words = wordMatches.map((word) => ({
      start: Number(word[1]) * 60 + Number(word[2]) + (word[3] ? Number(word[3]) / (10 ** word[3].length) : 0) + offset / 1000,
      text: word[4]
    })).filter((word) => word.text);
    const lyric = words.length ? words.map((word) => word.text).join("") : content;
    if (!stamps.length) {
      if (lyric) lines.push({ start: null, text: lyric });
      continue;
    }
    for (const stamp of stamps) {
      const fraction = stamp[3] ? Number(stamp[3]) / (10 ** stamp[3].length) : 0;
      lines.push({
        start: Number(stamp[1]) * 60 + Number(stamp[2]) + fraction + offset / 1000,
        text: lyric || "♪",
        words
      });
    }
  }
  return finishLyricLines(lines, duration);
}

// Shared tail of both parsers: estimate missing timelines, sort, fill word
// ends, then classify the file as plain/line/mixed/word.
function finishLyricLines(lines, duration = 0, metadata = null) {
  lines = lines.map(convertLyricLine);
  const synced = lines.some((line) => line.start !== null);
  if (!synced && Number.isFinite(duration) && duration > 20 && lines.length > 1) {
    const start = Math.min(12, duration * .06);
    const span = Math.max(1, duration - start - Math.min(8, duration * .04));
    const weights = lines.map((line) => Math.max(2.2, [...line.text].length + (/[，。！？,.!?]$/.test(line.text) ? 4 : 0)));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let elapsedWeight = 0;
    lines.forEach((line, index) => {
      line.start = start + span * elapsedWeight / totalWeight;
      line.estimated = true;
      elapsedWeight += weights[index];
    });
  }
  const hasTimeline = lines.some((line) => line.start !== null);
  if (hasTimeline) lines.sort((a, b) => (a.start ?? Number.MAX_VALUE) - (b.start ?? Number.MAX_VALUE));
  const timedLines = hasTimeline ? completeWordTimings(lines, duration) : lines;
  const level = window.MedoLyricSync
    ? window.MedoLyricSync.lyricSyncLevel(timedLines, hasTimeline)
    : (timedLines.some((line) => line.words?.length) ? "word" : hasTimeline ? "line" : "plain");
  const result = { synced: hasTimeline, level, lines: timedLines };
  if (metadata?.writers?.length) result.writers = metadata.writers;
  return result;
}

// Simplifies traditional Chinese and keeps per-line translation/background
// data in the shape the renderer and desktop lyric window consume.
function convertLyricLine(line) {
  const convert = (value) => typeof value === "string" && window.MedoZhConvert?.isTraditional(value)
    ? window.MedoZhConvert.toSimplified(value)
    : value;
  const converted = { ...line, text: convert(line.text) };
  if (Array.isArray(line.words)) {
    converted.words = line.words.map(word => ({ ...word, text: convert(word.text) }));
  }
  if (line.translations && typeof line.translations === "object") {
    converted.translations = Object.fromEntries(
      Object.entries(line.translations).map(([language, value]) => [language, convert(value)])
    );
  }
  if (line.subline) {
    converted.subline = {
      ...line.subline,
      text: convert(line.subline.text),
      ...(Array.isArray(line.subline.words)
        ? { words: line.subline.words.map(word => ({ ...word, text: convert(word.text) })) }
        : {})
    };
  }
  return converted;
}

function lyricMetadataKey(track) {
  // Track identity for lyric caching. The track id already scopes the entry to a file, so the signature only needs the tags that change what a provider returns; including the path would invalidate entries whenever a caller synthesises a track without one.
  return JSON.stringify([track.title || "", track.artist || "", track.album || "", Math.round(track.duration || 0)]);
}

// Cache entries written by ensureLyrics carry the metadata signature plus a
// retry deadline. Seeds that only pass line data are completed here so a valid
// entry is never discarded just for missing bookkeeping fields.
function cacheLyricEntry(trackId, entry, track = tracks.find(item => item.id === trackId) || null) {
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
  const entry = lyricsCache.get(track.id);
  if (!wordLyricsEnabled || entry?.manual || tracks[currentIndex]?.id !== track.id ||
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
    if (!wordLyricsEnabled || tracks[currentIndex]?.id !== track.id || lyricMetadataKey(track) !== state.metadataKey) {
      clearLyricRetry();
      return;
    }
    if (lyricsRequests.has(track.id)) return;
    if (lyricsCache.get(track.id)?.retryAt > Date.now()) {
      scheduleLyricRetry(track);
      return;
    }
    state.attempts++;
    ensureLyrics(track, false, state.mode === "auto" ? null : state.mode);
  }, Math.min(2147483647, Math.max(1, entry.retryAt - Date.now())));
}

function cancelPendingLyrics(exceptTrackId = null) {
  if (!lyricTranslationRequests.has(exceptTrackId)) cancelLyricTranslation();
  if (manualLyricDialog.open && manualLyricsTrackId !== exceptTrackId) closeManualLyricSearch();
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
  setBoundedCache(lyricsCache, track.id, {
    ...parsed, source: result?.source || null, confidence: result?.confidence || null,
    translationId: result?.translationId,
    match: result?.match || null, manual: result?.manual === true,
    wordTimingRequested: requireWordTiming, error: result?.error || null,
    metadataKey: lyricMetadataKey(track),
    retryAt: result?.retryAt || Date.now() + (result?.error ? 15000 : result?.text ? 30 * 86400000 : 120000)
  });
  if (lyricTranslationEnabled) ensureLyricTranslation(track);
  prepareLyricLayout(track);
}

async function ensureLyrics(track, force = false, modeOverride = null) {
  if (!track) return;
  if (force) clearLyricRetry();
  cancelPendingLyrics(track.id);
  const requestMode = modeOverride || "auto";
  const requireWordTiming = wordLyricsEnabled || requestMode === "network";
  const cachedLyrics = cacheLyricEntry(track.id, lyricsCache.get(track.id), track);
  const metadataKey = lyricMetadataKey(track);
  // Entries loaded by ensureLyrics always carry a metadataKey; seeds that only
  // supplied line data get one from cacheLyricEntry, so a missing key means
  // "older seed" rather than "different track". Only a real mismatch
  // invalidates the cache.
  const storedKey = cachedLyrics?.metadataKey;
  const metadataChanged = Boolean(cachedLyrics) && typeof storedKey === "string" && storedKey !== metadataKey;
  const previousLyrics = !metadataChanged && cachedLyrics?.lines?.length ? cachedLyrics : null;
  const compatibleCache = Boolean(cachedLyrics) && !metadataChanged && cachedLyrics.retryAt > Date.now() &&
    (!requireWordTiming || MedoLyricSync.hasWordLevelLines(cachedLyrics.lines) || cachedLyrics.wordTimingRequested === true);
  const existingRequest = lyricsRequests.get(track.id);
  const compatibleRequest = existingRequest && existingRequest.metadataKey === metadataKey &&
    (!requireWordTiming || existingRequest.wordTimingRequested === true);
  if (!force && (compatibleCache || compatibleRequest)) {
    scheduleLyricRetry(track);
    if (compatibleCache && !compatibleRequest && tracks[currentIndex]?.id !== track.id) ensureLyricTranslation(track);
    return existingRequest;
  }
  if (cachedLyrics && !compatibleCache && !previousLyrics) lyricsCache.delete(track.id);
  if (existingRequest) cancelPendingLyrics();
  if (metadataChanged) {
    clearLyricRetry();
    lyricTranslations.delete(track.id);
    cancelLyricTranslation();
  }
  const retainPreviousLyrics = result => {
    previousLyrics.wordTimingRequested = requireWordTiming;
    previousLyrics.refreshError = result?.error || (!result?.text ? "not-found" : null);
    previousLyrics.retryAt = result?.retryAt || Date.now() + (result?.error ? 15000 : 60000);
    setBoundedCache(lyricsCache, track.id, previousLyrics);
    if (force && tracks[currentIndex]?.id === track.id) {
      showActionFeedback(result?.error ? "歌词重新查找失败，已保留原歌词" :
        requireWordTiming && MedoLyricSync.hasWordLevelLines(previousLyrics.lines)
          ? "未找到新的逐字歌词，已保留原歌词" : "未找到可用歌词，已保留原歌词");
    }
  };
  let request;
  request = (async () => {
    if (requestMode !== "local" && (!track.metadataLoaded || !track.duration)) {
      await loadMetadata(track);
    }
    if (request && lyricsRequests.get(track.id) !== request) return { cancelled: true };
    if (request) request.metadataKey = lyricMetadataKey(track);
    const playingDuration = tracks[currentIndex]?.id === track.id && Number.isFinite(audio.duration) ? audio.duration : 0;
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
    });
  })()
    .then((result) => {
      if (lyricsRequests.get(track.id) !== request || result?.cancelled) return;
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
      else setBoundedCache(lyricsCache, track.id, {
        synced: false, lines: [], wordTimingRequested: requireWordTiming, error: "network",
        metadataKey: lyricMetadataKey(track), retryAt: Date.now() + 15000
      });
    })
    .finally(() => {
      if (lyricsRequests.get(track.id) !== request) return;
      lyricsRequests.delete(track.id);
      if (tracks[currentIndex]?.id !== track.id) return;
      const loadedLyrics = lyricsCache.get(track.id);
      scheduleLyricRetry(track, requestMode);
      sendLyricsWindowState({
        title: track.title,
        artist: track.artist,
        album: track.album,
        noLyrics: !loadedLyrics?.lines?.length,
        playing: !audio.paused
      });
      if (currentView === "player") renderLyrics(track);
      else {
        activeLyricIndex = null;
        updateLyricsAtTime();
      }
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
  const lyrics = lyricsCache.get(track?.id);
  if (!lyricTranslationEnabled || !track || !lyrics?.lines?.length) return;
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
    if (lyricTranslationRequests.get(track.id) !== request || lyricsCache.get(track.id) !== lyrics) return;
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
    if (googleLyricTranslationEnabled && result.google?.some(Boolean)) {
      const fallback = [...(googleLyricTranslations.get(lyrics) || [])];
      indices.forEach((index, position) => {
        if (result.google[position]) fallback[index] = window.MedoZhConvert.toSimplified(result.google[position]);
      });
      googleLyricTranslations.set(lyrics, fallback);
      changed = true;
    }
    if (!changed) return;
    if (tracks[currentIndex]?.id !== track.id) return;
    activeLyricIndex = null;
    if (currentView === "player") renderLyrics(track);
    else updateLyricsAtTime();
  };
  request = window.medo.translateLyrics({
    source: lyrics.source, translationId: lyrics.translationId,
    title: lyrics.manual && lyrics.match?.title || track.title,
    artist: lyrics.manual && lyrics.match?.artist || track.artist,
    album: lyrics.manual && lyrics.match?.album || track.album,
    duration: track.duration || audio.duration,
    starts, lines: texts, googleFallback: googleLyricTranslationEnabled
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
  const fallback = lyricTranslationEnabled && googleLyricTranslationEnabled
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
  } else if (wordLyricsEnabled && (level === "plain" || level === "line")) {
    message = "暂未找到逐字歌词";
  } else if (wordLyricsEnabled && level === "mixed") {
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
  return renderedLyricElements.filter(line => line.hasAttribute("data-start")).reduce((nearest, line) =>
    !nearest || Math.abs(line.offsetTop + line.offsetHeight / 2 + offset) <
      Math.abs(nearest.offsetTop + nearest.offsetHeight / 2 + offset) ? line : nearest, null);
}

// Measure a newly loaded song during idle time, outside the cover transition.
// A skip, hidden window or an immediate open always wins over pending work.
let idleLyrics = null;
let detailPrepared = false;
let preparingDetailFor = null;

// Chromium skips rasterization for opacity:0. A fully transparent filter lets
// each panel paint once while inert, with separate idle turns for the GPU.
function prepareDetailPaint(track) {
  const detail = document.querySelector("#playback-detail");
  const panels = ["lyrics", "queue", "artwork"];
  preparingDetailFor = track;
  const prepareNext = () => {
    if (preparingDetailFor !== track) return;
    if (detailPrepared || backgroundMode || document.hidden || currentView === "player" || detailTransition ||
        tracks[currentIndex] !== track || !detail.inert || draggedTrackId || draggedPlaylistName ||
        document.querySelector("dialog[open]")) {
      preparingDetailFor = null;
      return;
    }
    detail.dataset.prepare = panels.shift();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      delete detail.dataset.prepare;
      if (preparingDetailFor !== track) return;
      if (panels.length) requestIdleCallback(prepareNext);
      else {
        detailPrepared = true;
        preparingDetailFor = null;
      }
    }));
  };
  // Start on the first idle frame. Waiting for the mini-cover animation to
  // finish puts all three cold paints on the user's first click.
  prepareNext();
}

function prepareLyricLayout(track) {
  if (tracks[currentIndex] !== track || currentView === "player" || backgroundMode) return;
  const lyrics = lyricsCache.get(track.id);
  if ((detailPrepared || preparingDetailFor === track) && (!lyrics?.lines?.length || renderedLyricsState?.[1] === lyrics)) return;
  cancelIdleCallback(idleLyrics);
  idleLyrics = requestIdleCallback(() => {
    idleLyrics = null;
    if (tracks[currentIndex] !== track || currentView === "player" || backgroundMode || detailTransition ||
        lyricsCache.get(track.id) !== lyrics || lyricInspectionActive) return;
    if (!detailPrepared && preparingDetailFor !== track) {
      renderDetailLabels(track);
      renderDetailQueue(track, true, null);
      prepareDetailPaint(track);
    }
    if (!lyrics?.lines?.length || renderedLyricsState?.[1] === lyrics) return;
    lyricsLines.classList.add("positioning");
    try {
      renderLyrics(track);
      if (lyrics.synced) {
        const position = audio.currentTime + lyricOffsetMs(track) / 1000;
        positionLyrics(lyrics, lyricIndexAtTime(lyrics.lines, position), position);
        lyricPresentationSuspended = true;
      }
    } finally {
      lyricsLines.classList.remove("positioning");
    }
  });
}

function renderLyrics(track) {
  const container = document.querySelector("#lyrics-lines");
  const lyrics = lyricsCache.get(track.id);
  const google = googleLyricTranslationEnabled && googleLyricTranslations.get(lyrics);
  renderLyricCalibration(track, lyrics);
  renderLyricStatus(lyrics);
  const state = [track.id, lyrics, lyricTranslations.get(track.id), lyricTranslationEnabled,
    hiddenLyricTranslations.has(track.id), wordLyricsEnabled, google];
  if (renderedLyricsState?.every((value, index) => value === state[index])) {
    updateLyricsAtTime();
    return;
  }
  const preserveInspection = renderedLyricsState?.[0] === track.id && lyricInspectionActive && lyrics?.synced;
  const selectedStart = selectedLyricElement?.dataset.start;
  const oldOffset = preserveInspection ? freezeLyricFollow() : 0;
  if (!preserveInspection) {
    clearLyricTrails();
    lyricFollowAnimation?.cancel();
    lyricFollowAnimation = null;
    lyricPresentationSuspended = true;
  }
  const anchor = preserveInspection && nearestLyricLine(oldOffset);
  const anchorPosition = anchor ? anchor.offsetTop + anchor.offsetHeight / 2 + oldOffset : 0;
  renderedLyricsState = state;
  renderedLyricElements = [];
  if (!preserveInspection) {
    clearTimeout(lyricInspectionRestoreTimer);
    lyricInspectionActive = false;
    lyricInspectionOffset = 0;
    lyricDragPointerId = null;
    lyricsStage.classList.remove("inspecting");
  }
  selectedLyricElement?.classList.remove("selected");
  selectedLyricElement = null;
  const translationButton = document.querySelector("#lyric-translation-toggle");
  activeLyricIndex = null;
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
      playing: !audio.paused
    });
    return;
  }
  // A requestable foreign line is not yet a translation the user can toggle.
  const available = lyricTranslationEnabled && hasLyricTranslation(track.id, lyrics);
  const showTranslations = available && !hiddenLyricTranslations.has(track.id);
  translationButton.hidden = !available;
  const translationTitle = showTranslations ? "隐藏中文翻译" : "显示中文翻译";
  translationButton.title = translationTitle;
  translationButton.setAttribute("aria-label", translationTitle);
  translationButton.classList.toggle("active", showTranslations);
  if (lyricTranslationEnabled) ensureLyricTranslation(track);
  container.classList.toggle("unsynced", !lyrics.synced);
  const fragment = document.createDocumentFragment();
  lyrics.lines.forEach((line, lineIndex) => {
    const item = document.createElement(lyrics.synced ? "button" : "p");
    item.className = "lyric-line";
    if (line.start !== null) item.dataset.start = String(line.start);
    if (wordLyricsEnabled && MedoLyricSync.hasNativeLineTiming(line)) {
      const karaoke = document.createElement("span");
      karaoke.className = "lyric-karaoke";
      karaoke.innerHTML = '<span class="lyric-karaoke-base"></span><span class="lyric-karaoke-fill" aria-hidden="true"></span>';
      karaoke.querySelector(".lyric-karaoke-base").textContent = line.text;
      karaoke.querySelector(".lyric-karaoke-fill").textContent = line.text;
      item.append(karaoke);
    } else {
      item.textContent = line.text;
    }
    if (showTranslations) {
      const translationText = lyricTranslationFor(track.id, lyrics, lineIndex);
      if (translationText) {
        const translation = document.createElement("span");
        if (wordLyricsEnabled && MedoLyricSync.hasNativeLineTiming(line)) {
          translation.className = "lyric-translation lyric-karaoke lyric-translation-karaoke";
          translation.innerHTML = '<span class="lyric-karaoke-base"></span><span class="lyric-karaoke-fill" aria-hidden="true"></span>';
          translation.querySelector(".lyric-karaoke-base").textContent = translationText;
          translation.querySelector(".lyric-karaoke-fill").textContent = translationText;
        } else {
          translation.className = "lyric-translation";
          translation.textContent = translationText;
        }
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
    renderedLyricElements.push(item);
  });
  container.replaceChildren(fragment);
  if (preserveInspection) {
    const lines = renderedLyricElements.filter(line => line.hasAttribute("data-start"));
    const nextAnchor = lines.find((line) => line.dataset.start === anchor?.dataset.start);
    lyricInspectionOffset = clampLyricInspectionOffset(nextAnchor
      ? anchorPosition - nextAnchor.offsetTop - nextAnchor.offsetHeight / 2 : oldOffset);
    container.style.transform = `translateY(${lyricInspectionOffset}px)`;
    selectedLyricElement = lines.find((line) => line.dataset.start === selectedStart) || null;
    selectedLyricElement?.classList.add("selected");
  }
  updateLyricsAtTime();
}

function updateWordHighlight(line, element, position) {
  if (!line?.words?.length || !element) return;
  if (!wordLyricsEnabled || !element.querySelector(".lyric-karaoke")) return;
  const value = MedoLyricSync.wordProgress(line.words, position).toFixed(3) + "%";
  if (element.style.getPropertyValue("--line-progress") !== value) element.style.setProperty("--line-progress", value);
}

function sendLyricsWindowState(payload) {
  lastDesktopLyricsState = null;
  window.medo.updateLyricsWindow(payload);
}

function updateDesktopLyrics(track, lyrics, index, position) {
  const line = lyrics.lines[index];
  const translation = lyricTranslationEnabled && !hiddenLyricTranslations.has(track.id)
    ? lyricTranslationFor(track.id, lyrics, index) : null;
  const clock = { position, playing: !audio.paused, seeking: audio.seeking, playbackRate: audio.playbackRate,
    advancing: playbackAdvancing(), clockTime: performance.timeOrigin + performance.now() };
  const state = [track.id, lyrics, index, wordLyricsEnabled, translation, desktopLyricPrimaryColor,
    desktopLyricSecondaryColor, track.title, track.artist, track.album, !audio.paused];
  if (lastDesktopLyricsState?.every((value, offset) => value === state[offset])) {
    if (wordLyricsEnabled && MedoLyricSync.hasNativeLineTiming(line)) {
      window.medo.updateLyricsWindow({ positionOnly: true, ...clock });
    }
    return;
  }
  lastDesktopLyricsState = state;
  window.medo.updateLyricsWindow({
    current: line?.text,
    trackId: track.id,
    lineIndex: index,
    words: wordLyricsEnabled && MedoLyricSync.hasNativeLineTiming(line) ? line.words.map((word) => ({ start: word.start, end: word.end, text: word.text })) : [],
    currentTranslation: translation,
    subline: line?.subline?.text || null,
    next: lyrics.lines[index + 1]?.text,
    title: track.title,
    artist: track.artist,
    album: track.album,
    primary: desktopLyricPrimaryColor,
    secondary: desktopLyricSecondaryColor,
    noLyrics: false,
    ...clock
  });
}

function animateLyricFollow(container, active) {
  const offset = active ? -active.offsetTop - active.offsetHeight / 2 : 0;
  const target = `translateY(${offset}px)`;
  const liveTransform = lyricPresentationSuspended ? "none" : getComputedStyle(container).transform;
  lyricFollowAnimation?.cancel();
  if (lyricPresentationSuspended || liveTransform === "none") {
    container.style.transform = target;
    lyricPresentationSuspended = false;
    return;
  }
  container.style.transform = target;
  const delta = new DOMMatrixReadOnly(liveTransform).m42 - offset;
  const distance = Math.abs(delta);
  if (distance < .5) return;
  const crossScreen = reduceMotion.matches || distance > lyricsStage.clientHeight;
  lyricFollowAnimation = container.animate(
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

function playbackAdvancing() {
  return !audio.paused && !audio.seeking && !audio.ended && !playbackWaiting && audio.readyState >= 2;
}

function syncPlaybackVisuals() {
  const active = currentView === "player" && !backgroundMode && playbackAdvancing();
  if (!active || !detailTrackVisible || reduceMotion.matches) rhythm.stop();
  if (active && playbackVisualFrame === null) playbackVisualFrame = requestAnimationFrame(drawPlaybackVisuals);
  if (!active && playbackVisualFrame !== null) {
    cancelAnimationFrame(playbackVisualFrame);
    playbackVisualFrame = null;
  }
}

function drawPlaybackVisuals(now) {
  playbackVisualFrame = null;
  if (currentView !== "player" || backgroundMode || !playbackAdvancing()) {
    rhythm.stop();
    return;
  }
  updateLyricsAtTime(true);
  if (detailTrackVisible && !reduceMotion.matches) rhythm.draw(outputFadeGain, now);
  else rhythm.stop();
  playbackVisualFrame = requestAnimationFrame(drawPlaybackVisuals);
}

function lyricIndexAtTime(lines, position) {
  let low = 0, high = lines.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((lines[middle].start ?? Infinity) <= position + .08) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function updateLyricsAtTime(frame = false) {
  if (nextLyricTimer !== null) {
    clearTimeout(nextLyricTimer);
    nextLyricTimer = null;
  }
  const track = tracks[currentIndex];
  const lyrics = track && lyricsCache.get(track.id);
  if (manualLyricsTimeline && track?.id === manualLyricsTrackId) syncManualLyricPreview(track);
  if (!lyrics?.synced || !lyrics.lines.length) return;
  const position = audio.currentTime + lyricOffsetMs(track) / 1000;
  const index = lyricIndexAtTime(lyrics.lines, position);
  if (!frame || index !== activeLyricIndex) {
    renderLyricCalibrationLine(track, lyrics.lines[index]);
    updateDesktopLyrics(track, lyrics, index, position);
  }
  if (backgroundMode || currentView !== "player") {
    lyricPresentationSuspended = true;
    // The desktop window interpolates its own fill. Only wake at a line boundary
    // between media events, even when the main window is minimized.
    const next = lyrics.lines[index + 1]?.start;
    if (playbackAdvancing() && audio.playbackRate > 0 && Number.isFinite(next)) {
      nextLyricTimer = setTimeout(updateLyricsAtTime, Math.max(12, (next - .08 - position) * 1000 / audio.playbackRate));
    }
    return;
  }
  positionLyrics(lyrics, index, position, frame);
}

function positionLyrics(lyrics, index, position, frame = false) {
  if (frame && index === activeLyricIndex) {
    updateWordHighlight(lyrics.lines[index], renderedLyricElements[index], position);
    return;
  }
  const container = document.querySelector("#lyrics-lines");
  if (renderedLyricElements[0]?.parentElement !== container) renderedLyricElements = [...container.querySelectorAll(".lyric-line")];
  const elements = renderedLyricElements;
  const active = elements[index];
  updateWordHighlight(lyrics.lines[index], active, position);
  if (index === activeLyricIndex) {
    if (lyricPresentationSuspended && !lyricInspectionActive) animateLyricFollow(container, active);
    return;
  }
  // Explicit resets (seeks, calibration and inspection) may leave a prior active row.
  const previousIndex = activeLyricIndex ?? elements.findIndex(element => element.classList.contains("active"));
  const adjacent = previousIndex >= 0 && index >= 0 && Math.abs(index - previousIndex) === 1;
  activeLyricIndex = index;
  const first = previousIndex < 0 ? 0 : Math.max(0, Math.min(index, previousIndex) - 1);
  const end = Math.min(elements.length, Math.max(index, previousIndex) + 2);
  for (let itemIndex = first; itemIndex < end; itemIndex++) {
    const element = elements[itemIndex];
    element.classList.toggle("active", itemIndex === index);
    element.classList.toggle("past", itemIndex < index);
    element.classList.toggle("near", Math.abs(itemIndex - index) === 1);
    if (itemIndex !== index && (itemIndex === previousIndex || !adjacent)) element.style.removeProperty("--line-progress");
  }
  if (!lyricInspectionActive && (active || (index === -1 && elements.length))) {
    if (!reduceMotion.matches && adjacent && index > previousIndex && !lyricPresentationSuspended && !audio.paused && !audio.seeking) {
      trailUpcomingLyrics(elements, index);
    } else {
      clearLyricTrails();
    }
    animateLyricFollow(container, active);
  }
}

function albumArtistName(track) {
  return (track.albumArtist || track.artist || "未知艺术家").trim() || "未知艺术家";
}

function albumHasFormatEditions(albumTracks) {
  const titles = new Map();
  for (const track of albumTracks) {
    const format = String(track.format || "").toUpperCase();
    if (format !== "MP3" && format !== "FLAC") continue;
    const title = String(track.title || "").trim().toLowerCase();
    if (titles.has(title) && titles.get(title) !== format) return true;
    titles.set(title, format);
  }
  return false;
}

function sortLibraryTracks(items) {
  if (librarySort === "manual") return items;
  const comparators = {
    added: (a, b) => (b.createdAt || b.addedAt || 0) - (a.createdAt || a.addedAt || 0),
    az: (a, b) => a.title.localeCompare(b.title, "zh-CN"),
    artist: (a, b) => (a.artist || "").localeCompare(b.artist || "", "zh-CN"),
    album: (a, b) => (a.album || "").localeCompare(b.album || "", "zh-CN")
  };
  return items.sort(comparators[librarySort] || comparators.added);
}

// Keep the original library order until the user explicitly arranges favorites.
function favoriteTrackIds() {
  return manualFavoriteOrder ? [...favorites] : tracks.filter(track => favorites.has(track.id)).map(track => track.id);
}

function visibleTracks() {
  const terms = query.split(/\s+/);
  const selectedPlaylist = playlists.find((playlist) => playlist.name === currentPlaylist);
  const orderedIds = currentPlaylist ? playlistMemberIds(selectedPlaylist)
    : currentView === "now" ? playbackQueueIds : currentView === "favorites" ? favoriteTrackIds() : null;
  let result;
  if (orderedIds) {
    const byId = new Map(tracks.map(track => [track.id, track]));
    result = orderedIds.map(id => byId.get(id)).filter(Boolean);
  } else {
    result = currentView === "recent" ? normalizeRecentVersions() : tracks;
  }

  result = result.filter((track) => {
    if (track.transient && !currentPlaylist && currentView !== "now") return false;
    if (currentCollection) {
      const value = currentCollection.type === "artists" ? (track.artist || "未知艺术家") : (track.album || "未知专辑");
      if (value !== currentCollection.name) return false;
      if (currentCollection.type === "albums" && currentCollection.albumArtist &&
          albumArtistName(track).toLowerCase() !== currentCollection.albumArtist.toLowerCase()) return false;
      if (currentCollection.format && String(track.format || "").toUpperCase() !== currentCollection.format) return false;
    }
    if (!query) return true;
    const fields = [track.title, track.artist, track.albumArtist, track.album];
    if (!currentPlaylist && !currentCollection) fields.push(...(track.playlists || []));
    const text = fields.join(" ").toLowerCase();
    if (text.includes(query)) return true;
    // Match words across metadata in any order, keeping numeric prefixes intact
    // so a search for "Track 12" does not also return "Track 312".
    return terms.length > 1 && terms.every(term => {
      if (!/^\d/.test(term)) return text.includes(term);
      for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1)) {
        if (!at || !/\d/.test(text[at - 1])) return true;
      }
      return false;
    });
  });

  // A playlist is an explicitly ordered sequence. Never apply library sorting
  // to it, otherwise the order stored in Groove's ZPL file is lost.
  if (currentCollection?.type === "albums" && !currentPlaylist) {
    result.sort((a, b) => (a.discNumber || 1) - (b.discNumber || 1) ||
      (a.trackNumber || Number.MAX_SAFE_INTEGER) - (b.trackNumber || Number.MAX_SAFE_INTEGER));
  } else if (currentView === "recent") {
    if (recentSortByPlays) {
      result.sort((left, right) => mergedPlayCount(right) - mergedPlayCount(left));
    }
  } else if (!currentPlaylist && !currentCollection && currentView === "library" &&
      (currentSort !== "albums" || librarySort === "added")) {
    sortLibraryTracks(result);
  }
  return result;
}

async function loadMetadata(track) {
  if (track.metadataLoaded || metadataRequests.has(track.id)) {
    return metadataRequests.get(track.id);
  }
  const request = (async () => {
    await acquireMetadataSlot();
    let metadata;
    try {
      if (metadataRequests.get(track.id) !== request) return null;
      metadata = await window.medo.readMetadata(track.path);
    } catch {
      metadata = null;
    } finally {
      releaseMetadataSlot();
    }
    if (metadataRequests.get(track.id) !== request) return null;
    metadataRequests.delete(track.id);
    if (!metadata) return null;
    const previousArtist = track.artist;
    const previousAlbum = track.album;
    const previousTitle = track.title;
    const previousAlbumArtist = albumArtistName(track);
    const orderChanged = (track.discNumber || null) !== (metadata.discNumber || null) ||
      (track.trackNumber || null) !== (metadata.trackNumber || null);
    track.metadataLoaded = true;
    if (!track.userEditedMetadata) {
      track.title = metadata.title || track.title;
      track.artist = metadata.artist || track.artist || "未知艺术家";
      track.album = metadata.album || track.album;
    }
    track.albumArtist = metadata.albumArtist || null;
    track.discNumber = metadata.discNumber || null;
    track.trackNumber = metadata.trackNumber || null;
    if (currentCollection?.anchorId === track.id && currentCollection.type === "albums") {
      currentCollection.name = track.album || "未知专辑";
      currentCollection.albumArtist = albumArtistName(track);
    }
    track.cover = metadata.cover || null;
    track.duration = metadata.duration || null;
    track.bitrate = metadata.bitrate || null;
    track.sampleRate = metadata.sampleRate || null;
    track.bitsPerSample = metadata.bitsPerSample || null;
    schedulePersist("tracks");
    const collectionIdentityChanged =
      (currentSort === "artists" && previousArtist !== track.artist) ||
      (currentSort === "albums" && (previousTitle !== track.title || previousAlbum !== track.album || previousAlbumArtist !== albumArtistName(track) ||
        (orderChanged && currentCollection?.type === "albums")));
    if (!currentPlaylist && ["library", "recent"].includes(currentView) && collectionIdentityChanged) {
      scheduleMetadataRender();
    } else {
      updateTrackPresentation(track);
    }
    if (currentCollection || (currentPlaylist && track.playlists?.includes(currentPlaylist)) ||
        (currentView === "favorites" && favorites.has(track.id))) {
      renderPlaylistHero(visibleTracks());
    }
    if (tracks[currentIndex] === track) updateNowPlaying(track);
    return metadata;
  })();
  metadataRequests.set(track.id, request);
  return request;
}

function updateRowLabels(row, track) {
  const title = row.querySelector(".track-title"), artist = row.querySelector(".row-artist"), album = row.querySelector(".row-album-name");
  title.textContent = title.title = track.title;
  artist.textContent = artist.title = track.artist || "未知艺术家";
  album.textContent = album.title = track.album || "未知专辑";
  row.querySelector(".row-leading").setAttribute("aria-label", "选择歌曲 · " + track.title);
  row.querySelector(".row-play").setAttribute("aria-label", "播放 · " + track.title);
  row.querySelector(".row-queue").setAttribute("aria-label", "添加到播放列表 · " + track.title);
}

function updateTrackPresentation(track) {
  document.querySelectorAll(".track-row").forEach((row) => {
    if (row.dataset.trackId !== track.id) return;
    const cover = row.querySelector(".row-cover");
    if (cover) cover.src = track.cover || missingArt;
    updateRowLabels(row, track);
  });
  document.querySelectorAll(".collection-card").forEach((card) => {
    if (card.dataset.trackId === track.id) card.querySelector(".collection-cover").src = track.cover || missingArt;
  });
  document.querySelectorAll(".playlist-overview-item").forEach((card) => {
    if (card.dataset.trackId === track.id) card.querySelector(".playlist-overview-cover").src = track.cover || missingArt;
  });
}

function observeMetadataRow(row, track) {
  if (track.metadataLoaded) return;
  metadataObserver.observe(row);
}

let sidebarPlaylistState = "";
function renderPlaylists() {
  if (draggedPlaylistName) return;
  const counts = playlists.map(playlist => playlistMemberIds(playlist).length);
  const state = JSON.stringify([currentView === "favorites", currentView === "playlists", currentPlaylist,
    favorites.size, playlists.map(({ name, path }, i) => [name, path, counts[i]])]);
  if (state === sidebarPlaylistState) return;
  sidebarPlaylistState = state;
  const container = document.querySelector("#playlist-list");
  const favoriteSlot = document.querySelector("#playlist-favorite-slot");
  const focused = document.activeElement;
  const focusedName = container.contains(focused) ? focused.dataset.playlistName : null;
  const likedFocused = favoriteSlot.contains(focused);
  container.innerHTML = "";
  favoriteSlot.innerHTML = "";
  document.querySelector("#playlists-overview").classList.toggle("active", currentView === "playlists");
  const liked = document.createElement("button");
  liked.className = `playlist-item playlist-favorites${currentView === "favorites" ? " active" : ""}`;
  if (currentView === "favorites") liked.setAttribute("aria-current", "page");
  liked.innerHTML = `<span class="playlist-heart">${currentView === "favorites" ? "♥" : "♡"}</span><span class="playlist-item-name">喜欢</span><span class="playlist-count"></span>`;
  liked.querySelector(".playlist-count").textContent = favorites.size;
  liked.addEventListener("click", () => {
    if (currentView === "favorites" && !selectedTrackIds.size && !multiSelectionMode) return;
    selectedTrackIds.clear();
    currentPlaylist = null;
    currentCollection = null;
    currentView = "favorites";
    setActiveNav(null);
    render("navigate");
    visibleTracks().slice(0, 80).forEach((track) => {
      if (favoriteMetadataPrimed.has(track.id)) return;
      favoriteMetadataPrimed.add(track.id);
      if (!track.cover) track.metadataLoaded = false;
      loadMetadata(track).catch(() => {});
    });
  });
  liked.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    showPlaylistContextMenu(null, true, event);
  });
  favoriteSlot.append(liked);
  playlists.forEach((playlist, index) => {
    const button = document.createElement("button");
    button.className = `playlist-item${currentPlaylist === playlist.name ? " active" : ""}`;
    if (currentPlaylist === playlist.name) button.setAttribute("aria-current", "page");
    button.dataset.playlistName = playlist.name;
    button.innerHTML = '<span class="playlist-item-name"></span><span class="playlist-count"></span>';
    button.querySelector(".playlist-item-name").textContent = playlist.name;
    button.querySelector(".playlist-count").textContent = counts[index];
    button.title = playlist.path ? `${playlist.name}\n${playlist.path}` : playlist.name;
    button.addEventListener("click", () => {
      if (Date.now() < suppressPlaylistClickUntil) return;
      if (currentPlaylist === playlist.name && !document.querySelector("#search-input").value && !selectedTrackIds.size && !multiSelectionMode) return;
      openPlaylistView(playlist.name);
    });
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      showPlaylistContextMenu(playlist.name, false, event);
    });
    attachPlaylistDrag(button, playlist.name);
    container.append(button);
  });
  if (likedFocused) liked.focus({ preventScroll: true });
  else if (focusedName) container.querySelector(`[data-playlist-name="${CSS.escape(focusedName)}"]`)?.focus({ preventScroll: true });
}

function followListDrag(source, preview, x, y, { scroller, row, speed, marker = "drag-over" }) {
  const surface = document.querySelector(scroller);
  let highlighted = null;
  let frame = null;
  let previousTime = 0;
  let subpixel = 0;
  let moved = false;
  const positionPreview = () => { preview.style.translate = `${x + 14}px ${y + 12}px`; };
  const targetAt = (clientX, clientY) => {
    const target = document.elementFromPoint(clientX, clientY)?.closest(row);
    return target && target !== source && surface.contains(target) ? target : null;
  };
  const paint = time => {
    frame = null;
    if (!source.isConnected) { preview.remove(); return; }
    const bounds = surface.getBoundingClientRect();
    const edge = Math.min(112, Math.max(44, bounds.height * .2), bounds.height / 2);
    const depth = edge ? Math.min(1, Math.max(0, (bounds.top + edge - y) / edge, (y - bounds.bottom + edge) / edge)) : 0;
    const velocity = depth ? (y < bounds.top + edge ? -1 : 1) * speed * (.08 + .92 * depth ** 2) : 0;
    const canScroll = velocity < 0 ? surface.scrollTop > 0 : velocity > 0 && surface.scrollTop < surface.scrollHeight - surface.clientHeight - .5;
    if (canScroll) {
      const elapsed = previousTime ? Math.min(40, time - previousTime) : 1000 / 60;
      const distance = velocity * elapsed / 1000 + subpixel;
      const pixels = Math.trunc(distance);
      subpixel = distance - pixels;
      if (pixels) surface.scrollTop += pixels;
      frame = requestAnimationFrame(paint);
    } else {
      subpixel = 0;
    }
    previousTime = canScroll ? time : 0;
    const target = targetAt(x, y);
    if (target !== highlighted) {
      highlighted?.classList.remove(marker);
      target?.classList.add(marker);
      highlighted = target;
    }
    positionPreview();
  };
  positionPreview();
  document.body.append(preview);
  return {
    move(event) {
      moved = true;
      x = event.clientX;
      y = event.clientY;
      if (frame === null) frame = requestAnimationFrame(paint);
    },
    finish(event) {
      if (frame !== null) cancelAnimationFrame(frame);
      highlighted?.classList.remove(marker);
      preview.remove();
      return moved && event.type === "pointerup" ? targetAt(event.clientX, event.clientY) : null;
    }
  };
}

function attachPlaylistDrag(button, playlistName) {
  let longPressTimer = null;
  let pointerId = null;
  let motion = null;
  let pointerX = 0;
  let pointerY = 0;
  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || pointerId !== null) return;
    pointerId = event.pointerId;
    pointerX = event.clientX;
    pointerY = event.clientY;
    longPressTimer = setTimeout(() => {
      if (!button.isConnected || pointerId === null || !button.matches(":active")) return;
      draggedPlaylistName = playlistName;
      button.setPointerCapture(pointerId);
      button.classList.add("playlist-dragging");
      document.body.classList.add("playlist-drag-active");
      const preview = document.createElement("div");
      preview.className = "playlist-drag-preview";
      preview.innerHTML = '<span class="glyph">&#xE8FD;</span><strong></strong><span class="glyph drag-grip">&#xE700;</span>';
      preview.querySelector("strong").textContent = playlistName;
      motion = followListDrag(button, preview, pointerX, pointerY, {
        scroller: "#playlist-list", row: ".playlist-item[data-playlist-name]", marker: "playlist-drag-over", speed: 1440
      });
    }, 320);
  });
  button.addEventListener("pointerleave", event => {
    if (event.pointerId !== pointerId || draggedPlaylistName === playlistName) return;
    clearTimeout(longPressTimer);
    pointerId = null;
  });
  button.addEventListener("pointermove", (event) => {
    if (draggedPlaylistName !== playlistName || event.pointerId !== pointerId) return;
    event.preventDefault();
    motion?.move(event);
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
    button.addEventListener(eventName, (event) => {
      if (event.pointerId !== pointerId) return;
      clearTimeout(longPressTimer);
      const wasDragging = draggedPlaylistName === playlistName;
      if (wasDragging) {
        const targetName = motion?.finish(event)?.dataset.playlistName;
        suppressPlaylistClickUntil = Date.now() + 350;
        if (eventName === "pointerup" && targetName && targetName !== playlistName) {
          const sourceIndex = playlists.findIndex((playlist) => playlist.name === playlistName);
          if (sourceIndex >= 0) {
            const [moved] = playlists.splice(sourceIndex, 1);
            const targetIndex = playlists.findIndex((playlist) => playlist.name === targetName);
            playlists.splice(Math.max(0, targetIndex), 0, moved);
            persist("playlists");
          }
        }
      }
      draggedPlaylistName = null;
      motion = null;
      document.body.classList.remove("playlist-drag-active");
      button.classList.remove("playlist-dragging");
      pointerId = null;
      if (wasDragging) renderPlaylists();
    });
  });
}

function renderFolders() {
  const container = document.querySelector("#folder-list");
  const summary = document.querySelector("#folder-summary");
  container.innerHTML = "";
  summary.textContent = musicFolders.length
    ? `正在管理 ${musicFolders.length} 个音乐目录`
    : "尚未添加自动扫描目录";

  if (!musicFolders.length) {
    const empty = document.createElement("div");
    empty.className = "folder-empty";
    empty.textContent = "添加文件夹后，MedoMusic 会扫描其中的音频文件。";
    container.append(empty);
    return;
  }

  musicFolders.forEach((folder) => {
    const row = document.createElement("div");
    row.className = "folder-row";
    row.innerHTML = `
      <span class="glyph folder-icon">&#xE8B7;</span>
      <div><strong></strong><small></small></div>
      <button class="folder-rescan" title="重新扫描">重新扫描</button>
      <button class="folder-remove" title="移除目录">移除</button>
    `;
    row.querySelector("strong").textContent = folder.split(/[\\/]/).filter(Boolean).pop() || folder;
    row.querySelector("small").textContent = folder;
    row.querySelector(".folder-rescan").addEventListener("click", () => rescanFolder(folder));
    row.querySelector(".folder-remove").addEventListener("click", () => removeFolder(folder));
    container.append(row);
  });
}

function syncSelectionState() {
  if (!selectedTrackIds.size) multiSelectionMode = false;
  document.querySelector("#back-button").disabled =
    currentView === "library" && !currentPlaylist && !currentCollection && !selectedTrackIds.size;
  const visible = multiSelectionMode && currentView !== "settings" && currentView !== "player";
  const main = document.querySelector("main");
  main.classList.toggle("selection-mode", visible);
  setSelectionActionsVisible(visible);
  document.querySelector("#selection-count").textContent = `已选择 ${selectedTrackIds.size} 首`;
  document.querySelectorAll(".track-row").forEach((row) => {
    const selected = selectedTrackIds.has(row.dataset.trackId);
    row.classList.toggle("selected", selected);
    row.querySelector(".row-leading").setAttribute("aria-pressed", String(selected));
  });
}

function setSelectionActionsVisible(visible) {
  for (const id of ["play-selected", "next-selected", "append-selected", "queue-selected", "remove-selected"]) {
    document.getElementById(id).disabled = selectedTrackIds.size === 0;
  }
  updatePlaylistSaveControls();
  document.querySelector("#remove-selected").hidden = !playlists.some(playlist => playlist.name === currentPlaylist);
  const actions = document.querySelector("#selection-actions");
  clearTimeout(selectionActionsHideTimer);
  cancelAnimationFrame(selectionActionsShowFrame);
  selectionActionsShowFrame = null;
  actions.inert = !visible;
  if (visible) {
    actions.hidden = false;
    selectionActionsShowFrame = requestAnimationFrame(() => {
      selectionActionsShowFrame = null;
      actions.classList.add("visible");
    });
    return;
  }
  actions.classList.remove("visible");
  if (currentView === "player" || currentView === "settings") {
    actions.hidden = true;
    return;
  }
  if (actions.hidden) return;
  selectionActionsHideTimer = setTimeout(() => {
    if (!actions.classList.contains("visible")) actions.hidden = true;
  }, 220);
}

function formatCollectionDuration(tracksInView) {
  if (!tracksInView.length) return "0 分钟";
  const seconds = tracksInView.reduce((total, track) => total + (track.duration || 0), 0);
  if (!seconds) return "时长读取中";
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60), minutes = totalMinutes % 60;
  return [hours && hours + " 小时", minutes && minutes + " 分钟"].filter(Boolean).join(" ");
}

function renderPlaylistHero(tracksInView) {
  const hero = document.querySelector("#playlist-hero");
  const favoritesOpen = currentView === "favorites";
  const active = Boolean(currentPlaylist || currentCollection || favoritesOpen) && currentView !== "settings";
  hero.hidden = !active;
  if (!active) return;
  const playlist = playlists.find((item) => item.name === currentPlaylist);
  const firstCover = tracksInView[0]?.cover || null;
  const cover = currentCollection || favoritesOpen ? firstCover : (playlist?.cover || firstCover);
  const art = document.querySelector("#playlist-art");
  const image = document.querySelector("#playlist-cover");
  coverAtmosphere.setHero(cover);
  art.classList.toggle("has-cover", Boolean(cover));
  if (cover) image.src = cover;
  else image.removeAttribute("src");
  art.disabled = Boolean(currentCollection || favoritesOpen);
  art.setAttribute("aria-disabled", String(art.disabled));
  art.setAttribute("aria-label", art.disabled ? "封面" : "更换封面");
  art.title = art.disabled ? "" : "更换封面";
  const name = document.querySelector("#playlist-name");
  name.textContent = name.title = favoritesOpen ? "喜欢" : (currentCollection?.name || currentPlaylist);
  document.querySelector(".playlist-kicker").textContent =
    currentCollection?.type === "artists" ? "艺术家" : currentCollection?.type === "albums" ? "专辑" : "播放列表";
  const album = currentCollection?.type === "albums" ? currentCollection : null;
  const meta = document.querySelector("#playlist-meta");
  meta.textContent = meta.title =
    [album?.albumArtist, album?.format, `${tracksInView.length} 首歌曲`, formatCollectionDuration(tracksInView)].filter(Boolean).join(" · ");
  document.querySelector("#playlist-play-all").disabled = tracksInView.length === 0;
  const shuffle = document.querySelector("#playlist-shuffle");
  shuffle.hidden = !(currentPlaylist || favoritesOpen || album);
  shuffle.disabled = tracksInView.length === 0;
  document.querySelector("#playlist-add-songs").hidden = Boolean(currentCollection || favoritesOpen);
  document.querySelector("#playlist-export").hidden = Boolean(currentCollection);
  document.querySelector("#playlist-rename").hidden = Boolean(currentCollection || favoritesOpen);
  document.querySelector("#playlist-delete").hidden = Boolean(currentCollection || favoritesOpen);
  document.querySelector("#collection-back").hidden = !currentCollection;
}

function collectionCardKey(name, artist, format) {
  return JSON.stringify([name, (artist || "").toLowerCase(), format || null]);
}

function renderCollectionCards(visible, savedScrollTop) {
  const baseGroups = new Map();
  visible.forEach((track) => {
    const name = currentSort === "artists"
      ? (track.artist || "未知艺术家")
      : (track.album || "未知专辑");
    const key = currentSort === "albums" ? JSON.stringify([name, albumArtistName(track).toLowerCase()]) : name;
    if (!baseGroups.has(key)) baseGroups.set(key, { name, tracks: [] });
    baseGroups.get(key).tracks.push(track);
  });
  const groups = [];
  for (const { name, tracks: groupTracks } of baseGroups.values()) {
    if (currentSort !== "albums" || groupTracks.length < 2 || !albumHasFormatEditions(groupTracks)) {
      groups.push({ name, tracks: groupTracks, format: null });
      continue;
    }
    const formatGroups = new Map();
    groupTracks.forEach((track) => {
      const format = String(track.format || "其他").toUpperCase();
      if (!formatGroups.has(format)) formatGroups.set(format, []);
      formatGroups.get(format).push(track);
    });
    formatGroups.forEach((formatTracks, format) => {
      groups.push({ name, tracks: formatTracks, format });
    });
  }
  if (currentSort === "albums" && currentView === "library" && librarySort !== "manual") {
    const compare = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" }).compare;
    // For date order the incoming songs are newest first, including within each edition.
    const newest = group => group.tracks[0].createdAt || group.tracks[0].addedAt || 0;
    groups.sort((a, b) => {
      if (librarySort === "added") return newest(b) - newest(a);
      const byName = compare(a.name, b.name);
      const byArtist = compare(albumArtistName(a.tracks[0]), albumArtistName(b.tracks[0]));
      return (librarySort === "artist" ? byArtist || byName : byName || byArtist) || compare(a.format || "", b.format || "");
    });
  }
  const unit = currentSort === "albums" ? " 张专辑" : " 位艺术家";
  document.querySelector("#track-count").textContent = groups.length + unit + " · " + visible.length + " 首";
  const compact = displayMode === "compact";
  trackList.classList.add(compact ? "collection-list" : "collection-grid", `collection-${currentSort}`);
  const isRecent = currentView === "recent";
  const createCard = group => {
    const { name, tracks: groupTracks, format } = group;
    const representative = groupTracks.find((track) => track.cover) || groupTracks[0];
    const card = document.createElement("button");
    card.className = "collection-card";
    card.dataset.trackId = representative.id;
    card.dataset.collectionKey = collectionCardKey(name, currentSort === "albums" ? albumArtistName(representative) : "", format);
    const subtitle = currentSort === "artists"
      ? compact ? `${new Set(groupTracks.map(track => track.album || "未知专辑")).size} 张专辑` : `${groupTracks.length} 首歌曲`
      : [albumArtistName(representative), format].filter(Boolean).join(" · ");
    card.innerHTML = `<img class="collection-cover" alt="" loading="lazy" decoding="async"><strong></strong><small></small>`;
    card.querySelector("img").src = representative.cover || missingArt;
    card.querySelector("strong").textContent = name;
    card.querySelector("small").textContent = isRecent
      ? `${subtitle} · ${groupTracks.reduce((total, track) => total + (track.playCount || 0), 0)} 次播放`
      : subtitle;
    if (compact) {
      const count = document.createElement("span");
      count.className = "collection-count";
      count.textContent = `${groupTracks.length} 首歌曲`;
      const arrow = document.createElement("span");
      arrow.className = "collection-open glyph";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "\uE76C";
      card.append(count, arrow);
    }
    card.title = name + " · " + subtitle;
    card.addEventListener("click", event => {
      currentCollection = { type: currentSort, name, format };
      if (currentSort === "albums") {
        currentCollection.albumArtist = albumArtistName(representative);
        currentCollection.anchorId = representative.id;
      }
      render("navigate");
      if (!event.detail) document.querySelector("#playlist-play-all").focus({ preventScroll: true });
    });
    if (groupTracks.some(track => !track.metadataLoaded)) {
      collectionMetadata.set(card, { tracks: groupTracks, next: 0, visible: false, loading: false });
      metadataObserver.observe(card);
    }
    return card;
  };
  // A short wall is cheaper to lay out directly than to measure and window.
  if (groups.length <= 128) {
    trackList.append(...groups.map(createCard));
    return;
  }
  windowCollectionCards(groups, createCard, savedScrollTop);
}

// Keep native grid sizing (including UI zoom and compact mode). Absolute grid
// children use their real column as a containing block, even for a distant row.
function windowCollectionCards(groups, createCard, savedScrollTop) {
  const main = document.querySelector("main");
  const cards = new Map();
  let columns = 1, stride = 0, padding = 0, listTop = 0, frame = null;
  let first = -1, end = -1;
  trackList.classList.add("collection-window");
  function mount(index) {
    const card = createCard(groups[index]);
    card.dataset.index = index;
    card.style.gridColumn = "1 / 2";
    const next = Math.min(...[...cards.keys()].filter(key => key > index));
    trackList.insertBefore(card, cards.get(next) || null);
    cards.set(index, card);
    return card;
  }
  function show(scrollTop, force = false) {
    const row = Math.max(0, Math.floor((scrollTop - listTop - padding) / stride));
    const start = Math.max(0, row - 2) * columns;
    const stop = Math.min(groups.length, (row + Math.ceil(main.clientHeight / stride) + 3) * columns);
    if (start === first && end === stop && !force) return;
    first = start;
    end = stop;
    for (const [index, card] of cards) {
      if ((index >= first && index < end) || card === document.activeElement || card.matches(":active")) continue;
      metadataObserver.unobserve(card);
      card.remove();
      cards.delete(index);
    }
    for (let i = first; i < end; i++) if (!cards.has(i)) mount(i);
    for (const [index, card] of cards) {
      const column = index % columns + 1;
      card.style.gridColumn = `${column} / ${column + 1}`;
      card.style.top = (padding + Math.floor(index / columns) * stride) + "px";
    }
  }
  function measure(initial = false) {
    if (!trackList.getClientRects().length) return;
    const style = getComputedStyle(trackList);
    const width = style.gridTemplateColumns.split(" ").length;
    const gap = parseFloat(style.rowGap);
    const oldRow = stride ? Math.floor((main.scrollTop - listTop - padding) / stride) : 0;
    const anchor = oldRow * columns;
    const changed = columns !== width;
    columns = width;
    padding = parseFloat(style.paddingTop);
    stride = cards.values().next().value.offsetHeight + gap;
    listTop = trackList.getBoundingClientRect().top - main.getBoundingClientRect().top - main.clientTop + main.scrollTop;
    trackList.style.height = (Math.ceil(groups.length / columns) * stride - gap + padding + parseFloat(style.paddingBottom)) + "px";
    if (initial) main.scrollTop = savedScrollTop;
    else if (changed && oldRow > 0) main.scrollTop = listTop + padding + Math.floor(anchor / columns) * stride;
    show(main.scrollTop, true);
  }
  const scroll = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => { frame = null; show(main.scrollTop); });
  };
  function navigate(event) {
    const card = event.target.closest(".collection-card");
    if (!card || event.ctrlKey || event.altKey || event.metaKey) return;
    const index = Number(card.dataset.index);
    const jump = Math.max(1, Math.floor(main.clientHeight / stride)) * columns;
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - columns,
      ArrowDown: index + columns, PageUp: index - jump, PageDown: index + jump,
      Home: 0, End: groups.length - 1, Tab: index + (event.shiftKey ? -1 : 1) }[event.key];
    if (target === undefined || (event.key === "Tab" && (target < 0 || target >= groups.length))) return;
    event.preventDefault();
    const next = Math.min(groups.length - 1, Math.max(0, target));
    const top = listTop + padding + Math.floor(next / columns) * stride;
    if (top < main.scrollTop) main.scrollTop = top;
    else if (top + stride > main.scrollTop + main.clientHeight) main.scrollTop = top + stride - main.clientHeight;
    show(main.scrollTop);
    cards.get(next)?.focus({ preventScroll: true });
  }
  mount(0);
  measure(true);
  const resize = new ResizeObserver(() => measure());
  resize.observe(main);
  resize.observe(trackList);
  main.addEventListener("scroll", scroll, { passive: true });
  trackList.addEventListener("keydown", navigate);
  disposeTrackWindow = () => {
    resize.disconnect();
    cancelAnimationFrame(frame);
    main.removeEventListener("scroll", scroll);
    trackList.removeEventListener("keydown", navigate);
  };
}

function albumCollectionFormat(selectedTrack) {
  const albumName = selectedTrack.album || "未知专辑";
  const artist = albumArtistName(selectedTrack).toLowerCase();
  const albumTracks = tracks.filter(track => !track.transient && (track.album || "未知专辑") === albumName &&
    albumArtistName(track).toLowerCase() === artist);
  return albumHasFormatEditions(albumTracks) ? String(selectedTrack.format || "其他").toUpperCase() : null;
}

function editTrackInfo(track) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "track-info-dialog";
    dialog.setAttribute("aria-label", "编辑歌曲信息");
    dialog.innerHTML = `
      <form>
        <header class="dialog-heading"><img alt=""><div><h2>编辑歌曲信息</h2><p></p></div></header>
        <label><span>歌曲标题</span><input name="title" required></label>
        <label><span>歌手</span><input name="artist"></label>
        <label><span>专辑</span><input name="album"></label>
        <footer><button type="button" data-action="cancel">取消</button><button type="submit" class="primary">保存</button></footer>
      </form>`;
    let completed = false;
    const finish = (value) => {
      if (completed) return;
      completed = true;
      dialog.close();
      removeAfterFade(dialog);
      resolve(value);
    };
    dialog.querySelector("header img").src = track.cover || missingArt;
    const fileName = track.path?.split(/[\\/]/).pop() || track.title || "";
    dialog.querySelector("header p").textContent = fileName;
    dialog.querySelector("header p").title = fileName;
    dialog.querySelector('[name="title"]').value = track.title || "";
    dialog.querySelector('[name="artist"]').value = track.artist || "";
    dialog.querySelector('[name="album"]').value = track.album || "";
    dialog.querySelector('[data-action="cancel"]').addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(null);
    });
    dialog.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      finish({
        title: String(data.get("title") || "").trim(),
        artist: String(data.get("artist") || "").trim(),
        album: String(data.get("album") || "").trim()
      });
    });
    showTransientDialog(dialog);
    const titleInput = dialog.querySelector('[name="title"]');
    titleInput.focus();
    titleInput.select();
  });
}

function showTrackPropertiesDialog(track, properties) {
  const dialog = document.createElement("dialog");
  dialog.className = "track-properties-dialog";
  dialog.setAttribute("aria-label", "歌曲属性");
  const size = properties?.size >= 1024 * 1024
    ? `${(properties.size / 1024 / 1024).toFixed(2)} MB`
    : `${Math.max(1, Math.round((properties?.size || 0) / 1024))} KB`;
  const audioInfo = [
    ["文件类型", properties?.extension || String(track.format || "").toUpperCase()],
    ["时长", formatTime(track.duration)],
    ["比特率", track.bitrate ? `${Math.round(track.bitrate / 1000)} kbps` : "未知"],
    ["采样率", track.sampleRate ? `${(track.sampleRate / 1000).toFixed(1)} kHz` : "未知"]
  ];
  const fileInfo = [
    ["文件名", properties?.name || track.title],
    ["大小", size],
    ["修改时间", properties?.modifiedAt ? new Date(properties.modifiedAt).toLocaleString() : "未知"],
    ["位置", properties?.path || track.path]
  ];
  dialog.innerHTML = `
    <section>
      <header class="dialog-heading"><img alt=""><div><h2>歌曲属性</h2><p></p></div></header>
      <dl class="audio-properties"></dl>
      <dl class="file-properties"></dl>
      <footer><button type="button">确定</button></footer>
    </section>`;
  dialog.querySelector("header img").src = track.cover || missingArt;
  const summary = dialog.querySelector("header p");
  summary.title = summary.textContent = `${track.title} · ${track.artist || "未知艺术家"}`;
  const fillList = (list, rows) => rows.forEach(([label, value]) => {
    const pair = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    if (label === "位置") description.className = "path";
    pair.append(term, description);
    list.append(pair);
  });
  fillList(dialog.querySelector(".audio-properties"), audioInfo);
  fillList(dialog.querySelector(".file-properties"), fileInfo);
  const close = () => {
    dialog.close();
    removeAfterFade(dialog);
  };
  dialog.querySelector("button").addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  showTransientDialog(dialog);
  dialog.querySelector("button").focus();
}

function canReorderTracks() {
  return Boolean(currentPlaylist) || (currentCollection?.type !== "albums" &&
    !(currentView === "recent" && recentSortByPlays));
}

function reorderTrack(draggedId, targetId) {
  if (!draggedId || draggedId === targetId || !canReorderTracks()) return;
  const currentId = tracks[currentIndex]?.id;
  const visible = new Map(visibleTracks().map(track => [track.id, track]));
  if (!visible.has(draggedId) || !visible.has(targetId)) return;
  const ordered = [...visible.keys()].filter(id => id !== draggedId);
  ordered.splice(ordered.indexOf(targetId), 0, draggedId);
  // A filtered drag only owns the slots occupied by the matching songs.
  const reorderSlots = ids => {
    let slot = 0;
    return ids.map(id => visible.has(id) ? ordered[slot++] : id);
  };
  if (currentPlaylist) {
    const playlist = playlists.find((item) => item.name === currentPlaylist);
    if (playlist) playlist.trackIds = reorderSlots(playlistMemberIds(playlist));
  } else if (currentView === "now") {
    playbackQueueIds = reorderSlots(playbackQueueIds);
  } else if (currentView === "recent") {
    recent = reorderSlots(recent);
  } else if (currentView === "favorites") {
    const previous = favorites;
    const wasManual = manualFavoriteOrder;
    const reordered = new Set(reorderSlots(favoriteTrackIds()));
    favorites = reordered;
    manualFavoriteOrder = true;
    persist("favorites");
    render();
    showActionFeedback("已调整喜欢列表的顺序", () => {
      if (favorites !== reordered || favorites.size !== previous.size || [...previous].some(id => !favorites.has(id))) {
        showActionFeedback("喜欢列表已更新，无法撤销这次排序");
        return;
      }
      favorites = previous;
      manualFavoriteOrder = wasManual;
      persist("favorites");
      render();
      showActionFeedback("已恢复原来的顺序");
    });
    return;
  } else {
    const previousSort = librarySort;
    const previous = tracks;
    const nextSort = currentCollection ? librarySort : "manual";
    const base = !currentCollection && librarySort !== "manual" && visible.size < tracks.length
      ? sortLibraryTracks([...tracks]) : tracks;
    let slot = 0;
    tracks = base.map(track => visible.has(track.id) ? visible.get(ordered[slot++]) : track);
    librarySort = nextSort;
    if (visible.size < tracks.length) {
      const reordered = tracks;
      showActionFeedback("已调整筛选结果的顺序", () => {
        if (tracks !== reordered || tracks.length !== previous.length || librarySort !== nextSort) {
          showActionFeedback("音乐库已更新，无法撤销这次排序");
          return;
        }
        const playingId = tracks[currentIndex]?.id;
        tracks = previous;
        librarySort = previousSort;
        reconcileCurrentTrack(playingId);
        persist();
        render();
        showActionFeedback("已恢复原来的顺序");
      });
    }
  }
  reconcileCurrentTrack(currentId);
  persist();
  render();
}

function closePageMenus() {
  window.MedoMenus.close();
  const picker = document.querySelector("#listening-month-picker");
  if (picker.matches(":popover-open")) picker.hidePopover();
}

function applyViewShellState() {
  persistNavigation();
  updateMiniCoverState();
  const playbackDetailOpen = currentView === "player";
  const pageView = playbackDetailOpen ? viewBeforePlayer : currentView;
  const settingsOpen = pageView === "settings";
  syncSearchControl(pageView);
  const main = document.querySelector("main");
  const showingDetail = playbackDetailOpen || main.classList.contains("playback-detail-closing");
  document.querySelector("#playlist-overview-count").hidden = pageView !== "playlists";
  main.inert = showingDetail;
  document.querySelector(".sidebar").inert = showingDetail;
  document.querySelector("#playback-detail").inert = !playbackDetailOpen;
  document.querySelectorAll(".player-right .detail-panel-toggle, #lyric-translation-toggle").forEach(button => {
    button.inert = !playbackDetailOpen;
  });
  main.classList.toggle("settings-open", settingsOpen);
  main.classList.toggle("playlist-open", Boolean(currentPlaylist || currentCollection || pageView === "favorites") && !settingsOpen);
  main.classList.toggle("playlists-open", pageView === "playlists");
  main.classList.toggle("now-open", pageView === "now");
  main.classList.toggle("playback-detail-open", showingDetail);
  document.body.classList.toggle("playback-detail-active", showingDetail);
  if (!showingDetail) {
    cancelDetailTransition();
    stopCoverFlight();
    finishDetailCoverBlend();
    clearLyricTrails();
  }
  document.body.classList.toggle("settings-view", settingsOpen);
  document.querySelector("#recent-listening-summary").hidden = pageView !== "recent" || Boolean(currentPlaylist || currentCollection);
  updateListeningTimeDisplay();
  syncPlaybackVisuals();
  if (!playbackDetailOpen) coverAtmosphere.finish();
  return { main, settingsOpen, playbackDetailOpen };
}

const pageScrollPositions = new Map();
let renderedPageKey = null;
let renderedSearch = "";
let underlayDirty = false;
function render(navigation, returnScrollTop) {
  const main = document.querySelector("main");
  if (currentView === "player") {
    underlayDirty = true;
    renderPage(main.scrollTop);
    return;
  }
  const route = { view: currentView, playlist: currentPlaylist, sort: currentSort, collection: currentCollection };
  const key = JSON.stringify(route);
  const changed = key !== renderedPageKey;
  if (navigation === "return-from-player" && !changed && !underlayDirty && renderedSearch === query) {
    applyViewShellState();
    document.querySelector("#back-button").disabled =
      currentView === "library" && !currentPlaylist && !currentCollection && !selectedTrackIds.size;
    return;
  }
  underlayDirty = false;
  // Snapshot the outgoing geometry before adding the departing title or
  // changing navigation styles. No extra layout between these reads.
  const outgoingTop = main.scrollTop;
  const viewportHeight = main.clientHeight;
  if (changed) closePageMenus();
  const moving = (navigation === "navigate" || navigation === "back") && changed && renderedPageKey !== null &&
    !backgroundMode && !main.classList.contains("playback-detail-open");
  const motion = moving ? pageMotion.prepare(JSON.parse(renderedPageKey), route, navigation === "back") : null;
  if (changed && !motion) pageMotion.stop();
  // Remember the full list and only the latest search for each page.
  if (renderedPageKey !== null) {
    const previous = pageScrollPositions.get(renderedPageKey);
    pageScrollPositions.set(renderedPageKey, renderedSearch
      ? { top: previous?.top, search: renderedSearch, resultsTop: outgoingTop }
      : { top: outgoingTop });
  }
  const saved = pageScrollPositions.get(key);
  const search = currentView === "settings" ? "" : query;
  const savedScrollTop = returnScrollTop ?? (search ? (saved?.search === search ? saved.resultsTop : 0) : saved?.top ?? 0);
  renderedPageKey = key;
  renderedSearch = search;
  if (!selectedTrackIds.size) multiSelectionMode = false;
  renderPage(savedScrollTop, Boolean(motion), viewportHeight);
  if (outgoingTop !== savedScrollTop || savedScrollTop) main.scrollTop = savedScrollTop;
  if (motion) pageMotion.enter(motion);
  else pageMotion.checkFlight();
}

function renderEmptyState(count) {
  emptyState.classList.toggle("hidden", count > 0);
  const searching = Boolean(query);
  const states = {
    favorites: ["还没有喜欢的歌曲", "点击歌曲旁的爱心，将它收藏到这里。"],
    recent: ["还没有播放记录", "播放歌曲后，你可以在这里快速找到它。"],
    now: ["正在播放列表为空", "播放歌曲，或将歌曲添加到正在播放。"],
    playlists: ["还没有歌单", "创建歌单，或导入已有的播放列表。"]
  };
  const searchState = currentView === "playlists"
    ? ["没有匹配的播放列表", "试试其他名称，或者清空搜索查看全部播放列表。"]
    : ["没有匹配的歌曲", "试试其他关键词，或者清空搜索查看全部歌曲。"];
  const [title, detail] = searching ? searchState
    : currentPlaylist ? ["歌单尚未添加歌曲", "使用上方的添加歌曲按钮，充实这个歌单。"]
    : states[currentView] || ["这里还没有音乐", "添加电脑上的歌曲，或者导入已有的播放列表。"];
  emptyState.querySelector("h2").textContent = title;
  const icons = { favorites: "\uEB51", recent: "\uE823", now: "\uE768", playlists: "\uE8FD" };
  emptyState.querySelector(".empty-state-icon").textContent = searching ? "\uE721" : currentPlaylist ? "\uE8FD" : icons[currentView] || "\uE8D6";
  emptyState.querySelector("p").textContent = detail;
  emptyState.querySelector("#empty-add").hidden = searching || Boolean(currentPlaylist) || currentView !== "library";
  emptyState.querySelector("#empty-zpl").hidden = searching || Boolean(currentPlaylist) || !["library", "playlists"].includes(currentView);
  let clear = emptyState.querySelector(".clear-empty-search");
  if (!clear) {
    clear = document.createElement("button");
    clear.className = "secondary-button clear-empty-search";
    clear.textContent = "清空搜索";
    clear.addEventListener("click", clearSearch);
    emptyState.querySelector("div").append(clear);
  }
  clear.hidden = !searching;
}

async function showTrackContextMenu(trackId, event, inQueue = false) {
  event.preventDefault();
  if (inQueue && (draggedQueueTrackId || event.pointerType === "touch")) return;
  const track = tracks.find((item) => item.id === trackId);
  if (!track) return;
  const playlistName = currentPlaylist;
  const result = await window.MedoMenus.track({
    canSave: !track.transient,
    playlists: playlists.map((item) => item.name),
    currentPlaylist: playlistName,
    inQueue,
    isCurrent: trackId === playbackTargetId(),
    favorite: favorites.has(trackId)
  }, event);
  if (!result || (inQueue && (currentView !== "player" || !playbackQueueIds.includes(trackId)))) return;

  const currentTrackIndex = tracks.findIndex((item) => item.id === trackId);
  const currentTrack = tracks[currentTrackIndex];
  if (!currentTrack) return;
  if (result.action === "play") {
    playTrack(currentTrackIndex, inQueue);
  } else if (result.action === "play-next" || result.action === "add-to-queue") {
    const queueWasEmpty = !inQueue && !playbackQueueIds.some((id) => tracks.some((item) => item.id === id));
    const playNext = result.action === "play-next";
    const added = enqueueTracks([trackId], playNext);
    showActionFeedback(!added ? "所选歌曲已是当前播放歌曲" :
      playNext ? "已安排为下一首播放" : "已添加到正在播放");
    schedulePersist(["queue", "playback"]);
    if (inQueue) renderPlaybackDetail(event.type === "keydown" ? trackId : null);
    if (queueWasEmpty && added) playTrack(currentTrackIndex, true);
  } else if (result.action === "toggle-favorite") {
    toggleFavorite(trackId);
  } else if (result.action === "remove-from-queue") {
    await removeTrackFromPlaybackQueue(trackId);
  } else if (result.action === "create-playlist") {
    await createPlaylistWithTracks([trackId]);
  } else if (result.action === "add-to-playlist") {
    const playlist = playlists.find((item) => item.name === result.playlist);
    if (!playlist || !canSavePlaylistTracks([currentTrack])) return;
    const included = playlistMemberIds(playlist).includes(trackId);
    showActionFeedback(included ? "歌曲已在该歌单中" : `已添加到“${playlist.name}”`);
    if (!included) {
      if (!addTracksToPlaylist(playlist, [trackId])) return;
      persist();
      renderPlaylists();
    }
  } else if (result.action === "remove-from-playlist") {
    const playlist = playlists.find((item) => item.name === playlistName);
    if (!playlist) return;
    playlist.trackIds = playlistMemberIds(playlist).filter((id) => id !== trackId);
    currentTrack.playlists = (currentTrack.playlists || []).filter((name) => name !== playlist.name);
    persist();
    render();
  } else if (result.action === "remove-from-library") {
    if (!await confirmPlaylistAction("删除歌曲", `从 MedoMusic 音乐库中删除“${currentTrack.title}”？\n不会删除本地音频文件。`)) return;
    const currentId = tracks[currentIndex]?.id;
    if (currentTrack.path && (currentTrack.sourceDirectory || managedFolderForFile(currentTrack.path))) {
      excludedLibraryPaths.add(normalizedWindowsPath(currentTrack.path));
    }
    tracks = tracks.filter((item) => item.id !== trackId);
    playbackQueueIds = playbackQueueIds.filter((id) => id !== trackId);
    recent = recent.filter((id) => id !== trackId);
    favorites.delete(trackId);
    playlists.forEach((playlist) => {
      if (Array.isArray(playlist.trackIds)) playlist.trackIds = playlist.trackIds.filter((id) => id !== trackId);
    });
    reconcileCurrentTrack(currentId);
    persist();
    render();
  } else if (result.action === "show-album") {
    selectedTrackIds.clear();
    currentPlaylist = null;
    currentView = "library";
    currentSort = "albums";
    currentCollection = { type: "albums", name: currentTrack.album || "未知专辑", albumArtist: albumArtistName(currentTrack), anchorId: trackId };
    currentCollection.format = albumCollectionFormat(currentTrack);
    setActiveNav(document.querySelector('.nav-item[data-view="library"]'));
    document.querySelectorAll(".pivot").forEach((item) =>
      item.classList.toggle("active", item.dataset.sort === "albums")
    );
    render("navigate");
  } else if (result.action === "edit-info") {
    const edits = await editTrackInfo(currentTrack);
    if (!edits) return;
    const updated = tracks.find((item) => item.id === trackId);
    if (!updated) return;
    updated.title = edits.title || updated.title;
    updated.artist = edits.artist || "未知艺术家";
    updated.album = edits.album || "未知专辑";
    updated.userEditedMetadata = true;
    updated.metadataLoaded = true;
    persist();
    if (inQueue && currentView === "player" && trackId === tracks[currentIndex]?.id) updateNowPlaying(updated);
    else render();
  } else if (result.action === "properties") {
    const properties = await window.medo.showTrackProperties(currentTrack.path);
    showTrackPropertiesDialog(currentTrack, properties);
  } else if (result.action === "open-location") {
    const opened = await window.medo.showTrackInFolder(currentTrack.path);
    if (!opened) showPlaybackError(currentTrack, "无法打开歌曲所在位置");
  } else if (result.action === "select") {
    selectedTrackIds.clear();
    selectedTrackIds.add(trackId);
    multiSelectionMode = false;
    syncSelectionState();
  }
}

function renderPage(savedScrollTop, entering = false, viewportHeight = 0) {
  const { main, settingsOpen, playbackDetailOpen } = applyViewShellState();
  updateFavoriteButton();
  if (playbackDetailOpen) {
    document.querySelector("#back-button").disabled = false;
    renderPlaybackDetail();
    return;
  }
  // Reuse the small on-screen window when switching song lists. The same
  // track object keeps its image and handlers, never a stale index or count.
  const reuseRows = entering && !currentPlaylist && !currentCollection && currentSort === "songs" &&
    (currentView === "recent" || currentView === "library") && !draggedTrackId;
  const previousRows = disposeTrackWindow(reuseRows);
  disposeTrackWindow = () => {};
  metadataObserver?.disconnect();
  const overview = currentView === "playlists" ? playlists.filter(item => item.name.toLowerCase().includes(query)) : null;
  const visible = settingsOpen || overview ? [] : visibleTracks();
  // Batch actions operate on the visible tracks, including off-screen virtual rows.
  if (!settingsOpen && selectedTrackIds.size) {
    const selected = new Set();
    for (const track of visible) if (selectedTrackIds.has(track.id)) selected.add(track.id);
    selectedTrackIds = selected;
    if (!selectedTrackIds.size) multiSelectionMode = false;
  }
  document.querySelector("#back-button").disabled =
    currentView === "library" && !currentPlaylist && !currentCollection && !selectedTrackIds.size;
  const showLibraryTools = (currentView === "library" || currentView === "recent") && !currentPlaylist && !currentCollection;
  const hasSelection = selectedTrackIds.size > 0;
  const selectionVisible = multiSelectionMode && !settingsOpen && !playbackDetailOpen;
  main.classList.toggle("selection-mode", selectionVisible);
  setSelectionActionsVisible(selectionVisible);
  document.querySelector("#selection-count").textContent = `已选择 ${selectedTrackIds.size} 首`;
  document.querySelector("#shuffle-all").hidden = hasSelection || currentView !== "library" || !showLibraryTools || currentSort !== "songs";
  const recentPlaySort = document.querySelector("#recent-play-count-sort");
  recentPlaySort.hidden = hasSelection || currentView !== "recent" || currentSort !== "songs";
  recentPlaySort.classList.toggle("active", recentSortByPlays);
  recentPlaySort.setAttribute("aria-pressed", String(recentSortByPlays));
  document.querySelector("#sort-control").hidden = hasSelection || currentView !== "library" || !showLibraryTools || currentSort === "artists";
  const librarySortSelect = document.querySelector("#library-sort");
  librarySortSelect.querySelector('[value="artist"]').textContent = currentSort === "albums" ? "专辑艺术家" : "歌手";
  librarySortSelect.value = librarySort;
  document.querySelector("#library-sort-value").textContent =
    librarySortSelect.selectedOptions[0]?.textContent || "创建时间";
  document.querySelector("#view-title").textContent = titleForView();
  renderPlaylists();
  if (settingsOpen) {
    renderFolders();
    renderPlaylistHero([]);
    scheduleSettingsIndex();
    return;
  }

  if (overview) document.querySelector("#playlist-overview-count").textContent = `${overview.length} 个播放列表`;
  renderPlaylistHero(visible);
  metadataObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach(async (entry) => {
      const group = collectionMetadata.get(entry.target);
      if (group) {
        group.visible = entry.isIntersecting;
        if (!group.visible || group.loading) return;
        group.loading = true;
        try {
          while (group.next < group.tracks.length && group.visible && entry.target.isConnected &&
              observer === metadataObserver && ["library", "recent"].includes(currentView === "player" ? viewBeforePlayer : currentView)) {
            const member = group.tracks[group.next++];
            if (!member.metadataLoaded) await loadMetadata(member);
          }
          if (group.next === group.tracks.length) observer.unobserve(entry.target);
        } finally { group.loading = false; }
        return;
      }
      if (!entry.isIntersecting || !entry.target.isConnected) return;
      observer.unobserve(entry.target);
      const track = tracks.find((item) => item.id === entry.target.dataset.trackId);
      if (track) loadMetadata(track);
    });
  }, {
    root: document.querySelector("main"),
    rootMargin: "240px 0px"
  });
  document.querySelector("#track-count").textContent = overview ? `${overview.length} 个播放列表` : `${visible.length} 首歌曲`;
  renderEmptyState(overview ? overview.length : visible.length);
  if (!previousRows) {
    trackList.replaceChildren();
    trackList.className = "track-list";
    trackList.style.removeProperty("height");
  }
  const compactHeading = document.querySelector("#compact-track-heading");
  compactHeading.hidden = true;

  if (overview) {
    trackList.className = "track-list playlist-overview-list";
    const playlistOverviewIndex = new Map(tracks.map(track => [track.id, track]));
    const items = overview.map((playlist) => {
      const memberIds = playlistMemberIds(playlist);
      const firstId = memberIds.find(id => playlistOverviewIndex.has(id));
      const firstTrack = playlistOverviewIndex.get(firstId);
      return {
        name: playlist.name,
        count: memberIds.length,
        cover: playlist.cover || firstTrack?.cover || missingArt,
        firstTrackId: playlist.cover ? null : firstTrack?.id || null
      };
    });
    items.forEach((item) => {
      const button = document.createElement("button");
      button.className = "playlist-overview-item";
      button.dataset.playlistName = item.name;
      button.title = item.name;
      if (item.firstTrackId) button.dataset.trackId = item.firstTrackId;
      button.innerHTML = '<img class="playlist-overview-cover" alt="" loading="lazy" decoding="async"><strong></strong><small></small>';
      button.querySelector("img").src = item.cover;
      button.querySelector("strong").textContent = item.name;
      button.querySelector("small").textContent = `${item.count} 首歌曲`;
      if (item.firstTrackId) {
        const firstTrack = playlistOverviewIndex.get(item.firstTrackId);
        if (firstTrack && !firstTrack.metadataLoaded) loadMetadata(firstTrack).catch(() => {});
      }
      button.addEventListener("click", () => {
        openPlaylistView(item.name);
      });
      trackList.append(button);
    });
    return;
  }

  if (!currentPlaylist && !currentCollection && (currentView === "library" || currentView === "recent") &&
      (currentSort === "artists" || currentSort === "albums")) {
    renderCollectionCards(visible, savedScrollTop);
    return;
  }

  compactHeading.hidden = displayMode !== "compact" || !visible.length;
  compactHeading.classList.toggle("with-play-count", currentView === "recent");
  compactHeading.querySelector(".heading-play-count").hidden = currentView !== "recent";
  const rowTemplate = document.createElement("div");
  rowTemplate.innerHTML = `
    <button type="button" class="row-leading" title="选择歌曲"><span class="row-number" aria-hidden="true"></span><img class="row-cover" alt="" loading="lazy" decoding="async"><span class="selection-check glyph" aria-hidden="true">&#xE73E;</span></button>
    <div class="track-copy">
      <div class="track-title-line">
        <span class="now-playing-indicator" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="track-title"></span>
        <div class="row-actions">
          <button class="row-play glyph" title="播放">&#xE768;</button>
          <button class="row-queue glyph" title="添加到播放列表">&#xE710;</button>
        </div>
      </div>
    </div>
    <span class="row-artist"></span>
    <span class="row-album-name"></span>
    <span class="play-count" hidden></span>
    <button class="row-favorite"></button>
  `;
  const createTrackRow = (track) => {
    const row = rowTemplate.cloneNode(true);
    row.dataset.trackId = track.id;
    updateRowLabels(row, track);
    const selectionButton = row.querySelector(".row-leading");
    row.querySelector(".row-cover").src = track.cover || missingArt;
    let longPressTimer = null;
    let beginTrackDrag = null;
    let dragReadyAt = 0;
    let pointerId = null;
    let dragMotion = null;
    let dragPointerX = 0;
    let dragPointerY = 0;
    let suppressCheckboxPlaybackUntil = 0;
    row.addEventListener("click", () => {
      if (Date.now() < suppressRowClickUntil) return;
      if (multiSelectionMode) {
        selectedTrackIds.has(track.id) ? selectedTrackIds.delete(track.id) : selectedTrackIds.add(track.id);
        if (!selectedTrackIds.size) multiSelectionMode = false;
      } else {
        selectedTrackIds.clear();
        selectedTrackIds.add(track.id);
      }
      syncSelectionState();
    });
    row.addEventListener("dblclick", (event) => {
      if (multiSelectionMode || event.target.closest("button, .selection-check") || Date.now() < suppressCheckboxPlaybackUntil) return;
      selectedTrackIds.delete(track.id);
      multiSelectionMode = false;
      syncSelectionState();
      playTrack(tracks.findIndex(item => item.id === track.id));
    });
    selectionButton.addEventListener("click", (event) => {
      event.stopPropagation();
      suppressCheckboxPlaybackUntil = Date.now() + 500;

      if (!multiSelectionMode) {
        selectedTrackIds.clear();
        multiSelectionMode = true;
      }
      selectedTrackIds.has(track.id) ? selectedTrackIds.delete(track.id) : selectedTrackIds.add(track.id);
      if (!selectedTrackIds.size) multiSelectionMode = false;
      syncSelectionState();
    });
    row.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary || pointerId !== null || !canReorderTracks() ||
          event.target.closest("button, .row-leading")) return;
      clearTimeout(longPressTimer);
      pointerId = event.pointerId;
      dragPointerX = event.clientX;
      dragPointerY = event.clientY;
      dragReadyAt = performance.now() + 220;
      beginTrackDrag = () => {
        draggedTrackId = track.id;
        row.classList.add("drag-ready");
        row.setPointerCapture(pointerId);
        const dragPreview = document.createElement("div");
        dragPreview.className = "track-drag-preview";
        const previewCover = document.createElement("img");
        previewCover.src = track.cover || missingArt;
        previewCover.alt = "";
        const previewTitle = document.createElement("strong");
        previewTitle.textContent = track.title;
        const previewGrip = document.createElement("span");
        previewGrip.className = "glyph";
        previewGrip.innerHTML = "&#xE700;";
        dragPreview.append(previewCover, previewTitle, previewGrip);
        dragMotion = followListDrag(row, dragPreview, dragPointerX, dragPointerY, {
          scroller: "main", row: ".track-row", speed: 6000
        });
        document.body.classList.add("track-drag-active");
        navigator.vibrate?.(20);
      };
    });
    row.addEventListener("pointermove", (event) => {
      if (!(event.buttons & 1)) {
        beginTrackDrag = null;
        return;
      }
      if (event.pointerId === pointerId && draggedTrackId !== track.id && beginTrackDrag &&
          Math.hypot(event.clientX - dragPointerX, event.clientY - dragPointerY) >= 6) {
        if (performance.now() >= dragReadyAt) beginTrackDrag();
        else beginTrackDrag = null;
      }
      if (draggedTrackId !== track.id || event.pointerId !== pointerId) return;
      event.preventDefault();
      row.classList.add("dragging");
      dragMotion?.move(event);
    });
    row.addEventListener("pointerleave", () => {
      if (draggedTrackId !== track.id) { pointerId = null; beginTrackDrag = null; }
    });
    ["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
      row.addEventListener(eventName, (event) => {
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        clearTimeout(longPressTimer);
        beginTrackDrag = null;
        if (draggedTrackId === track.id) {
          suppressRowClickUntil = Date.now() + 350;
          const dropTargetId = dragMotion?.finish(event)?.dataset.trackId;
          if (eventName === "pointerup" && dropTargetId && dropTargetId !== track.id) {
            reorderTrack(track.id, dropTargetId);
          }
        }
        draggedTrackId = null;
        dragMotion = null;
        document.body.classList.remove("track-drag-active");
        row.classList.remove("dragging", "drag-ready");
      });
    });
    row.querySelector(".row-play").addEventListener("click", (event) => {
      event.stopPropagation();
      playTrack(tracks.findIndex(item => item.id === track.id));
    });
    row.querySelector(".row-queue").disabled = Boolean(track.transient);
    if (track.transient) row.querySelector(".row-queue").title = "外部歌曲无法保存到歌单，请先导入音乐库";
    row.querySelector(".row-queue").addEventListener("click", async (event) => {
      event.stopPropagation();
      if (!canSavePlaylistTracks([track])) return;
      const result = await window.MedoMenus.chooseTarget(playlists.map((playlist) => playlist.name), event.currentTarget);
      if (result?.action === "create-playlist") {
        await createPlaylistWithTracks([track.id]);
        return;
      }
      const target = playlists.find((playlist) => playlist.name === result?.playlist);
      if (!target) return;
      showActionFeedback(playlistMemberIds(target).includes(track.id) ? "歌曲已在该歌单中" : `已添加到“${target.name}”`);
      if (!addTracksToPlaylist(target, [track.id])) return;
      persist();
      renderPlaylists();
    });
    row.querySelector(".row-favorite").addEventListener("click", (event) => {
      event.stopPropagation();
      toggleFavorite(track.id);
      if (event.detail) animatePlayerToolButton(event.currentTarget);
    });
    row.addEventListener("contextmenu", (event) => showTrackContextMenu(track.id, event));
    return row;
  };
  const rowHeight = displayMode === "compact" ? 48 : 66;
  const stride = rowHeight + 2;
  const rows = new Map();
  let frame = null;
  trackList.classList.add("virtual-track-list");
  trackList.style.height = `${Math.max(0, visible.length * stride - 2)}px`;
  if (savedScrollTop) main.scrollTop = savedScrollTop;
  const renderWindow = () => {
    frame = null;
    // At the top, the first row is known. Insert the first window before
    // measuring the destination so the header and rows share one layout.
    const fromTop = viewportHeight && !savedScrollTop;
    if (!fromTop && !trackList.getClientRects().length) return;
    const chunk = entering ? 3 : 8;
    const height = fromTop ? viewportHeight : main.clientHeight;
    viewportHeight = 0;
    const windowSize = Math.max(entering ? 12 : INITIAL_TRACK_RENDER_LIMIT, Math.ceil(height / stride) + chunk * 3);
    const offset = fromTop ? 0 : main.getBoundingClientRect().top + main.clientTop - trackList.getBoundingClientRect().top;
    const start = Math.max(0, Math.min(
      Math.floor((Math.floor(offset / stride) - chunk) / chunk) * chunk,
      Math.max(0, visible.length - windowSize)
    ));
    const end = Math.min(visible.length, start + windowSize);
    for (const [index, row] of rows) {
      if (index >= start && index < end) continue;
      // Keep pointer capture and keyboard focus when their row leaves the viewport.
      if (row.dataset.trackId === draggedTrackId || row.contains(document.activeElement) || row.matches(":active")) continue;
      metadataObserver.unobserve(row);
      row.remove();
      rows.delete(index);
    }
    // Rows above and below the window may still own keyboard focus or a drag.
    let next = null;
    for (const [index, row] of rows) {
      if (index >= end && (!next || index < Number(next.dataset.index))) next = row;
    }
    for (let index = end - 1; index >= start; index--) {
      if (rows.has(index)) { next = rows.get(index); continue; }
      const track = visible[index];
      const existing = previousRows?.get(track);
      const row = existing || createTrackRow(track);
      if (existing) previousRows.delete(track);
      const selected = selectedTrackIds.has(track.id);
      row.className = `track-row${track.id === tracks[currentIndex]?.id ? " active" : ""}${selected ? " selected" : ""}`;
      if (row.dataset.index !== String(index)) {
        row.dataset.index = index;
        row.querySelector(".row-number").textContent = index + 1;
      }
      row.querySelector(".row-leading").setAttribute("aria-pressed", String(selected));
      syncFavoriteControl(row.querySelector(".row-favorite"), track);
      const playCount = row.querySelector(".play-count");
      playCount.hidden = currentView !== "recent";
      playCount.textContent = playCount.hidden ? "" : `${mergedPlayCount(track)} 次播放`;
      row.style.top = `${index * stride}px`;
      row.style.height = `${rowHeight}px`;
      if (!row.isConnected || row.nextElementSibling !== next) trackList.insertBefore(row, next);
      next = row;
      rows.set(index, row);
      observeMetadataRow(row, track);
    }
  };
  const scheduleWindow = () => { if (frame === null) frame = requestAnimationFrame(renderWindow); };
  const navigateResults = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.target.closest(".row-play")?.closest(".track-row");
    if (!row) return;
    const index = Number(row.dataset.index);
    const page = Math.max(1, Math.floor(main.clientHeight / stride) - 1);
    const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: visible.length - 1,
      PageUp: index - page, PageDown: index + page }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (target < 0 && query && event.key === "ArrowUp") { focusSearch(); return; }
    const next = Math.min(visible.length - 1, Math.max(0, target));
    if (!rows.has(next)) {
      main.scrollTop += trackList.getBoundingClientRect().top - main.getBoundingClientRect().top + next * stride;
      if (frame !== null) cancelAnimationFrame(frame);
      renderWindow();
    }
    const nextRow = rows.get(next);
    nextRow?.querySelector(".row-play").focus({ preventScroll: true });
    nextRow?.scrollIntoView({ block: "nearest", behavior: "instant" });
  };
  trackList.addEventListener("keydown", navigateResults);
  main.addEventListener("scroll", scheduleWindow, { passive: true });
  const resizeObserver = new ResizeObserver(scheduleWindow);
  resizeObserver.observe(main);
  resizeObserver.observe(trackList);
  renderWindow();
  if (previousRows) {
    for (const row of previousRows.values()) row.remove();
    previousRows.clear();
  }
  disposeTrackWindow = reuse => {
    trackList.removeEventListener("keydown", navigateResults);
    main.removeEventListener("scroll", scheduleWindow);
    resizeObserver.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    if (!reuse) return;
    const pool = new Map();
    for (const [index, row] of rows) pool.set(visible[index], row);
    rows.clear();
    return pool;
  };
}

function showActionFeedback(message, undo = null, actionLabel = "撤销") {
  let toast = document.querySelector("#action-feedback");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "action-feedback";
    toast.className = "action-feedback";
    toast.setAttribute("role", "status");
    document.body.append(toast);
  }
  clearTimeout(showActionFeedback.timer);
  toast.replaceChildren();
  const label = document.createElement("span");
  label.textContent = message;
  toast.append(label);
  if (undo) {
    const button = document.createElement("button");
    button.textContent = actionLabel;
    button.addEventListener("click", undo, { once: true });
    toast.append(button);
  }
  toast.hidden = false;
  toast.inert = false;
  showActionFeedback.timer = setTimeout(() => { toast.inert = true; toast.hidden = true; }, undo ? 8000 : 3500);
}

function updateMiniCoverState() {
  const button = document.querySelector("#open-playback-detail");
  const available = Boolean(tracks[currentIndex]);
  const expanded = currentView === "player";
  button.disabled = !available;
  button.setAttribute("aria-label", available ? (expanded ? "返回上一页" : "打开歌词页") : "请先选择歌曲");
  button.setAttribute("aria-expanded", String(expanded));
}

function updateNowPlaying(track) {
  updateMiniCoverState();
  const title = document.querySelector("#now-title");
  const artist = document.querySelector("#now-album");
  const artistName = track.artist || "未知艺术家";
  if (title.textContent !== track.title || artist.textContent !== artistName) {
    title.textContent = title.title = track.title;
    artist.textContent = artist.title = artistName;
    revealSurface(title.parentElement, { from: "translateY(7px)", duration: 230 });
  }
  const cover = document.querySelector("#mini-cover");
  const nextCover = track.cover || missingArt;
  if (cover.getAttribute("src") !== nextCover) {
    cover.src = nextCover;
    revealSurface(cover, { from: "scale(.93)", duration: 230 });
  }
  updateFavoriteButton();
  updateMediaSession(track);
  applyCoverTheme(nextCover);
  if (currentView === "player") renderPlaybackDetail();
  else prepareLyricLayout(track);
}

function detailFormat(track) {
  const parts = [track.format];
  if (track.bitsPerSample) parts.push(`${track.bitsPerSample}bit`);
  if (track.sampleRate) parts.push(`${(track.sampleRate / 1000).toFixed(1)}kHz`);
  if (track.bitrate) parts.push(`${Math.round(track.bitrate / 1000)}kbps`);
  return parts.filter(Boolean).join(" · ");
}

function finishDetailCoverBlend() {
  if (!detailCoverBlend) return;
  const { layer, incoming, outgoing } = detailCoverBlend;
  detailCoverBlend = null;
  incoming.cancel();
  outgoing.cancel();
  layer.remove();
}

// Capture the visible mix only when a second switch interrupts a cover fade.
function snapshotCoverBlend(image, blend) {
  const canvas = document.createElement("canvas");
  const size = Math.min(1024, Math.max(1, Math.ceil(image.clientWidth * window.devicePixelRatio)));
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.globalCompositeOperation = "lighter";
  for (const source of [image, blend.layer]) {
    const w = source.naturalWidth ?? source.width;
    const h = source.naturalHeight ?? source.height;
    if (!w || !h) continue;
    const ratio = coverFit === "contain" ? Math.min(size / w, size / h) : Math.max(size / w, size / h);
    const width = coverFit === "fill" ? size : w * ratio;
    const height = coverFit === "fill" ? size : h * ratio;
    const style = getComputedStyle(source);
    ctx.globalAlpha = Number(style.opacity);
    ctx.filter = style.filter;
    ctx.drawImage(source, (size - width) / 2, (size - height) / 2, width, height);
  }
  return canvas;
}

function changeDetailArtwork(image, resolved) {
  let layer = null;
  if (!coverFlight && !backgroundMode && currentView === "player" && detailTrackVisible && image.clientWidth) {
    if (detailCoverBlend) layer = snapshotCoverBlend(image, detailCoverBlend);
    if (!layer && image.complete && image.naturalWidth) layer = image.cloneNode(false);
  }
  finishDetailCoverBlend();
  image.src = resolved;
  if (!layer) return;
  layer.removeAttribute("id");
  layer.className = "outgoing-cover";
  layer.setAttribute("aria-hidden", "true");
  image.after(layer);
  const timing = { duration: 255, easing: "cubic-bezier(.32,.08,.2,1)", fill: "both" };
  const incoming = image.animate([{ opacity: 0 }, { opacity: 1 }], timing);
  const outgoing = layer.animate([{ opacity: 1 }, { opacity: 0 }], timing);
  detailCoverBlend = { layer, incoming, outgoing };
  outgoing.finished.then(() => {
    if (detailCoverBlend?.outgoing === outgoing) finishDetailCoverBlend();
  }).catch(() => {});
}

async function applyCoverTheme(cover) {
  const available = await coverAtmosphere.setCover(cover);
  if ((tracks[currentIndex]?.cover || missingArt) !== cover) return;
  const resolved = available ? cover : missingArt;
  if (coverFlight && coverFlight.artwork.getAttribute("src") !== resolved) {
    coverFlight.artwork.src = resolved;
  }
  const detail = document.getElementById("detail-cover");
  const mini = document.getElementById("mini-cover");
  if (detail.getAttribute("src") !== resolved) changeDetailArtwork(detail, resolved);
  if (mini.getAttribute("src") !== resolved) mini.src = resolved;
}

function attachQueueDrag(button, trackId) {
  let longPressTimer = null;
  let pointerId = null;
  let motion = null;

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || pointerId !== null) return;
    pointerId = event.pointerId;
    longPressTimer = setTimeout(() => {
      if (!button.isConnected || pointerId === null || !button.matches(":active")) return;
      draggedQueueTrackId = trackId;
      button.classList.add("drag-ready");
      button.setPointerCapture(pointerId);
      const preview = button.cloneNode(true);
      preview.className = "queue-drag-preview";
      preview.inert = true;
      motion = followListDrag(button, preview, event.clientX, event.clientY, {
        scroller: "#detail-queue-list", row: ".queue-item", speed: 2880
      });
      document.body.classList.add("queue-drag-active");
      navigator.vibrate?.(20);
    }, 320);
  });
  button.addEventListener("pointermove", (event) => {
    if (draggedQueueTrackId !== trackId || event.pointerId !== pointerId) return;
    event.preventDefault();
    button.classList.add("dragging");
    motion?.move(event);
  });
  button.addEventListener("pointerleave", () => {
    if (!motion) { clearTimeout(longPressTimer); pointerId = null; }
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
    button.addEventListener(eventName, (event) => {
      if (event.pointerId !== pointerId) return;
      pointerId = null;
      clearTimeout(longPressTimer);
      if (motion) {
        const dropTargetId = motion.finish(event)?.dataset.trackId;
        motion = null;
        suppressQueueClickUntil = Date.now() + 350;
        if (eventName === "pointerup" && dropTargetId && dropTargetId !== trackId) {
          const from = playbackQueueIds.indexOf(trackId);
          const to = playbackQueueIds.indexOf(dropTargetId);
          if (from >= 0 && to >= 0) {
            playbackQueueIds.splice(from, 1);
            playbackQueueIds.splice(to, 0, trackId);
            persist(["queue", "playback"]);
          }
        }
        draggedQueueTrackId = null;
        button.classList.remove("dragging", "drag-ready");
        document.body.classList.remove("queue-drag-active");
        renderPlaybackDetail();
      }
    });
  });
}

function renderDetailTitle(title) {
  const heading = document.querySelector("#detail-title");
  const edition = document.querySelector("#detail-edition");
  // Estimate the two-line heading budget without forcing a layout on every queue update.
  const isLong = text => text.replace(/[^\x00-\xff]/gu, "xx").length > 26;
  const suffix = isLong(title) && title.match(/（[^（）]+）$|\([^()]+\)$|【[^【】]+】$|\[[^\[\]]+\]$/u);
  const main = suffix?.index ? title.slice(0, suffix.index).trimEnd() : title;
  if (heading.title === title && heading.textContent === main) return;
  heading.textContent = main;
  heading.title = title;
  heading.classList.toggle("long-title", isLong(main));
  edition.hidden = main === title;
  edition.textContent = edition.title = edition.hidden ? "" : suffix[0];
}

function renderDetailLabels(track) {
  renderDetailTitle(track.title || "未知歌曲");
  const artistLabel = document.querySelector("#detail-artist");
  const albumLabel = document.querySelector("#detail-album");
  const formatLabel = document.querySelector("#detail-format");
  for (const [label, text] of [[artistLabel, track.artist || "未知艺术家"],
    [albumLabel, track.album || "未知专辑"], [formatLabel, detailFormat(track)]]) {
    if (label.textContent !== text) label.textContent = label.title = text;
  }
}

function renderPlaybackDetail(focusQueueId = null, entering = false) {
  cancelAnimationFrame(pendingQueueEntry);
  pendingQueueEntry = null;
  updatePlaylistSaveControls();
  const track = tracks[currentIndex];
  if (!track) return;
  [
    document.querySelector("#lyric-translation-toggle"),
    document.querySelector("#toggle-detail-track"),
    document.querySelector("#toggle-detail-queue")
  ].forEach((button) => {
    button.style.removeProperty("opacity");
    button.style.removeProperty("transform");
    button.style.removeProperty("visibility");
  });
  document.querySelector("#toggle-detail-track").hidden = false;
  document.querySelector("#toggle-detail-queue").hidden = false;
  const cover = track.cover || missingArt;
  applyCoverTheme(cover);
  renderDetailLabels(track);
  detailPrepared = true;
  preparingDetailFor = null;
  const trackChanged = detailQueueActiveTrackId !== track.id;
  if (trackChanged && detailQueueActiveTrackId && !entering && !detailTransition) {
    revealSurface(document.querySelector("#detail-title"), { from: "translateY(8px)", duration: 220 });
    revealSurface(document.querySelector(".detail-credits"), { from: "translateY(6px)", delay: 20, duration: 220 });
  }
  renderLyrics(track);
  ensureLyrics(track);

  // The queue is transparent during the first part of the cover flight.
  // Let the cover paint first, then index the queue before its reveal.
  if (entering && !backgroundMode && !detailTransition && focusQueueId === null) {
    const transitionId = playbackTransitionId;
    pendingQueueEntry = requestAnimationFrame(() => {
      pendingQueueEntry = requestAnimationFrame(() => {
        pendingQueueEntry = null;
        if (currentView === "player" && transitionId === playbackTransitionId && track === tracks[currentIndex]) {
          renderDetailQueue(track, trackChanged, null);
        }
      });
    });
  } else {
    renderDetailQueue(track, trackChanged, focusQueueId);
  }
}

function renderDetailQueue(track, trackChanged, focusQueueId) {
  const tracksById = new Map(tracks.map((item) => [item.id, item]));
  const queue = playbackQueueIds.map((id) => tracksById.get(id)).filter(Boolean);
  const queueCount = document.querySelector("#detail-queue-count");
  if (queueCount.title !== `${queue.length} 首歌曲`) {
    queueCount.title = `${queue.length} 首歌曲`;
    queueCount.innerHTML = `${queue.length}<span> 首歌曲</span>`;
  }
  const container = document.querySelector("#detail-queue-list");
  cancelAnimationFrame(detailQueueRenderFrame);
  detailQueueRenderFrame = null;
  const queueRowHeight = 64;
  const queueWindowSize = 20;
  const queueWindowChunk = 5;
  const queueCanvas = container.firstElementChild;
  queueCanvas.style.height = `${queue.length * queueRowHeight}px`;
  queueCanvas.style.setProperty("--queue-digits", String(queue.length).length);
  const queueHeight = () => container.clientHeight - parseFloat(getComputedStyle(container).paddingBlockStart) * 2;
  const renderQueueWindow = ({ refresh = false, focusIndex = -1 } = {}) => {
    if (focusIndex >= 0) {
      const top = focusIndex * queueRowHeight;
      const height = queueHeight();
      if (top < container.scrollTop) container.scrollTop = top;
      else if (top + queueRowHeight > container.scrollTop + height) container.scrollTop = top + queueRowHeight - height;
    }
    const requestedStart = Math.floor((Math.floor(container.scrollTop / queueRowHeight) - queueWindowChunk) / queueWindowChunk) * queueWindowChunk;
    const start = Math.max(0, Math.min(requestedStart, Math.max(0, queue.length - queueWindowSize)));
    if (!refresh && Number(container.dataset.windowStart) === start && (focusIndex < 0 || detailQueueRows.size <= queueWindowSize)) {
      if (focusIndex >= 0) detailQueueRows.get(focusIndex)?.focus({ preventScroll: true });
      return;
    }
    container.dataset.windowStart = String(start);
    for (const [index, button] of detailQueueRows) {
      if (button.dataset.trackId === queue[index]?.id &&
          ((index >= start && index < start + queueWindowSize) || button.dataset.trackId === draggedQueueTrackId ||
            (focusIndex < 0 && (button.contains(document.activeElement) || button.matches(":active"))))) continue;
      button.remove();
      detailQueueRows.delete(index);
    }
    queue.slice(start, start + queueWindowSize).forEach((item, offset) => {
      const index = start + offset;
      let button = detailQueueRows.get(index);
      if (!button) {
        button = document.createElement("button");
        button.className = "queue-item";
        button.dataset.trackId = item.id;
        button.dataset.index = index;
        button.setAttribute("aria-keyshortcuts", "Shift+F10");
        button.style.top = `${index * queueRowHeight}px`;
        button.innerHTML = '<span class="queue-index"></span><span class="queue-copy"><strong></strong><small></small></span>';
        button.querySelector(".queue-index").textContent = index + 1;
        button.addEventListener("click", () => {
          if (Date.now() < suppressQueueClickUntil) return;
          playTrack(tracks.findIndex((candidate) => candidate.id === item.id), true);
        });
        button.addEventListener("contextmenu", (event) => showTrackContextMenu(item.id, event, true));
        button.addEventListener("keydown", (event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            showTrackContextMenu(item.id, event, true);
          }
        });
        attachQueueDrag(button, item.id);
        const next = Math.min(...[...detailQueueRows.keys()].filter(key => key > index));
        queueCanvas.insertBefore(button, detailQueueRows.get(next) || null);
        detailQueueRows.set(index, button);
      }
      const title = button.querySelector("strong");
      const artist = button.querySelector("small");
      if (title.textContent !== item.title) title.textContent = item.title;
      if (artist.textContent !== (item.artist || "未知艺术家")) artist.textContent = item.artist || "未知艺术家";
      button.title = `${item.title} · ${artist.textContent}`;
    });
    for (const button of detailQueueRows.values()) {
      const active = button.dataset.trackId === track.id;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
    if (focusIndex >= 0) detailQueueRows.get(focusIndex)?.focus({ preventScroll: true });
  };
  const activeQueueIndex = queue.findIndex((item) => item.id === track.id);
  const rowTop = activeQueueIndex * queueRowHeight;
  const oldTop = detailQueueActiveIndex * queueRowHeight;
  const viewport = container.clientHeight;
  const canSlide = trackChanged && !detailTransition && isDetailQueueVisible() && !backgroundMode && detailQueueActiveIndex >= 0 &&
    oldTop + queueRowHeight > container.scrollTop && oldTop < container.scrollTop + viewport &&
    Math.abs(activeQueueIndex - detailQueueActiveIndex) <= 3;
  if (detailQueueActiveIndex !== activeQueueIndex) {
    queueCanvas.classList.toggle("moving-current", canSlide && activeQueueIndex >= 0);
    queueCanvas.classList.toggle("has-current", activeQueueIndex >= 0);
    queueCanvas.style.setProperty("--queue-current-y", `${Math.max(0, rowTop)}px`);
    detailQueueActiveIndex = activeQueueIndex;
  }
  detailQueueActiveTrackId = track.id;
  if (trackChanged && activeQueueIndex >= 0 && (rowTop < container.scrollTop || rowTop + queueRowHeight > container.scrollTop + viewport)) {
    container.scrollTo({ top: rowTop - (viewport - queueRowHeight) / 2, behavior: canSlide ? "smooth" : "instant" });
  }
  renderQueueWindow({ refresh: true, focusIndex: focusQueueId === null ? -1 : queue.findIndex(item => item.id === focusQueueId) });
  container.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const button = event.target.closest(".queue-item");
    if (!button || draggedQueueTrackId) return;
    const index = Number(button.dataset.index);
    const page = Math.max(1, Math.floor(queueHeight() / queueRowHeight) - 1);
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, PageUp: index - page,
      PageDown: index + page, Home: 0, End: queue.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    renderQueueWindow({ focusIndex: Math.max(0, Math.min(queue.length - 1, next)) });
  };
  container.onscroll = () => {
    if (detailQueueRenderFrame) return;
    detailQueueRenderFrame = requestAnimationFrame(() => {
      detailQueueRenderFrame = null;
      renderQueueWindow();
    });
  };
}

function toggleFavorite(id = tracks[currentIndex]?.id) {
  const track = tracks.find(item => item.id === id);
  if (track && (!track.transient || favorites.has(id))) setTrackFavorite(track, !favorites.has(id));
}

function syncFavoriteControl(button, track) {
  const active = Boolean(track && favorites.has(track.id));
  button.disabled = !track || Boolean(track.transient && !active);
  button.classList.toggle("active", active);
  button.setAttribute("aria-pressed", String(active));
  button.title = !track ? "请先选择歌曲" : button.disabled ? "添加到音乐库后可收藏" : active ? "取消收藏" : "收藏";
  button.setAttribute("aria-label", track ? `${button.title} · ${track.title}` : button.title);
  button.textContent = active ? "♥" : "♡";
}

function setTrackFavorite(track, active) {
  if (favorites.has(track.id) === active) return;
  if (active) favorites.add(track.id);
  else favorites.delete(track.id);
  schedulePersist("favorites");
  if (!active && (currentView === "favorites" || (currentView === "player" && viewBeforePlayer === "favorites"))) {
    selectedTrackIds.delete(track.id);
  }
  if (currentView === "favorites") {
    const buttons = [...trackList.querySelectorAll(".row-favorite")];
    const focused = buttons.indexOf(document.activeElement);
    render();
    if (focused >= 0) {
      const remaining = trackList.querySelectorAll(".row-favorite");
      (remaining[Math.min(focused, remaining.length - 1)] || document.querySelector(".playlist-favorites")).focus({ preventScroll: true });
    }
    return;
  }
  updateFavoriteButton();
  const count = document.querySelector(".playlist-favorites .playlist-count");
  if (count) count.textContent = favorites.size;
  const button = trackList.querySelector(`.track-row[data-track-id="${CSS.escape(track.id)}"] .row-favorite`);
  if (button) syncFavoriteControl(button, track);
}

function updateFavoriteButton() {
  syncFavoriteControl(favoriteButton, tracks[currentIndex]);
}

function applyTrayEnabled(enabled) {
  trayEnabled = Boolean(enabled);
  localStorage.setItem("medo.trayEnabled", String(trayEnabled));
  document.querySelectorAll(".tray-option").forEach((button) => {
    const active = (button.dataset.trayValue === "true") === trayEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  window.medo.setTrayEnabled(trayEnabled);
}

function scheduleStartupMaintenance() {
  const run = () => {
    migratePlaylistOrder();
    initializeDefaultLibrary();
    renderAppInfo();
    if (autoCheckUpdates) checkForAppUpdates(true);
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 2000 });
  } else {
    setTimeout(run, 300);
  }
}

function extensionTrack(track) {
  if (!track) return null;
  return {
    id: track.id,
    path: track.path,
    title: track.title,
    artist: track.artist || null,
    album: track.album || null,
    format: track.format || null,
    duration: Number(track.duration) || 0,
    playCount: mergedPlayCount(track),
    playlists: [...(track.playlists || [])],
    favorite: favorites.has(track.id),
    addedAt: Number(track.addedAt) || null,
    sourceDirectory: track.sourceDirectory || null
  };
}

function extensionPlaybackState() {
  return {
    currentTrack: extensionTrack(tracks[currentIndex]),
    playing: Boolean(audio.src && !audio.paused && !playbackPausePending),
    currentTime: Number(audio.currentTime) || 0,
    duration: Number(audio.duration) || 0,
    volume: desiredVolume,
    muted: audio.muted,
    playMode,
    queue: [...playbackQueueIds],
    libraryCount: tracks.filter((track) => !track.transient).length,
    playlistCount: playlists.length
  };
}

function setFavoriteFromExtension(trackId, favorite) {
  const track = tracks.find((item) => item.id === trackId);
  if (!track) throw new Error("track-not-found");
  const shouldFavorite = favorite !== false;
  if (shouldFavorite && track.transient) throw new Error("track-not-persistent");
  setTrackFavorite(track, shouldFavorite);
  persist("favorites");
  return extensionTrack(track);
}

async function handleMyFireflyCommand(payload = {}) {
  switch (payload.command) {
    case "get-state":
      return extensionPlaybackState();
    case "get-library":
      return {
        tracks: tracks.filter((track) => !track.transient).map(extensionTrack),
        playlists: playlists.map((playlist) => ({ ...playlist, trackIds: [...playlistMemberIds(playlist)] })),
        favorites: [...favorites],
        musicFolders: [...musicFolders]
      };
    case "add-tracks": {
      const paths = [...new Set((Array.isArray(payload.paths) ? payload.paths : [])
        .filter((value) => typeof value === "string" && value.trim()).slice(0, 200))];
      if (!paths.length) throw new Error("no-track-paths");
      const incoming = await window.medo.getExternalTracks(paths);
      return { added: mergeTracks(incoming).map(extensionTrack) };
    }
    case "create-playlist":
      return createPlaylistFromExtension(payload.name, payload.trackIds);
    case "update-playlist":
      return updatePlaylistFromExtension(payload.name, payload);
    case "delete-playlist":
      return deletePlaylistFromExtension(payload.name);
    case "set-favorite":
      return setFavoriteFromExtension(payload.trackId, payload.favorite);
    case "control": {
      const action = String(payload.action || "");
      if (action === "play") {
        requestPlayback();
      } else if (action === "pause") {
        pausePlayback();
      } else if (action === "toggle") {
        togglePlayback();
      } else if (action === "next") {
        nextTrack(1);
      } else if (action === "previous") {
        nextTrack(-1);
      } else if (action === "set-volume") {
        const nextVolume = Number(payload.value);
        if (!Number.isFinite(nextVolume)) throw new Error("invalid-volume");
        desiredVolume = Math.min(1, Math.max(0, nextVolume));
        volume.value = desiredVolume;
        ensureAudioProcessing();
        applyOutputVolume();
        updateVolumeDisplay();
      } else if (action === "set-muted") {
        audio.muted = Boolean(payload.value);
        updateMuteButton();
        window.medo.setTrayMuted(audio.muted);
      } else if (action === "seek") {
        const seconds = Number(payload.value);
        if (!Number.isFinite(seconds) || !audio.src) throw new Error("invalid-seek");
        seekPlaybackTo(Math.min(Math.max(0, seconds), Number(audio.duration) || seconds));
      } else if (action === "play-track") {
        const index = tracks.findIndex((track) => track.id === payload.trackId && !track.transient);
        if (index < 0) throw new Error("track-not-found");
        await playTrack(index, false);
      } else if (action === "set-mode") {
        if (!["list-once", "sequence", "shuffle", "repeat-one"].includes(payload.value)) throw new Error("invalid-play-mode");
        playMode = payload.value;
        updatePlayModeButton();
      } else {
        throw new Error("unsupported-control-action");
      }
      persist(["playback", "settings"]);
      return extensionPlaybackState();
    }
    default:
      throw new Error("unsupported-extension-command");
  }
}

function updateMuteButton() {
  const button = document.querySelector("#volume-button");
  const muted = audio.muted;
  button.innerHTML = muted ? "&#xE74F;" : "&#xE767;";
  button.title = muted ? "取消静音" : "静音";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(muted));
  button.classList.remove("active");
}

function updatePlayModeButton() {
  const button = document.querySelector("#play-mode-button");
  const modes = {
    "list-once": "列表播放（播放完暂停）",
    sequence: "列表循环",
    shuffle: "随机播放",
    "repeat-one": "单曲循环"
  };
  const current = modes[playMode] || modes.sequence;
  button.title = current;
  button.setAttribute("aria-label", `播放模式 · ${current}`);
  button.dataset.mode = modes[playMode] ? playMode : "sequence";
  button.classList.toggle("active", playMode !== "list-once");
}

async function renderAppInfo() {
  const info = await window.medo.getAppInfo().catch(error => {
    console.warn("Could not read application information", error);
    return null;
  });
  document.querySelector("#about-version").textContent = info?.version ? `${info.name} ${info.version}` : "读取失败";
  document.querySelector("#about-install-directory").textContent = info?.installDirectory || "读取失败";
}

function applyAutoUpdateSetting(enabled) {
  autoCheckUpdates = Boolean(enabled);
  localStorage.setItem("medo.autoCheckUpdates", String(autoCheckUpdates));
  document.querySelector("#auto-check-updates").checked = autoCheckUpdates;
}

document.querySelector("#auto-check-updates").addEventListener("change", event => applyAutoUpdateSetting(event.target.checked));
document.querySelector("#check-for-updates").addEventListener("click", () => checkForAppUpdates());
document.querySelector("#open-github-page").addEventListener("click", async event => {
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await window.medo.openGitHub();
  } catch {
    showActionFeedback("无法打开 GitHub，请检查默认浏览器设置");
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
});
document.querySelector("#reset-listening-time").addEventListener("click", async () => {
  if (listeningTimeMs <= 0 || document.querySelector("dialog[open]")) return;
  if (!await confirmPlaylistAction("重置听歌统计", "确认清空每日、每月、每年和总累计听歌时长？\n此操作不可撤销，最近播放记录和播放次数会保留。", "确认重置")) return;
  if (resetListeningTime()) showActionFeedback("听歌时长统计已重置");
});
const listeningMonthTrigger = document.querySelector("#listening-calendar-month");
const listeningMonthPicker = document.querySelector("#listening-month-picker");
listeningMonthPicker.addEventListener("beforetoggle", event => {
  if (event.newState === "open") {
    listeningPickerYear = Number(listeningCalendarMonth.slice(0, 4));
    renderListeningMonthPicker();
    requestAnimationFrame(() => {
      if (listeningMonthPicker.matches(":popover-open")) positionListeningMonthPicker();
    });
  }
});
listeningMonthPicker.addEventListener("toggle", event => {
  listeningMonthTrigger.setAttribute("aria-expanded", String(event.newState === "open"));
  if (event.newState === "open") {
    const selected = listeningMonthPicker.querySelector('[aria-pressed="true"]:not(:disabled)') ||
      listeningMonthPicker.querySelector("#listening-picker-months button:not(:disabled)");
    selected?.focus({ preventScroll: true });
  }
});
document.querySelector("#listening-picker-previous-year").addEventListener("click", () => {
  listeningPickerYear -= 1;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-next-year").addEventListener("click", () => {
  listeningPickerYear += 1;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-year").addEventListener("change", event => {
  const year = event.target.valueAsNumber;
  if (Number.isInteger(year) && year >= 1 && year <= new Date().getFullYear()) listeningPickerYear = year;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-year").addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  event.stopPropagation();
  event.target.dispatchEvent(new Event("change"));
  listeningMonthPicker.querySelector("#listening-picker-months button:not(:disabled)")?.focus();
});
listeningMonthPicker.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    listeningMonthPicker.hidePopover();
    listeningMonthTrigger.focus({ preventScroll: true });
    return;
  }
  const buttons = [...listeningMonthPicker.querySelectorAll("#listening-picker-months button")];
  const index = buttons.indexOf(document.activeElement);
  if (index < 0) return;
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 };
  if (event.key in offsets || event.key === "Home" || event.key === "End") {
    event.preventDefault();
    let next = event.key === "Home" ? 0 : event.key === "End" ? buttons.findLastIndex(button => !button.disabled) : index + offsets[event.key];
    next = Math.max(0, Math.min(buttons.length - 1, next));
    if (!buttons[next].disabled) buttons[next].focus();
  }
});
document.querySelector("#listening-picker-current").addEventListener("click", () => {
  listeningSelectedDate = listeningDateKey(new Date());
  showListeningMonth(listeningSelectedDate.slice(0, 7));
  listeningMonthPicker.hidePopover();
  listeningMonthTrigger.focus({ preventScroll: true });
});
document.addEventListener("scroll", event => {
  if (listeningMonthPicker.matches(":popover-open") && !listeningMonthPicker.contains(event.target)) listeningMonthPicker.hidePopover();
}, { capture: true });
window.addEventListener("resize", () => {
  if (listeningMonthPicker.matches(":popover-open")) listeningMonthPicker.hidePopover();
});
window.addEventListener("blur", () => {
  if (listeningMonthPicker.matches(":popover-open")) listeningMonthPicker.hidePopover();
});
document.querySelector("#listening-calendar-previous").addEventListener("click", () => moveListeningMonth(-1));
document.querySelector("#listening-calendar-next").addEventListener("click", () => moveListeningMonth(1));
document.querySelector("#listening-calendar-today").addEventListener("click", () => {
  listeningSelectedDate = listeningDateKey(new Date());
  showListeningMonth(listeningSelectedDate.slice(0, 7));
});

async function checkForAppUpdates(automatic = false) {
  const button = document.querySelector("#check-for-updates");
  const label = button.querySelector("span:last-child");
  if (button.disabled) return;
  button.disabled = true;
  button.classList.remove("latest", "failed");
  button.classList.add("checking");
  label.textContent = "\u6b63\u5728\u68c0\u67e5";
  let result;
  try {
    result = await window.medo.checkForUpdates({ automatic });
  } catch {
    result = { error: "unavailable" };
  }
  button.classList.remove("checking");
  if (result?.error) {
    button.classList.toggle("failed", !automatic);
    label.textContent = automatic ? "检查更新" : "检查失败";
  } else if (result?.updateAvailable) {
    label.textContent = `发现 ${result.latestVersion}`;
    if (automatic && autoCheckUpdates) {
      showActionFeedback(`发现新版本 MedoMusic ${result.latestVersion}`, async () => {
        try {
          await window.medo.openUpdateRelease(result.releaseUrl);
        } catch {
          showActionFeedback("更新页面未能打开，请稍后在设置中检查更新");
        }
      }, "查看更新");
    }
  } else {
    button.classList.add("latest");
    label.textContent = "\u8f6f\u4ef6\u5df2\u6700\u65b0";
  }
  button.disabled = false;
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

function updateSeekPreview() {
  if (progress.disabled || (seekPointerX === null && !progress.matches(":focus-visible"))) {
    seekPreview.hidden = true;
    return;
  }
  const bounds = progress.getBoundingClientRect();
  const travel = Math.max(1, bounds.width - 14);
  const ratio = seekPointerX === null ? Math.min(1, Math.max(0, audio.currentTime / audio.duration)) :
    Math.max(0, Math.min(1, (seekPointerX - bounds.left - 7) / travel));
  const preview = formatTime(ratio * audio.duration);
  if (seekPreview.textContent !== preview) seekPreview.textContent = preview;
  seekPreview.style.setProperty("--seek-pos", (7 + ratio * travel) + "px");
  seekPreview.hidden = false;
}

function updateProgressDisplay(position = audio.currentTime, duration = audio.duration) {
  const available = Number.isFinite(duration) && duration > 0 && !audio.error;
  const elapsed = available ? Math.min(duration, Math.max(0, position || 0)) : 0;
  const ratio = available ? elapsed / duration : 0;
  progress.disabled = !available;
  progress.value = ratio * 100;
  updateRangeGradient(progress, ratio);
  const current = formatTime(elapsed), end = formatTime(available ? duration : 0);
  if (manualLyricDialog.open) updateLyricAudioProgress(available, ratio, current, end);
  if (elapsedLabel.textContent !== current) elapsedLabel.textContent = current;
  if (durationLabel.textContent !== end) durationLabel.textContent = end;
  const description = current + " / " + end;
  if (progress.getAttribute("aria-valuetext") !== description) progress.setAttribute("aria-valuetext", description);
  if (!available) seekPreview.hidden = true;
  else if (seekPointerX !== null || document.activeElement === progress) updateSeekPreview();
}

function updateVolumeDisplay() {
  const percent = Math.round(Math.max(0, Math.min(1, desiredVolume)) * 100);
  const output = document.querySelector("#volume-percent");
  output.textContent = `${percent}%`;
  volume.setAttribute("aria-valuetext", output.textContent);
  output.style.setProperty("--volume-percent", percent);
  updateRangeGradient(volume, desiredVolume);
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

function setActiveNav(activeButton) {
  document.querySelectorAll(".nav-item[data-view]").forEach(item => {
    item.classList.toggle("active", item === activeButton);
    if (item === activeButton) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

function enterSettings() {
  if (currentView !== "settings" && !(currentView === "player" && viewBeforePlayer === "settings")) {
    viewBeforeSettings = {
      view: currentView,
      playlist: currentPlaylist,
      collection: currentCollection,
      navView: document.querySelector(".nav-item[data-view].active")?.dataset.view || null
    };
  }
  currentPlaylist = null;
  currentCollection = null;
  currentView = "settings";
  setActiveNav(document.querySelector('.nav-item[data-view="settings"]'));
}

function leaveSettings() {
  const previous = viewBeforeSettings;
  viewBeforeSettings = null;
  const canRestore = previous && (!previous.playlist || playlists.some(item => item.name === previous.playlist));
  currentView = canRestore ? previous.view : "library";
  currentPlaylist = canRestore ? previous.playlist : null;
  currentCollection = canRestore ? previous.collection : null;
  const navView = canRestore ? previous.navView : "library";
  setActiveNav(navView ? document.querySelector(`.nav-item[data-view="${navView}"]`) : null);
}

function goBack() {
  if (pendingDetailClose && currentView !== "player") return;
  let overviewReturn = null;
  if (currentView === "player") {
    closePlaybackDetail();
    return;
  } else if (selectedTrackIds.size || multiSelectionMode) {
    selectedTrackIds.clear();
    multiSelectionMode = false;
    render();
    animateContentChange();
    return;
  } else if (currentView === "settings") {
    leaveSettings();
  } else if (currentCollection) {
    closeCollection();
    return;
  } else if (currentPlaylist) {
    if (playlistOverviewReturn?.playlist?.name === currentPlaylist) overviewReturn = playlistOverviewReturn;
    playlistOverviewReturn = null;
    currentPlaylist = null;
    currentView = overviewReturn ? "playlists" : "library";
    if (overviewReturn) {
      clearTimeout(searchTimer);
      searchInput.value = overviewReturn.search;
      query = overviewReturn.search.trim().toLowerCase();
    }
    setActiveNav(overviewReturn ? null : document.querySelector('[data-view="library"]'));
  } else if (currentView !== "library") {
    currentView = "library";
    setActiveNav(document.querySelector('[data-view="library"]'));
  } else {
    return;
  }
  render("back", overviewReturn?.scrollTop);
  if (overviewReturn) {
    trackList.querySelector(`[data-playlist-name="${CSS.escape(overviewReturn.playlist.name)}"]`)?.focus({ preventScroll: true });
  }
}

function stopCoverFlight() {
  if (!coverFlight) return;
  const { surface, animation, frame, pulse } = coverFlight;
  coverFlight = null;
  animation.cancel();
  frame.prepend(pulse);
  surface.remove();
  document.body.classList.remove("cover-in-transit");
}

function directDetailMotion(animation, entering, fresh = false) {
  const duration = animation.effect.getTiming().duration;
  const rate = entering ? 1 : -1.28;
  if (fresh) {
    animation.playbackRate = rate;
    animation.currentTime = entering ? 0 : duration;
  }
  const atTarget = entering ? animation.currentTime >= duration : animation.currentTime <= 0;
  if (atTarget) {
    animation.playbackRate = rate;
    animation.finish();
  } else {
    animation.updatePlaybackRate(rate);
    animation.play();
  }
}

function coverTravelFrames(small, large, reshape = false) {
  const dx = small.left + small.width / 2 - large.left - large.width / 2;
  const dy = small.top + small.height / 2 - large.top - large.height / 2;
  const distance = Math.hypot(dx, dy);
  const bend = Math.min(26, distance * .06) / (distance || 1);
  return [0, .25, .5, .75, 1].map(offset => {
    const left = 1 - offset;
    const arc = 4 * offset * left * bend;
    const x = dx * left + dy * arc;
    const y = dy * left - dx * arc;
    const sx = offset + left * small.width / large.width;
    const sy = offset + left * small.height / large.height;
    if (reshape) {
      const width = large.width * sx, height = large.height * sy;
      return { offset, width: width + "px", height: height + "px",
        transform: `translate(${x + (large.width - width) / 2}px, ${y + (large.height - height) / 2}px)` };
    }
    return { offset, transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})` };
  });
}

function playCoverFlight(flight, entering, fresh = false) {
  flight.entering = entering;
  directDetailMotion(flight.animation, entering, fresh);
  flight.animation.finished.then(() => {
    if (coverFlight === flight && flight.entering === entering && flight.animation.playState === "finished") stopCoverFlight();
  }).catch(() => {});
}

function animateDetailCover(entering, miniStart) {
  const mini = document.querySelector("#mini-cover");
  const detail = document.querySelector("#detail-cover");
  const frame = detail.closest(".detail-cover-frame");
  const small = miniStart || mini.getBoundingClientRect();
  const large = frame.getBoundingClientRect();
  const end = entering ? large : small;
  if (backgroundMode || !detailTrackVisible || getComputedStyle(detail).visibility === "hidden" ||
      !small.width || !small.height || !large.width || !large.height) {
    stopCoverFlight();
    return;
  }
  const surface = coverFlight?.surface || document.createElement("div");
  const artwork = coverFlight?.artwork || new Image();
  const pulse = coverFlight?.pulse || frame.querySelector(".detail-pulse");
  let near = small, far = large, duration = detailTravelDuration;
  if (coverFlight) {
    const previousEnd = entering ? coverFlight.far : coverFlight.near;
    if (["left", "top", "width", "height"].every(key => Math.abs(previousEnd[key] - end[key]) < .5)) {
      if (coverFlight.entering !== entering) {
        playCoverFlight(coverFlight, entering);
      }
      return;
    }
    // A hover, panel toggle or resize can move the destination during the flight.
    const live = surface.getBoundingClientRect();
    if (entering) near = live;
    else far = live;
    const full = Math.hypot(large.x - small.x, large.y - small.y, large.width - small.width);
    const remaining = Math.hypot(live.x - end.x, live.y - end.y, live.width - end.width);
    duration = Math.max(70, Math.round(duration * Math.sqrt(Math.min(1, remaining / Math.max(1, full)))));
    coverFlight.animation.cancel();
  } else {
    surface.className = "detail-cover-frame detail-cover-flight";
    surface.setAttribute("aria-hidden", "true");
    const face = document.createElement("div");
    face.className = "detail-cover-face";
    artwork.alt = "";
    artwork.src = mini.currentSrc || mini.src;
    face.append(artwork);
    // Carry the live audio glow with the artwork so it cannot pop in on landing.
    surface.append(pulse, face);
    if (!entering && detailCoverBlend) {
      const mix = snapshotCoverBlend(detail, detailCoverBlend);
      finishDetailCoverBlend();
      if (mix) {
        face.append(mix);
        mix.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 155, fill: "forwards" }).finished.then(() => mix.remove()).catch(() => {});
      }
    }
    document.body.append(surface);
    // Both halos start in the same paint on entry. Only a departing cover
    // needs to adopt the phase of a halo that is already running.
    if (!entering && !reduceMotion.matches) {
      const frameHalo = frame.getAnimations({ subtree: true }).find(animation => animation.animationName === "cover-halo-breathe");
      const flightHalo = surface.getAnimations({ subtree: true }).find(animation => animation.animationName === "cover-halo-breathe");
      if (flightHalo && Number.isFinite(frameHalo?.currentTime)) flightHalo.currentTime = frameHalo.currentTime;
    }
  }
  Object.assign(surface.style, {
    left: `${far.left}px`, top: `${far.top}px`, width: `${far.width}px`, height: `${far.height}px`
  });
  document.body.classList.add("cover-in-transit");
  const animation = surface.animate(coverTravelFrames(near, far), {
    duration, fill: "both", easing: entering ? "cubic-bezier(.28,.68,.22,1)" : "cubic-bezier(.72,0,.67,.28)"
  });
  coverFlight = { near, far, surface, artwork, frame, pulse, animation, entering };
  playCoverFlight(coverFlight, entering, true);
}

function cancelDetailTransition() {
  if (!detailTransition) return;
  const animations = detailTransition;
  detailTransition = null;
  animations.forEach(animation => animation.cancel());
  document.body.classList.remove("detail-switching");
}

function animateDetailUnderlay(timing) {
  const main = document.querySelector("main");
  const sidebar = document.querySelector(".sidebar");
  if (!document.documentElement.hasAttribute("data-liquid-glass")) {
    return [
      main.animate([{ opacity: 1, transform: "none" }, { opacity: 0, offset: .44 },
        { opacity: 0, transform: "translateY(-9px) scale(.986)" }], timing),
      sidebar.animate([{ opacity: 1, transform: "none" }, { opacity: 0, offset: .42 },
        { opacity: 0, transform: "translateX(-18px)" }], timing)
    ];
  }

  // Fading main or the whole sidebar isolates every descendant backdrop.
  // Fade each pane with its contents on the same reversible cover timeline.
  const panels = [
    ...sidebar.querySelectorAll(":scope > :not(.sidebar-resizer, .nav-motion-trail)"),
    ...main.querySelectorAll(".page-header, .playlist-hero, .selection-actions")
  ];
  if (main.classList.contains("settings-open")) {
    panels.push(...main.querySelectorAll(".settings-index, .settings-group"));
  } else {
    panels.push(...main.querySelectorAll(".pivots, .library-tools, .liquid-sheet, #compact-track-heading, #track-list, #empty-state"));
  }
  const fade = [{ opacity: 1 }, { opacity: .76, offset: .22 }, { opacity: 0, offset: .6 }, { opacity: 0 }];
  const animations = panels.filter(panel => !panel.hidden && !panel.classList.contains("hidden"))
    .map(panel => panel.animate(fade, timing));
  if (!reduceMotion.matches) {
    if (!main.classList.contains("selection-mode")) {
      animations.push(main.animate([{ transform: "none" }, { transform: "translateY(-10px)" }], timing));
    }
    animations.push(sidebar.animate([{ transform: "none" }, { transform: "translateX(-14px)" }], timing));
  }
  return animations;
}

function animatePlaybackDetail(entering, miniStart) {
  if (backgroundMode) {
    cancelDetailTransition();
    stopCoverFlight();
    return Promise.resolve();
  }
  animateDetailCover(entering, miniStart);
  const fresh = !detailTransition;
  if (fresh) {
    const timing = { id: "detail-page-switch", duration: detailTravelDuration, fill: "both",
      easing: entering ? "cubic-bezier(.32,.65,.28,1)" : "cubic-bezier(.7,0,.68,.35)" };
    const fade = [{ opacity: 0 }, { opacity: .3, offset: .27 }, { opacity: 1 }];
    const animate = (selector, frames = fade) => document.querySelector(selector).animate(frames, timing);
    // Keep the text handoff on the reversible cover timeline, including a mid-flight reversal.
    const reveal = (offset, start, end) => [
      { opacity: 0, ...start }, { opacity: 0, offset }, { opacity: 1, ...end }
    ];
    detailTransition = [
      animate(".lyrics-stage", reveal(.44)),
      animate("#detail-backdrop"),
      animate(".detail-atmosphere"),
      ...animateDetailUnderlay(timing),
      animate("#detail-title", reveal(.42, { transform: "translateY(16px)" }, { transform: "none" })),
      animate(".detail-credits", reveal(.50, { translate: "0 12px" }, { translate: "none" })),
      animate(".lyrics-viewport", [{ transform: "translateY(12px)" }, { transform: "none" }])
    ];
    if (detailTrackVisible && !coverFlight) detailTransition.push(animate(".detail-track .detail-cover-frame"));
    if (isDetailQueueVisible()) {
      const queueFrames = compactPlaybackDetail.matches
        ? reveal(.52) : reveal(.52, { translate: "16px 0" }, { translate: "none" });
      detailTransition.push(animate(".detail-queue", queueFrames));
    }
    for (const button of document.querySelectorAll(".player-right .detail-panel-toggle, #lyric-translation-toggle:not([hidden])")) {
      detailTransition.push(button.animate([{ opacity: 0, translate: "0 5px" }, { opacity: 1, translate: "none" }], timing));
    }
  }
  const animations = detailTransition;
  const transitionId = playbackTransitionId;
  animations.forEach(animation => directDetailMotion(animation, entering, fresh));
  return animations[0].finished.catch(() => {}).then(() => {
    if (transitionId === playbackTransitionId && detailTransition === animations) cancelDetailTransition();
  });
}

function openPlaybackDetail() {
  if (!tracks[currentIndex]) return;
  if (currentView === "player") return;
  cancelIdleCallback(idleLyrics);
  idleLyrics = null;
  preparingDetailFor = null;
  delete document.querySelector("#playback-detail").dataset.prepare;
  ++playbackTransitionId;
  pendingDetailClose = null;
  pageMotion.stop();
  closePageMenus();
  const miniStart = document.querySelector("#mini-cover").getBoundingClientRect();
  viewBeforePlayer = currentView;
  currentView = "player";
  lyricPresentationSuspended = true;
  document.querySelector("main").classList.remove("playback-detail-closing");
  document.body.classList.remove("playback-detail-exiting");
  if (document.activeElement?.closest("main,.sidebar")) {
    document.querySelector("#open-playback-detail").focus({ preventScroll: true });
  }
  // Keep the outgoing page visible throughout layout and the shared cover flight.
  if (!backgroundMode) document.body.classList.add("detail-switching");
  applyViewShellState();
  document.querySelector("#back-button").disabled = false;
  // Resolve the cached rows at the current playback time during the initial
  // layout. Only the stage fades in, even after several lines elapsed offscreen.
  if (!detailTransition) lyricsLines.classList.add("positioning");
  try {
    renderPlaybackDetail(null, true);
    animatePlaybackDetail(true, miniStart);
  } finally {
    lyricsLines.classList.remove("positioning");
  }
}

function closePlaybackDetail() {
  if (currentView !== "player") return pendingDetailClose || Promise.resolve();
  cancelAnimationFrame(pendingQueueEntry);
  pendingQueueEntry = null;
  closePageMenus();
  const transitionId = ++playbackTransitionId;
  const main = document.querySelector("main");
  main.classList.add("playback-detail-closing");
  if (document.activeElement?.closest("#playback-detail,.detail-panel-toggle,#lyric-translation-toggle,#back-button")) {
    document.querySelector("#open-playback-detail").focus({ preventScroll: true });
  }
  currentView = viewBeforePlayer;
  document.body.classList.add("playback-detail-exiting");
  if (!backgroundMode) document.body.classList.add("detail-switching");
  render("return-from-player");
  pendingDetailClose = animatePlaybackDetail(false).then(() => {
    if (transitionId !== playbackTransitionId) return;
    pendingDetailClose = null;
    main.classList.remove("playback-detail-closing");
    document.body.classList.remove("playback-detail-exiting");
    applyViewShellState();
    persist("playback");
  });
  return pendingDetailClose;
}

function revealSurface(element, { from = "translateY(9px)", delay = 0, duration = 220 } = {}) {
  if (backgroundMode || !element?.getClientRects().length) return;
  const previous = surfaceAnimations.get(element);
  const style = getComputedStyle(element);
  if (style.visibility === "hidden") return;
  const live = previous && { opacity: style.opacity, transform: style.transform };
  previous?.cancel();
  const animation = element.animate([
    live || { opacity: .54, transform: from }, { opacity: style.opacity, transform: style.transform }
  ], { duration, delay: live ? 0 : delay, fill: "backwards", easing: "cubic-bezier(.2,.82,.22,1)" });
  surfaceAnimations.set(element, animation);
  animation.finished.then(() => {
    if (surfaceAnimations.get(element) === animation) surfaceAnimations.delete(element);
  }).catch(() => {});
}

function animateContentChange() {
  if (!backgroundMode) pageMotion.refresh();
}

async function choosePlaylistCover() {
  if (!currentPlaylist || currentCollection) return;
  const playlist = playlists.find((item) => item.name === currentPlaylist);
  if (!playlist) return;
  const cover = await window.medo.chooseCover();
  if (!cover || !playlists.includes(playlist)) return;
  playlist.cover = cover;
  persist("playlists");
  if (currentView === "playlists" || (currentView === "library" && currentPlaylist === playlist.name)) render();
}

document.querySelector("#add-folder").addEventListener("click", chooseFolder);
document.querySelector("#settings-add-folder").addEventListener("click", chooseFolder);
document.querySelector("#refresh-library").addEventListener("click", rebuildMusicLibraryIndex);
document.querySelector("#empty-add").addEventListener("click", chooseFolder);
document.querySelector("#add-files").addEventListener("click", chooseFiles);
document.querySelector("#header-playlist").addEventListener("click", choosePlaylist);
document.querySelector("#empty-zpl").addEventListener("click", choosePlaylist);
document.querySelector("#shuffle-all").addEventListener("click", () => startShuffledPlayback(true));
document.querySelector("#playlist-shuffle").addEventListener("click", () => startShuffledPlayback());
document.querySelector("#recent-play-count-sort").addEventListener("click", (event) => {
  recentSortByPlays = !recentSortByPlays;
  event.currentTarget.classList.toggle("active", recentSortByPlays);
  event.currentTarget.setAttribute("aria-pressed", String(recentSortByPlays));
  persist("settings");
  render();
  animateContentChange();
});
document.querySelector("#detail-clear-queue").addEventListener("click", (event) => {
  animatePlayerToolButton(event.currentTarget);
  clearCurrentPlayback();
  replacePlaybackQueue([]);
  playbackFailedIds.clear();
  shuffleQueueSignature = "";
  shuffleRemainingIds = [];
  shuffleHistoryIds = [];
  shuffleHistoryIndex = -1;
  lastPreviousRestartAt = 0;
  lastPreviousRestartTrackId = null;
  persist(["queue", "playback"]);
  closePlaybackDetail();
});
const lyricRefreshButtons = document.querySelectorAll("#detail-refresh-lyrics, #lyric-quick-refresh");
async function handleLyricRefresh({ currentTarget }) {
  if (!tracks[currentIndex] || currentTarget.classList.contains("loading")) return;
  for (const button of lyricRefreshButtons) {
    button.classList.add("loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    await refreshCurrentLyricsFromNetwork();
  } finally {
    for (const button of lyricRefreshButtons) {
      button.classList.remove("loading");
      button.removeAttribute("aria-busy");
    }
  }
  animatePlayerToolButton(currentTarget);
}
for (const button of lyricRefreshButtons) button.addEventListener("click", handleLyricRefresh);
document.querySelector("#cancel-selection").addEventListener("click", () => {
  selectedTrackIds.clear();
  multiSelectionMode = false;
  render();
});
document.querySelector("#select-all").addEventListener("click", () => {
  visibleTracks().forEach((track) => selectedTrackIds.add(track.id));
  render();
});
document.querySelector("#play-selected").addEventListener("click", () => {
  const selected = visibleTracks().filter((track) => selectedTrackIds.has(track.id));
  if (!selected.length) return;
  replacePlaybackQueue(selected.map((track) => track.id));
  selectedTrackIds.clear();
  multiSelectionMode = false;
  playTrack(tracks.findIndex((track) => track.id === playbackQueueIds[0]), true);
  render();
});
function queueSelectedTracks(playNext) {
  const selected = visibleTracks().filter((track) => selectedTrackIds.has(track.id)).map((track) => track.id);
  const added = enqueueTracks(selected, playNext);
  showActionFeedback(added ? `已将 ${added} 首歌曲${playNext ? "安排为下一首播放" : "添加到正在播放"}` : "所选歌曲已是当前播放歌曲");
  selectedTrackIds.clear();
  multiSelectionMode = false;
  persist(["queue", "playback"]);
  render();
}
document.querySelector("#next-selected").addEventListener("click", () => queueSelectedTracks(true));
document.querySelector("#append-selected").addEventListener("click", () => queueSelectedTracks(false));
document.querySelector("#queue-selected").addEventListener("click", () => {
  const selected = visibleTracks().filter(track => selectedTrackIds.has(track.id));
  if (!selected.length || !canSavePlaylistTracks(selected) || document.querySelector(".playlist-picker-dialog[open]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "track-info-dialog playlist-picker-dialog";
  dialog.setAttribute("aria-labelledby", "playlist-picker-title");
  dialog.innerHTML = `
    <form method="dialog">
      <header class="dialog-heading"><span class="glyph dialog-icon" aria-hidden="true">&#xE8FD;</span>
        <div><h2 id="playlist-picker-title">添加到歌单</h2><p></p></div>
      </header>
      <div class="playlist-picker-options"></div>
      <footer><button value="cancel">取消</button></footer>
    </form>`;
  dialog.querySelector("header p").textContent = selected.length === 1 ? selected[0].title : `已选择 ${selected.length} 首歌曲`;
  const list = dialog.querySelector(".playlist-picker-options");
  const createButton = document.createElement("button");
  createButton.type = "button";
  createButton.className = "playlist-picker-create";
  createButton.textContent = "创建新播放列表";
  createButton.setAttribute("aria-label", "创建新播放列表");
  createButton.addEventListener("click", async () => {
    dialog.close();
    const playlist = await createPlaylistWithTracks(selected.map(track => track.id));
    if (!playlist) return;
    selectedTrackIds.clear();
    multiSelectionMode = false;
    render();
  });
  list.append(createButton);
  if (playlists.length) {
    const separator = document.createElement("div");
    separator.setAttribute("role", "separator");
    list.append(separator);
  }
  const byId = new Map(tracks.map(track => [track.id, track]));
  playlists.forEach(playlist => {
    const button = document.createElement("button");
    button.type = "button";
    const ids = playlistMemberIds(playlist);
    const cover = document.createElement("img");
    cover.alt = "";
    cover.loading = "lazy";
    cover.src = playlist.cover || byId.get(ids[0])?.cover || missingArt;
    const name = document.createElement("span");
    name.title = name.textContent = playlist.name;
    const count = document.createElement("small");
    count.textContent = `${ids.length} 首`;
    button.append(cover, name, count);
    button.addEventListener("click", () => {
      if (!playlists.includes(playlist)) return;
      const existingIds = new Set(playlistMemberIds(playlist));
      const addedCount = selected.filter(track => !existingIds.has(track.id)).length;
      if (!addTracksToPlaylist(playlist, selected.map(track => track.id))) return;
      showActionFeedback(addedCount ? `已添加 ${addedCount} 首到“${playlist.name}”` : "所选歌曲已在该歌单中");
      selectedTrackIds.clear();
      multiSelectionMode = false;
      persist();
      dialog.close();
      render();
    });
    list.append(button);
  });
  dialog.addEventListener("close", () => removeAfterFade(dialog), { once: true });
  showTransientDialog(dialog);
});
document.querySelector("#remove-selected").addEventListener("click", () => {
  const playlist = playlists.find(item => item.name === currentPlaylist);
  if (!playlist) return;
  const ids = new Set(visibleTracks().filter(track => selectedTrackIds.has(track.id)).map(track => track.id));
  const originalOrder = [...playlistMemberIds(playlist)];
  showActionFeedback(`已从列表中移除 ${ids.size} 首歌曲`, () => {
    if (!playlists.includes(playlist)) return;
    const existing = new Set(playlist.trackIds || []);
    const valid = new Set(tracks.map(track => track.id));
    playlist.trackIds = [...originalOrder.filter(id => valid.has(id) && (ids.has(id) || existing.has(id))),
      ...(playlist.trackIds || []).filter(id => !originalOrder.includes(id))];
    tracks.forEach(track => {
      if (ids.has(track.id)) track.playlists = [...new Set([...(track.playlists || []), playlist.name])];
    });
    persist();
    render();
    showActionFeedback("已恢复移除的歌曲");
  });
  playlist.trackIds = originalOrder.filter(id => !ids.has(id));
  tracks.forEach(track => {
    if (ids.has(track.id)) track.playlists = (track.playlists || []).filter(name => name !== playlist.name);
  });
  selectedTrackIds.clear();
  multiSelectionMode = false;
  persist();
  render();
});
document.querySelector("#playlist-play-all").addEventListener("click", () => {
  const first = visibleTracks()[0];
  if (first) playTrack(tracks.findIndex((track) => track.id === first.id));
});
document.querySelector("#playlist-add-songs").addEventListener("click", addSongsToCurrentPlaylist);
document.querySelector("#playlist-export").addEventListener("click", () => {
  const favoriteList = currentView === "favorites";
  const playlist = playlists.find(item => item.name === currentPlaylist);
  if (favoriteList || playlist) exportPlaylistFile(favoriteList ? "喜欢" : playlist.name,
    favoriteList ? favoriteTrackIds() : playlistMemberIds(playlist));
});
document.querySelector("#playlist-rename").addEventListener("click", renameCurrentPlaylist);
document.querySelector("#playlist-delete").addEventListener("click", deleteCurrentPlaylist);
document.querySelector("#detail-save-queue").addEventListener("click", savePlaybackQueueAsPlaylist);
document.querySelector("#playlist-art").addEventListener("click", choosePlaylistCover);
document.querySelector("#open-playback-detail").addEventListener("click", () => {
  if (currentView === "player") {
    closePlaybackDetail();
    return;
  }
  openPlaybackDetail();
});
document.querySelector("#back-button").addEventListener("click", goBack);
function syncSidebarState() {
  document.querySelector(".app-shell").classList.toggle("sidebar-collapsed", sidebarCollapsed);
  document.querySelector(".menu-button").setAttribute("aria-expanded", String(!sidebarCollapsed));
  document.querySelector(".side-search input").inert = sidebarCollapsed;
  document.querySelector("#search-clear").inert = sidebarCollapsed;
  document.querySelector("#search-open").tabIndex = sidebarCollapsed ? 0 : -1;
  document.querySelector(".playlist-list").inert = sidebarCollapsed;
  sidebarResizer.tabIndex = sidebarCollapsed ? -1 : 0;
  sidebarResizer.setAttribute("aria-valuenow", String(sidebarWidth));
}
document.querySelector(".menu-button").addEventListener("click", () => {
  pageMotion.toggleSidebar(() => {
    sidebarCollapsed = !sidebarCollapsed;
    syncSidebarState();
  });
  localStorage.setItem("medo.sidebarCollapsed", String(sidebarCollapsed));
});
const sidebarResizer = document.querySelector("#sidebar-resizer");
let sidebarDrag = null;
function setSidebarWidth(width) {
  pageMotion.stop();
  sidebarWidth = Math.round(Math.min(360, Math.max(190, width)));
  document.documentElement.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
  sidebarResizer.setAttribute("aria-valuenow", String(sidebarWidth));
}
sidebarResizer.addEventListener("pointerdown", (event) => {
  if (sidebarCollapsed || sidebarDrag || event.button !== 0) return;
  sidebarDrag = { id: event.pointerId, x: event.clientX, width: sidebarWidth };
  sidebarResizer.setPointerCapture(event.pointerId);
  document.body.classList.add("resizing-sidebar");
});
sidebarResizer.addEventListener("pointermove", event => {
  if (event.pointerId === sidebarDrag?.id) setSidebarWidth(sidebarDrag.width + event.clientX - sidebarDrag.x);
});
function finishSidebarDrag(event) {
  if (event.pointerId !== sidebarDrag?.id) return;
  sidebarDrag = null;
  document.body.classList.remove("resizing-sidebar");
  localStorage.setItem("medo.sidebarWidth", String(sidebarWidth));
}
["pointerup", "pointercancel", "lostpointercapture"].forEach(type => sidebarResizer.addEventListener(type, finishSidebarDrag));
sidebarResizer.addEventListener("keydown", event => {
  const widths = { ArrowLeft: sidebarWidth - 10, ArrowRight: sidebarWidth + 10, Home: 190, End: 360 };
  if (sidebarCollapsed || !Object.hasOwn(widths, event.key)) return;
  event.preventDefault();
  setSidebarWidth(widths[event.key]);
  localStorage.setItem("medo.sidebarWidth", String(sidebarWidth));
});
document.querySelector("#window-minimize").addEventListener("click", window.medo.minimizeWindow);
document.querySelector("#window-maximize").addEventListener("click", window.medo.toggleMaximizeWindow);
window.medo.onWindowMaximized((maximized) => {
  const button = document.querySelector("#window-maximize");
  button.classList.toggle("is-maximized", maximized);
  button.title = maximized ? "还原" : "最大化";
  button.setAttribute("aria-label", button.title);
});
document.querySelector("#window-close").addEventListener("click", window.medo.closeWindow);
function closeCollection() {
  if (!currentCollection) return;
  const { name, albumArtist, format } = currentCollection;
  const key = collectionCardKey(name, albumArtist, format);
  currentCollection = null;
  render("back");
  trackList.querySelector(`[data-collection-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
document.querySelector("#collection-back").addEventListener("click", closeCollection);
playButton.addEventListener("click", togglePlayback);

const transportAnimations = new WeakMap();
function animatePlayerToolButton(button) {
  if (backgroundMode || !button?.isConnected || button.disabled) return;
  const from = getComputedStyle(button).transform;
  const previous = transportAnimations.get(button);
  previous?.motion.cancel();
  previous?.ring?.cancel();
  const resting = getComputedStyle(button).transform;
  const direction = button.id === "next-button" ? 1 : button.id === "previous-button" ? -1 : 0;
  const liked = button.matches(".row-favorite.active, .heart-button.active");
  const motion = button.animate([
    { transform: from },
    { transform: direction ? `translateX(${direction * 3}px) scale(.96)` : "scale(.94)", offset: .22 },
    { transform: direction ? `translateX(${-direction}px)` : liked ? "translateY(-2px) scale(1.13)" : "scale(1.025)", offset: .54 },
    { transform: resting }
  ], { duration: liked ? 232 : 144, easing: "cubic-bezier(.25,.72,.28,1)" });
  const ring = liked && button.animate([
    { opacity: 0, transform: "scale(.55)" }, { opacity: .8, offset: .25 },
    { opacity: 0, transform: "scale(1.28)" }
  ], { pseudoElement: "::after", duration: 242, easing: "ease-out" });
  transportAnimations.set(button, { motion, ring: ring || null });
}
document.querySelector(".controls").addEventListener("click", event => {
  if (event.detail) animatePlayerToolButton(event.target.closest("button"));
});
document.querySelector("#previous-button").addEventListener("click", () => nextTrack(-1));
document.querySelector("#next-button").addEventListener("click", () => nextTrack(1));
favoriteButton.addEventListener("click", () => toggleFavorite());

document.querySelector("#play-mode-button").addEventListener("click", () => {
  playMode = playMode === "list-once" ? "sequence" :
    playMode === "sequence" ? "shuffle" :
      playMode === "shuffle" ? "repeat-one" : "list-once";
  localStorage.setItem("medo.playMode", playMode);
  if (playMode === "shuffle") {
    shuffleQueueSignature = "";
    shuffleRemainingIds = [];
    shuffleHistoryIds = [];
    shuffleHistoryIndex = -1;
  }
  updatePlayModeButton();
});
document.querySelector("#playlists-overview").addEventListener("click", () => {
  if (currentView === "playlists" && !selectedTrackIds.size && !multiSelectionMode) return;
  selectedTrackIds.clear();
  multiSelectionMode = false;
  currentPlaylist = null;
  currentCollection = null;
  currentView = "playlists";
  setActiveNav(null);
  render("navigate");
});

function updateDetailPanelVisibility(button, visible, hiddenClass) {
  // Keep the same line in view as a narrower column wraps preceding lyrics.
  const reflow = currentView === "player" && document.body.classList.contains(hiddenClass) === visible &&
    !lyricsLines.classList.contains("unsynced");
  const anchor = reflow && (lyricInspectionActive ? nearestLyricLine(lyricInspectionOffset) : renderedLyricElements[activeLyricIndex]);
  const center = () => anchor.offsetTop + anchor.offsetHeight / 2;
  const previous = anchor && center();
  document.body.classList.toggle(hiddenClass, !visible);
  button.classList.toggle("active", visible);
  button.setAttribute("aria-pressed", String(visible));
  if (!anchor) return;
  const delta = previous - center();
  if (!delta) return;
  const offset = freezeLyricFollow() + delta;
  if (lyricInspectionActive) {
    lyricInspectionOffset = clampLyricInspectionOffset(offset);
    lyricDragStartOffset += delta;
    lyricsLines.style.transform = `translateY(${lyricInspectionOffset}px)`;
  } else {
    lyricsLines.style.transform = `translateY(${offset}px)`;
    animateLyricFollow(lyricsLines, anchor);
  }
}

function finishDetailPanelMotion(surfaces) {
  for (const element of surfaces) {
    element.getAnimations().filter(animation => animation.id === "detail-panel-toggle").forEach(animation => animation.cancel());
    element.style.removeProperty("width");
  }
}

function animateDetailPanelToggle(button, visible, hiddenClass) {
  const surfaces = [...document.querySelector(".detail-layout").children].filter(element =>
    !compactPlaybackDetail.matches || element !== detailQueuePanel);
  const before = new Map(surfaces.map((element) => [element, {
    rect: element.getBoundingClientRect(), width: element.offsetWidth, opacity: Number(getComputedStyle(element).opacity),
    visible: getComputedStyle(element).visibility !== "hidden"
  }]));
  finishDetailPanelMotion(surfaces);
  updateDetailPanelVisibility(button, visible, hiddenClass);
  if (!detailTrackVisible) stopCoverFlight();
  if (backgroundMode) return;
  animatePlayerToolButton(button);
  const leaving = new Set(surfaces.filter(element => getComputedStyle(element).visibility === "hidden" && before.get(element).visible));
  for (const element of leaving) element.style.width = `${before.get(element).width}px`;
  if (coverFlight) animateDetailCover(currentView === "player");
  surfaces.forEach((element) => {
    const previous = before.get(element);
    const after = element.getBoundingClientRect();
    const outgoing = leaving.has(element);
    if (!outgoing && getComputedStyle(element).visibility === "hidden") return;
    const direction = element.classList.contains("detail-track") ? -1 : 1;
    const centered = element.classList.contains("lyrics-stage");
    const deltaX = previous.visible
      ? previous.rect.left - after.left + (centered ? (previous.rect.width - after.width) / 2 : 0)
      : direction * 22;
    const deltaY = previous.visible ? previous.rect.top - after.top : 0;
    if (!outgoing && previous.opacity === 1 && Math.abs(deltaX) < .5 && Math.abs(deltaY) < .5) return;
    const animation = element.animate([
      { transform: `translate(${deltaX}px, ${deltaY}px)`,
        opacity: previous.opacity, visibility: "visible" },
      { transform: outgoing ? `translate(${deltaX + direction * 22}px, ${deltaY}px)` : "none",
        opacity: outgoing ? 0 : 1, visibility: "visible" }
    ], { id: "detail-panel-toggle", duration: outgoing ? 165 : 235, easing: "cubic-bezier(.32,.72,0,1)" });
    animation.finished.then(() => {
      if (outgoing) element.style.removeProperty("width");
    }).catch(() => {});
  });
}

document.querySelector("#toggle-detail-track").addEventListener("click", () => {
  detailTrackVisible = !detailTrackVisible;
  const button = document.querySelector("#toggle-detail-track");
  animateDetailPanelToggle(button, detailTrackVisible, "detail-track-hidden");
});
const detailQueuePanel = document.querySelector("#detail-queue");
const detailQueueToggle = document.querySelector("#toggle-detail-queue");
const closeDetailQueueButton = document.querySelector("#close-detail-queue");

function isDetailQueueVisible() {
  return compactPlaybackDetail.matches ? detailQueueDrawerOpen : wideDetailQueueVisible;
}

function syncDetailQueue(animate = false) {
  const visible = isDetailQueueVisible();
  const compact = compactPlaybackDetail.matches;
  const focused = document.activeElement;
  if ((!visible && detailQueuePanel.contains(focused)) || (!compact && focused === closeDetailQueueButton)) {
    detailQueueToggle.focus({ preventScroll: true });
  }
  closeDetailQueueButton.hidden = !compact;
  if (animate && !compact) {
    animateDetailPanelToggle(detailQueueToggle, visible, "detail-queue-hidden");
  } else {
    updateDetailPanelVisibility(detailQueueToggle, visible, "detail-queue-hidden");
    if (animate) animatePlayerToolButton(detailQueueToggle);
  }
  detailQueuePanel.inert = !visible;
  detailQueueToggle.setAttribute("aria-expanded", String(visible));
}

function closeDetailQueueDrawer() {
  detailQueueDrawerOpen = false;
  syncDetailQueue();
}

detailQueueToggle.addEventListener("click", (event) => {
  if (compactPlaybackDetail.matches) detailQueueDrawerOpen = !detailQueueDrawerOpen;
  else wideDetailQueueVisible = !wideDetailQueueVisible;
  syncDetailQueue(true);
  if (compactPlaybackDetail.matches && detailQueueDrawerOpen && event.detail === 0) {
    closeDetailQueueButton.focus({ preventScroll: true });
  }
});
closeDetailQueueButton.addEventListener("click", closeDetailQueueDrawer);
compactPlaybackDetail.addEventListener("change", () => {
  finishDetailPanelMotion(document.querySelector(".detail-layout").children);
  syncDetailQueue();
});
document.querySelector("#desktop-lyrics-button").addEventListener("click", () => {
  animatePlayerToolButton(document.querySelector("#desktop-lyrics-button"));
  window.medo.toggleLyricsWindow();
  activeLyricIndex = null;
  updateLyricsAtTime();
});
document.querySelector("#volume-button").addEventListener("click", () => {
  const button = document.querySelector("#volume-button");
  animatePlayerToolButton(button);
  audio.muted = !audio.muted;
  updateMuteButton();
  window.medo.setTrayMuted(audio.muted);
  schedulePersist("playback");
});
window.medo.onLyricsWindowVisibility((visible) => {
  const button = document.querySelector("#desktop-lyrics-button");
  button.classList.toggle("active", visible);
  button.setAttribute("aria-pressed", String(visible));
  if (visible) {
    activeLyricIndex = null;
    updateLyricsAtTime();
  }
});
window.medo.onLyricsWindowLockState((locked) => {
  syncDesktopLyricLockSetting(locked);
});

const lyricsStage = document.querySelector(".lyrics-stage");
const lyricsLines = document.querySelector("#lyrics-lines");
const lyricLayoutObserver = new ResizeObserver(() => {
  if (currentView !== "player" || lyricInspectionActive || lyricsLines.classList.contains("unsynced")) return;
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
  lyricFollowAnimation?.cancel();
  lyricFollowAnimation = null;
  lyricsLines.style.transform = `translateY(${offset}px)`;
  return offset;
}

function restoreLyricFollow() {
  clearTimeout(lyricInspectionRestoreTimer);
  selectedLyricElement?.classList.remove("selected");
  selectedLyricElement = null;
  lyricInspectionActive = false;
  lyricInspectionOffset = 0;
  activeLyricIndex = null;
  lyricsStage.classList.remove("inspecting");
  updateLyricsAtTime();
}

function scheduleLyricFollowRestore() {
  clearTimeout(lyricInspectionRestoreTimer);
  if (lyricPointerInside || lyricDragPointerId !== null) return;
  lyricInspectionRestoreTimer = setTimeout(restoreLyricFollow, 5000);
}
lyricsStage.addEventListener("pointerenter", (event) => {
  if (event.pointerType === "touch") return;
  lyricPointerInside = true;
  clearTimeout(lyricInspectionRestoreTimer);
});
lyricsStage.addEventListener("pointerleave", () => {
  lyricPointerInside = false;
  if (lyricInspectionActive) scheduleLyricFollowRestore();
});
document.querySelector("#restore-lyric-follow").addEventListener("click", restoreLyricFollow);
function clampLyricInspectionOffset(offset) {
  const firstLine = renderedLyricElements.find(line => line.hasAttribute("data-start"));
  const lastLine = renderedLyricElements.findLast(line => line.hasAttribute("data-start"));
  if (!firstLine) return offset;
  const maximum = -(firstLine.offsetTop + firstLine.offsetHeight / 2);
  const minimum = -(lastLine.offsetTop + lastLine.offsetHeight / 2);
  return Math.max(minimum, Math.min(maximum, offset));
}
lyricsStage.addEventListener("pointerdown", (event) => {
  if (event.target.closest("button:not(.lyric-line)") || lyricDragPointerId !== null ||
      event.button !== 0 || !lyricsCache.get(tracks[currentIndex]?.id)?.synced) return;
  lyricDragStartOffset = freezeLyricFollow();
  lyricDragPointerId = event.pointerId;
  lyricDragStartY = event.clientY;
  lyricDraggedDistance = 0;
  clearTimeout(lyricInspectionRestoreTimer);
});
lyricsStage.addEventListener("pointermove", (event) => {
  if (event.pointerId !== lyricDragPointerId) return;
  lyricDraggedDistance = Math.max(lyricDraggedDistance, Math.abs(event.clientY - lyricDragStartY));
  if (lyricDraggedDistance <= 5) return;
  event.preventDefault();
  if (!lyricInspectionActive) {
    lyricInspectionActive = true;
    lyricsStage.classList.add("inspecting");
  }
  if (!lyricsStage.hasPointerCapture(event.pointerId)) lyricsStage.setPointerCapture(event.pointerId);
  lyricInspectionOffset = clampLyricInspectionOffset(lyricDragStartOffset + event.clientY - lyricDragStartY);
  lyricsLines.style.transform = `translateY(${lyricInspectionOffset}px)`;
});
lyricsStage.addEventListener("click", (event) => {
  if (event.target.closest("button:not(.lyric-line)")) return;
  if (lyricDraggedDistance > 6) {
    event.preventDefault();
    event.stopPropagation();
    lyricDraggedDistance = 0;
    return;
  }
  const line = event.target.closest(".lyric-line[data-start]");
  if (!line) return;
  if (selectedLyricElement !== line) {
    lyricInspectionOffset = freezeLyricFollow();
    selectedLyricElement?.classList.remove("selected");
    selectedLyricElement = line;
    selectedLyricElement.classList.add("selected");
    lyricInspectionActive = true;
    lyricsStage.classList.add("inspecting");
    scheduleLyricFollowRestore();
    return;
  }
  seekPlaybackTo(Math.max(0, Number(line.dataset.start) - lyricOffsetMs(tracks[currentIndex]) / 1000));
  selectedLyricElement.classList.remove("selected");
  selectedLyricElement = null;
  clearTimeout(lyricInspectionRestoreTimer);
  lyricInspectionActive = false;
  activeLyricIndex = null;
  lyricsStage.classList.remove("inspecting");
  updateLyricsAtTime();
}, true);
["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
  lyricsStage.addEventListener(eventName, (event) => {
    if (event.pointerId !== lyricDragPointerId) return;
    lyricDragPointerId = null;
    if (lyricInspectionActive) scheduleLyricFollowRestore();
  });
});
lyricsStage.addEventListener("wheel", (event) => {
  if (!lyricsCache.get(tracks[currentIndex]?.id)?.synced || event.ctrlKey || !event.deltaY) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? lyricsStage.clientHeight : 1;
  const delta = event.deltaY * unit * .72;
  const liveOffset = freezeLyricFollow();
  // Reverse immediately instead of finishing the previous wheel movement first.
  if (!lyricInspectionActive || Math.sign(lyricInspectionOffset - liveOffset) === Math.sign(delta)) {
    lyricInspectionOffset = liveOffset;
  }
  lyricInspectionActive = true;
  lyricsStage.classList.add("inspecting");
  lyricInspectionOffset = clampLyricInspectionOffset(lyricInspectionOffset - delta);
  const target = `translateY(${lyricInspectionOffset}px)`;
  lyricsLines.style.transform = target;
  lyricFollowAnimation = lyricsLines.animate(
    [{ transform: `translateY(${liveOffset}px)` }, { transform: target }],
    { duration: 200, easing: "cubic-bezier(.16,1,.3,1)" }
  );
  scheduleLyricFollowRestore();
}, { passive: false });
const searchInput = document.querySelector("#search-input");
const searchClear = document.querySelector("#search-clear");
function syncSearchControl(view = currentView) {
  const scope = currentPlaylist ? "此歌单" : currentCollection?.type === "albums" ? "此专辑" :
    currentCollection?.type === "artists" ? "此艺术家的歌曲" :
    ({ playlists: "歌单", favorites: "喜欢的歌曲", recent: "最近播放", now: "播放队列" })[view] || "音乐库";
  const label = "搜索" + scope;
  searchInput.placeholder = label;
  searchInput.setAttribute("aria-label", label);
  searchClear.hidden = !searchInput.value;
}
function focusSearch() {
  if (sidebarCollapsed) document.querySelector(".menu-button").click();
  searchInput.focus();
  searchInput.select();
}
document.querySelector("#search-open").addEventListener("click", focusSearch);
function clearSearch() {
  searchInput.value = "";
  applySearch();
  (sidebarCollapsed ? document.querySelector("#search-open") : searchInput).focus({ preventScroll: true });
}
searchClear.addEventListener("click", clearSearch);
function applySearch() {
  clearTimeout(searchTimer);
  query = searchInput.value.trim().toLowerCase();
  if (query && currentView === "settings") {
    viewBeforeSettings = null;
    currentView = "library";
    currentPlaylist = null;
    currentCollection = null;
    setActiveNav(document.querySelector('.nav-item[data-view="library"]'));
  }
  render();
}
function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applySearch, 100);
}
searchInput.addEventListener("compositionstart", () => clearTimeout(searchTimer));
searchInput.addEventListener("compositionend", scheduleSearch);
searchInput.addEventListener("input", event => {
  searchClear.hidden = !searchInput.value;
  if (!event.isComposing) scheduleSearch();
});
searchInput.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229 || !["Escape", "Enter", "ArrowDown"].includes(event.key)) return;
  if (event.key === "ArrowDown" && (!searchInput.value.trim() || event.altKey || event.ctrlKey || event.shiftKey)) return;
  event.preventDefault();
  if (event.key === "Escape") searchInput.value = "";
  applySearch();
  if (event.key === "Escape") return;
  if (!query) { searchInput.blur(); return; }
  const result = trackList.querySelector(".row-play, .collection-card, .playlist-overview-item");
  if (result) result.focus();
  else document.querySelector("#empty-state .clear-empty-search")?.focus();
});

const scheduleSettingsIndex = createSettingsIndex(document.querySelector("main"),
  () => currentView === "settings", pageMotion.stop);

document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
  button.addEventListener("click", () => {
    if (currentView === button.dataset.view && currentView !== "settings" && !currentPlaylist && !currentCollection &&
        !selectedTrackIds.size && !multiSelectionMode) return;
    selectedTrackIds.clear();
    multiSelectionMode = false;
    if (button.dataset.view === "settings") {
      const leaving = currentView === "settings";
      if (leaving) leaveSettings();
      else enterSettings();
      render(leaving ? "back" : "navigate");
      return;
    }
    viewBeforeSettings = null;
    currentPlaylist = null;
    currentCollection = null;
    currentView = button.dataset.view;
    render("navigate");
    setActiveNav(button);
  });
});
const pivots = document.querySelector(".pivots");
function syncPivotIndicator() {
  const active = pivots.querySelector(".pivot.active");
  if (!active?.offsetWidth) return;
  pivots.style.setProperty("--pivot-x", `${active.offsetLeft}px`);
  pivots.style.setProperty("--pivot-scale", String(active.offsetWidth / 48));
}
new ResizeObserver(syncPivotIndicator).observe(pivots);
new MutationObserver(syncPivotIndicator).observe(pivots, { subtree: true, attributes: true, attributeFilter: ["class"] });
pivots.querySelectorAll(".pivot").forEach((button) => {
  button.addEventListener("click", () => {
    if (currentSort === button.dataset.sort && !selectedTrackIds.size && !multiSelectionMode) return;
    selectedTrackIds.clear();
    currentSort = button.dataset.sort;
    document.querySelectorAll(".pivot").forEach((item) => item.classList.toggle("active", item === button));
    render("navigate");
  });
});
document.querySelector("#library-sort").addEventListener("change", (event) => {
  librarySort = event.target.value;
  localStorage.setItem("medo.librarySort", librarySort);
  revealSurface(event.target.closest(".sort-choice")?.querySelector(".sort-value"), { from: "translateY(4px)" });
  render();
  animateContentChange();
});
document.querySelectorAll(".theme-option").forEach((button) => {
  button.addEventListener("click", () => {
    applyTheme(button.dataset.themeValue);
    localStorage.setItem("medo.theme", theme);
  });
});
const interfaceScaleSelect = document.querySelector("#interface-scale");
function syncInterfaceScale(state) {
  if (!state) return;
  interfaceScaleSelect.value = String(state.requested);
  const fitted = state.effective + .001 < state.requested;
  document.querySelector("#interface-scale-status").textContent = fitted
    ? `当前适配为 ${Math.round(state.effective * 100)}%，扩大窗口可使用所选比例。`
    : "跟随系统显示缩放，可按需调整界面大小。";
}
window.medo.onWindowScale(syncInterfaceScale);
interfaceScaleSelect.addEventListener("change", async () => {
  const requested = interfaceScaleSelect.value;
  const state = await window.medo.setWindowScale(Number(requested));
  localStorage.setItem("medo.interfaceScale", requested);
  syncInterfaceScale(state);
});
document.querySelector("#theme-primary-color").addEventListener("input", (event) => {
  applyThemeColors(event.target.value, themeSecondaryColor);
});
document.querySelector("#theme-primary-color").addEventListener("change", (event) => {
  applyThemeColors(event.target.value, themeSecondaryColor, true);
});
document.querySelector("#theme-secondary-color").addEventListener("input", (event) => {
  applyThemeColors(themePrimaryColor, event.target.value);
});
document.querySelector("#theme-secondary-color").addEventListener("change", (event) => {
  applyThemeColors(themePrimaryColor, event.target.value, true);
});
document.querySelector("#reset-theme-colors").addEventListener("click", () => {
  localStorage.removeItem("medo.themePrimaryColor");
  localStorage.removeItem("medo.themeSecondaryColor");
  applyThemeColors("#2864ff", "#d934ff");
});
document.querySelector("#cover-fit").addEventListener("change", (event) => applyCoverFit(event.target.value));

document.querySelectorAll("[data-display-value]").forEach((button) => {
  button.addEventListener("click", () => {
    applyDisplayMode(button.dataset.displayValue);
    localStorage.setItem("medo.displayMode", displayMode);
    render();
  });
});
document.querySelectorAll(".close-behavior-option").forEach((button) => {
  button.addEventListener("click", () => applyCloseBehavior(button.dataset.closeValue));
});
document.querySelectorAll(".tray-option").forEach((button) => {
  button.addEventListener("click", () => applyTrayEnabled(button.dataset.trayValue === "true"));
});
document.querySelectorAll(".global-play-shortcut-option").forEach((button) => {
  button.addEventListener("click", () => applyGlobalShortcutSettings("playPause", button.dataset.enabled === "true"));
});
document.querySelectorAll(".global-desktop-lyrics-shortcut-option").forEach((button) => {
  button.addEventListener("click", () => applyGlobalShortcutSettings("desktopLyrics", button.dataset.enabled === "true"));
});
document.querySelectorAll(".global-lyrics-shortcut-option").forEach((button) => {
  button.addEventListener("click", () => applyGlobalShortcutSettings("lyricsRefresh", button.dataset.enabled === "true"));
});
document.querySelectorAll(".global-previous-shortcut-option").forEach((button) => {
  button.addEventListener("click", () => applyGlobalShortcutSettings("previous", button.dataset.enabled === "true"));
});
document.querySelectorAll(".global-next-shortcut-option").forEach((button) => {
  button.addEventListener("click", () => applyGlobalShortcutSettings("next", button.dataset.enabled === "true"));
});
document.querySelectorAll(".lyric-translation-option").forEach((button) => {
  button.addEventListener("click", () => applyLyricTranslationSetting(button.dataset.translationValue === "on"));
});
document.querySelectorAll(".google-translation-option").forEach((button) => {
  button.addEventListener("click", () => applyLyricTranslationSetting(lyricTranslationEnabled, button.dataset.googleTranslationValue === "on"));
});
document.querySelectorAll(".word-lyrics-option").forEach((button) => {
  button.addEventListener("click", () => applyWordLyricsSetting(button.dataset.wordLyricsValue === "on", true));
});
document.querySelector("#lyric-translation-toggle").addEventListener("click", () => {
  animatePlayerToolButton(document.querySelector("#lyric-translation-toggle"));
  const track = tracks[currentIndex];
  if (!track) return;
  if (document.querySelector("#lyric-translation-toggle").classList.contains("active")) {
    hiddenLyricTranslations.add(track.id);
    cancelLyricTranslation();
  } else {
    hiddenLyricTranslations.delete(track.id);
    ensureLyricTranslation(track);
  }
  renderLyrics(track);
});
document.querySelector("#desktop-lyric-size").addEventListener("input", (event) => {
  applyDesktopLyricSize(event.target.value);
});
document.querySelector("#desktop-lyric-primary-color").addEventListener("input", (event) => {
  applyDesktopLyricColors(event.target.value, desktopLyricSecondaryColor);
});
document.querySelector("#desktop-lyric-primary-color").addEventListener("change", (event) => {
  applyDesktopLyricColors(event.target.value, desktopLyricSecondaryColor, true);
});
document.querySelector("#desktop-lyric-secondary-color").addEventListener("input", (event) => {
  applyDesktopLyricColors(desktopLyricPrimaryColor, event.target.value);
});
document.querySelector("#desktop-lyric-secondary-color").addEventListener("change", (event) => {
  applyDesktopLyricColors(desktopLyricPrimaryColor, event.target.value, true);
});
document.querySelector("#reset-desktop-lyric-colors").addEventListener("click", () => {
  localStorage.removeItem("medo.desktopLyricPrimaryColor");
  localStorage.removeItem("medo.desktopLyricSecondaryColor");
  applyDesktopLyricColors("#2864ff", "#d934ff");
});
document.querySelector("#detail-lyric-size").addEventListener("input", (event) => {
  applyDetailLyricSize(event.target.value);
});
document.querySelectorAll("#inactive-lyric-mode button").forEach(button => {
  button.addEventListener("click", () => setInactiveLyricMode(button.value));
});
document.querySelector("#inactive-lyric-color").addEventListener("input", (event) => {
  applyInactiveLyricColor(event.target.value);
});
document.querySelector("#inactive-lyric-color").addEventListener("change", (event) => {
  applyInactiveLyricColor(event.target.value, true);
});
document.querySelector("#reset-inactive-lyric-color").addEventListener("click", () => {
  applyInactiveLyricColor(null, true);
  document.querySelector('#inactive-lyric-mode [aria-checked="true"]').focus({preventScroll: true});
});
document.querySelectorAll(".desktop-lyric-lock-option").forEach((button) => {
  button.addEventListener("click", () => {
    const locked = button.dataset.lockedValue === "true";
    syncDesktopLyricLockSetting(locked);
    window.medo.lockLyricsWindow(locked);
  });
});
document.querySelectorAll("[data-lyrics-capture]").forEach((button) => {
  button.addEventListener("click", async () => {
    const enabled = await window.medo.setLyricsWindowCaptureMode(button.dataset.lyricsCapture === "true");
    syncDesktopLyricCaptureSetting(enabled);
  });
});
document.querySelector("#reset-desktop-lyric-position").addEventListener("click", (event) => {
  window.medo.resetLyricsWindowPosition();
  if (event.detail) animatePlayerToolButton(event.currentTarget);
});

systemLightScheme.addEventListener("change", () => {
  if (theme === "system") applyTheme("system");
});
const applyWindowMaterial = (material) => {
  document.documentElement.dataset.windowMaterial = ["transparent", "blur", "acrylic"].includes(material) ? material : "none";
  // index.html paints an opaque startup color before styles load. It must be
  // cleared as well as the body background to expose the native backdrop.
  document.documentElement.style.backgroundColor = document.documentElement.dataset.windowMaterial === "none" ? "var(--background)" : "transparent";
  updateThemeInkColors();
};
window.medo.onWindowMaterial?.(applyWindowMaterial);
window.medo.getWindowMaterial?.().then(applyWindowMaterial);
const glassBackground = window.MedoGlassBackground.create({ onChange: updateThemeInkColors, updateRange: updateRangeGradient });
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || document.querySelector("dialog[open], .glass-menu:popover-open")) return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (currentView === "player" && compactPlaybackDetail.matches && detailQueueDrawerOpen) {
      closeDetailQueueDrawer();
    } else {
      goBack();
    }
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("input, textarea, select, button, summary, [contenteditable='true'], [role='slider']")) return;
  if (event.key === " " || event.code === "Space") {
    event.preventDefault();
    togglePlayback();
    return;
  }
  const volumeOffset = event.key === "ArrowUp" ? .05 : event.key === "ArrowDown" ? -.05 : 0;
  if (volumeOffset) {
    event.preventDefault();
    desiredVolume = Math.round(Math.max(0, Math.min(1, desiredVolume + volumeOffset)) * 100) / 100;
    volume.value = desiredVolume;
    ensureAudioProcessing();
    applyOutputVolume();
    updateVolumeDisplay();
    showVolumeBubble(true);
    schedulePersist("playback");
    return;
  }
  if (!audio.src || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const seekOffset = event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
  if (!seekOffset) return;
  event.preventDefault();
  seekPlaybackTo(Math.max(0, Math.min(audio.duration, audio.currentTime + seekOffset)));
  updateProgressDisplay();
  updateLyricsAtTime();
  schedulePersist("playback");
});

for (const name of ["playing", "waiting", "seeking", "seeked", "pause", "ratechange", "ended", "emptied", "error"]) {
  audio.addEventListener(name, () => {
    if (name === "waiting" || name === "error") playbackWaiting = true;
    if (name === "playing" || name === "emptied" || name === "seeked") playbackWaiting = false;
    syncPlaybackVisuals();
    if (name !== "pause" && name !== "emptied" && !pendingTrackPlayback) updateLyricsAtTime();
  });
}
audio.addEventListener("play", () => {
  const playing = pendingTrackPlayback?.shouldPlay ?? (!audio.paused && !playbackPausePending);
  updatePlayButtonState(playing);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  activeLyricIndex = null;
  updateLyricsAtTime();
});
audio.addEventListener("playing", () => {
  if (playbackFadeEnabled && !playbackPausePending) setPlaybackFadeTarget(1, .24);
  startListeningTime();
  const track = tracks[currentIndex];
  if (!audio.paused && track && pendingTrackHistoryId === track.id) {
    pendingTrackHistoryId = null;
    recordTrackPlayback(track);
  }
});
audio.addEventListener("seeked", startListeningTime);
audio.addEventListener("ratechange", accumulateListeningTime);
["pause", "waiting", "seeking", "ended", "emptied", "error", "abort"].forEach(eventName => {
  audio.addEventListener(eventName, stopListeningTime);
});
audio.addEventListener("pause", () => {
  if (!audio.paused) return;
  resetPlaybackFade(0);
  if (pendingTrackPlayback?.shouldPlay) return;
  updatePlayButtonState(false);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  activeLyricIndex = null;
  updateLyricsAtTime();
  schedulePersist("playback");
});
audio.addEventListener("timeupdate", () => {
  accumulateListeningTime();
  syncPlaybackVisuals();
  updateLyricsAtTime();

  if (performance.now() - lastPlaybackStateSave > 5000) {
    lastPlaybackStateSave = performance.now();
    persistPlaybackState();
  }
  if (!backgroundMode) updateProgressDisplay();
  if ("mediaSession" in navigator && audio.duration && performance.now() - lastMediaSessionUpdate > 1000) {
    lastMediaSessionUpdate = performance.now();
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate,
        position: Math.min(audio.currentTime, audio.duration)
      });
    } catch {}
  }
});
for (const name of ["loadedmetadata", "durationchange", "seeked"]) audio.addEventListener(name, () => updateProgressDisplay());
for (const name of ["emptied", "error"]) audio.addEventListener(name, () => updateProgressDisplay(0, 0));
audio.addEventListener("ended", () => {
  if (pendingTrackPlayback) return;
  if (playMode === "repeat-one") return playTrack(currentIndex, true);
  if (playMode === "list-once") {
    const queueIndex = playbackQueueIds.indexOf(tracks[currentIndex]?.id);
    if (queueIndex < 0 || queueIndex >= playbackQueueIds.length - 1) {
      audio.pause();
      seekPlaybackTo(audio.duration || 0);
      return;
    }
  }
  nextTrack();
});
audio.addEventListener("error", () => {
  if (!pendingTrackPlayback) recoverPlaybackFailure(tracks[currentIndex]);
});

progress.addEventListener("input", () => {
  if (progress.disabled) return;
  seekPlaybackTo((Number(progress.value) / 100) * audio.duration);
  updateProgressDisplay();
});
for (const name of ["pointerenter", "pointermove"]) progress.addEventListener(name, event => {
  seekPointerX = event.clientX;
  updateSeekPreview();
});
for (const name of ["pointerleave", "pointercancel"]) progress.addEventListener(name, () => {
  seekPointerX = null;
  updateSeekPreview();
});
progress.addEventListener("focus", updateSeekPreview);
progress.addEventListener("blur", () => { seekPreview.hidden = true; });
progress.addEventListener("keydown", event => {
  seekPointerX = null;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    seekPlaybackTo(Math.min(audio.duration, Math.max(0, audio.currentTime + (event.key === "ArrowLeft" ? -5 : 5))));
    updateProgressDisplay();
  }
  updateSeekPreview();
});
volume.addEventListener("input", () => {
  desiredVolume = Number(volume.value);
  ensureAudioProcessing();
  applyOutputVolume();
  updateVolumeDisplay();
  showVolumeBubble(!volumePointerActive);
  schedulePersist("playback");
});
volume.addEventListener("pointerdown", () => {
  volumePointerActive = true;
  showVolumeBubble();
});
["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
  volume.addEventListener(eventName, () => {
    volumePointerActive = false;
    hideVolumeBubble();
  });
});
volume.addEventListener("keydown", (event) => {
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
    showVolumeBubble();
  }
});
volume.addEventListener("keyup", hideVolumeBubble);
volume.addEventListener("blur", hideVolumeBubble);

window.addEventListener("beforeunload", persist);

function updateBackgroundMode() {
  backgroundMode = document.hidden || !nativeWindowVisible;
  document.body.classList.toggle("background-mode", backgroundMode);
  syncPlaybackVisuals();
  if (backgroundMode) {
    pageMotion.stop();
    stopCoverFlight();
    finishDetailCoverBlend();
    clearLyricTrails();
    detailTransition?.forEach(animation => animation.finish());
    coverAtmosphere.finish();
    lyricPresentationSuspended = true;
    lyricFollowAnimation?.finish();
  }
  if (!backgroundMode) {
    lastBackgroundUiUpdate = 0;
    updateProgressDisplay();
    updateListeningTimeDisplay();
    scheduleListeningCalendarRollover();
    if (currentView === "player") {
      updateLyricsAtTime();
      renderPlaybackDetail();
    } else if (tracks[currentIndex]) {
      prepareLyricLayout(tracks[currentIndex]);
    }
  }
}
document.addEventListener("visibilitychange", updateBackgroundMode);
window.addEventListener("resize", () => {
  pageMotion.stop();
  if (coverFlight) animateDetailCover(currentView === "player");
});
window.medo.onWindowVisibility((visible) => {
  nativeWindowVisible = visible;
  updateBackgroundMode();
});

if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", requestPlayback);
  navigator.mediaSession.setActionHandler("pause", pausePlayback);
  navigator.mediaSession.setActionHandler("previoustrack", () => nextTrack(-1));
  navigator.mediaSession.setActionHandler("nexttrack", () => nextTrack(1));
}

repairPlaylistMemberships();
restoreNavigation();
applyPlaybackFadeSetting(playbackFadeEnabled);
updateRangeGradient(progress, 0);
applyTheme(theme);
window.medo.setWindowScale(Number(localStorage.getItem("medo.interfaceScale")) || 1).then(syncInterfaceScale);
applyThemeColors();
applyCoverFit(coverFit);
applyDisplayMode(displayMode);
applyCloseBehavior(closeBehavior);
applyTrayEnabled(trayEnabled);
applyAutoUpdateSetting(autoCheckUpdates);
applyGlobalShortcutSettings();
applyLyricTranslationSetting(lyricTranslationEnabled);
applyWordLyricsSetting(wordLyricsEnabled);
localStorage.removeItem("medo.appleMusicEnabled");
localStorage.removeItem("medo.appleMusicStorefront");
applyDesktopLyricSize(desktopLyricSize);
applyDesktopLyricColors();
applyDetailLyricSize(detailLyricSize);
window.medo.getLyricsWindowState().then((state) => {
  syncDesktopLyricLockSetting(state?.locked);
  syncDesktopLyricCaptureSetting(state?.captureMode === true);
  const button = document.querySelector("#desktop-lyrics-button");
  button.classList.toggle("active", Boolean(state?.visible));
  button.setAttribute("aria-pressed", String(Boolean(state?.visible)));
}).catch(() => {});
removeRedundantMusicFolders();
document.querySelector("#toggle-detail-track").classList.add("active");
syncDetailQueue();
updatePlayModeButton();
syncSidebarState();
document.documentElement.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
render();
scheduleListeningCalendarRollover();
scheduleStartupMaintenance();
restorePlaybackState();
let externalFileTask = Promise.resolve();
window.medo.onOpenFiles((filePaths) => {
  externalFileTask = externalFileTask.then(() => openExternalFiles(filePaths))
    .catch(() => showActionFeedback("无法打开所选文件，请检查文件是否可访问"));
});
window.medo.onLibraryFolderChanged(scheduleAutomaticFolderScan);
syncMusicFolderWatchers();
setInterval(() => scanManagedFoldersIncrementally().catch(() => {}), 120000);

window.medo.onMyFireflyCommand(async (payload) => {
  try {
    const result = await handleMyFireflyCommand(payload);
    window.medo.respondToMyFirefly({ id: payload.id, ok: true, result });
  } catch (error) {
    window.medo.respondToMyFirefly({
      id: payload.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

window.medo.onTrayCommand(({ command, value }) => {
  if (command === "volume-up" || command === "volume-down") {
    desiredVolume = Math.max(0, Math.min(1, desiredVolume + (command === "volume-up" ? 0.05 : -0.05)));
    volume.value = desiredVolume;
    ensureAudioProcessing();
    applyOutputVolume();
    updateVolumeDisplay();
    schedulePersist("playback");
  } else if (command === "toggle-mute") {
    audio.muted = !audio.muted;
    updateMuteButton();
    window.medo.setTrayMuted(audio.muted);
    schedulePersist("playback");
  } else if (command === "set-mode") {
    playMode = value;
    if (playMode === "shuffle") {
      shuffleQueueSignature = "";
      shuffleRemainingIds = [];
      shuffleHistoryIds = [];
      shuffleHistoryIndex = -1;
    }
    persist("settings");
    updatePlayModeButton();
  } else if (command === "desktop-lyric-size") {
    applyDesktopLyricSize(value);
  } else if (command === "previous") nextTrack(-1);
  else if (command === "next") nextTrack(1);
  else if (command === "toggle-play") togglePlayback();
  else if (command === "toggle-desktop-lyrics") {
    window.medo.toggleLyricsWindow();
    activeLyricIndex = null;
    updateLyricsAtTime();
  }
  else if (command === "refresh-lyrics") refreshCurrentLyricsFromNetwork();
  else if (command === "open-settings" || command === "open-desktop-lyric-settings") {
    selectedTrackIds.clear();
    multiSelectionMode = false;
    enterSettings();
    render("navigate");
    if (command === "open-desktop-lyric-settings") {
      requestAnimationFrame(() => {
        if (currentView !== "settings") return;
        const setting = document.querySelector(".desktop-lyric-size-setting");
        setting?.scrollIntoView({ behavior: "smooth", block: "center" });
        document.querySelector("#desktop-lyric-size")?.focus({ preventScroll: true });
      });
    }
  }
});
