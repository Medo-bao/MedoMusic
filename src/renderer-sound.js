// Sound enhancement engine, Web Audio output graph, EQ curve, and lazy-initialized sound dialog.
let outputVolumeGain = null;
let outputAudioSource = null;
let soundEngine = null;
let soundInitialization = null;
let soundDetachTimer = null;
let soundRouting = null;
let soundFailure = null;
let soundCompare = false;
let soundMatch = false;
let soundReference = null;
const soundReferenceSelect = document.querySelector("#sound-reference");
const builtinSoundIds = [...Object.keys(MedoSound.presets), "custom"];
for (const event of ["loadstart", "seeking"]) AppState.audio.addEventListener(event, () => soundEngine?.reset());
const soundPresetRecords = loadJson("medo.soundPresets", {});
for (const [id, record] of Object.entries(soundPresetRecords)) {
  // Saved overrides also store the factory label. Only migrate it on its own ID.
  const classic = (record.settings.formatVersion || 0) < 6 && record.name === "作者推荐（经典）";
  if (typeof record.name !== "string" ||
      (id === "recommended" && (record.name === "作者推荐" || classic)) ||
      (id === "algorithm" && record.name === "算法推荐")) {
    record.name = MedoSound.presets[id]?.name || "自定义";
  }
  record.settings = MedoSound.fromStorage(record.settings);
}
let soundSettings = loadActiveSoundSettings();
function loadActiveSoundSettings() {
  const stored = loadJson("medo.sound", /** @type {Partial<SoundSettings>} */ ({ preset: "flat" }));
  const state = MedoSound.fromStorage(stored);
  // The active profile is a full snapshot. Refresh only an untouched factory
  // selection, never a saved override or an unsaved edit on the same ID.
  const id = state.preset;
  if (soundPresetRecords[id]) return state;
  const version = stored?.formatVersion ?? 0;
  let original;
  if (id === "recommended" && [2, 8, 10].includes(version)) {
    const v2 = version === 2;
    const v10 = version === 10;
    original = { eq:[2,2,1.5,1,0,0,0,0,.5,v10 ? 1.5 : 1], centers:[31,63,109,267,354,1000,2000,4000,8600,16000],
      clarity:10, ambience:v2 ? 18 : 17, surround:13, dynamics:v2 ? 15 : 18, bass:10, masterGain:v10 ? -3 : 0 };
  } else if (id === "algorithm" && version < 12) {
    // v8 changed Q and dynamics. v9 through v11 shared the 16 kHz lift.
    original = version >= 7
      ? {eq:[.5,1,0,-.5,0,.5,.5,0,-1,version >= 9 ? .5 : 0], centers:[31,55,125,280,500,1000,1700,4000,6600,16000],
        q:version >= 8 ? [Math.SQRT2,1.25,Math.SQRT2,1.6,Math.SQRT2,Math.SQRT2,1.28,Math.SQRT2,1.7,Math.SQRT2] : undefined,
        clarity:2, ambience:0, surround:10, dynamics:version >= 8 ? 6 : 5, bass:3, masterGain:0}
      : {eq:[0,.5,.5,0,0,.5,.5,0,0,0], clarity:4, ambience:5,
        surround:14, dynamics:8, bass:4, masterGain:-1};
  }
  if (!original || soundPresetSnapshot(state) !== soundPresetSnapshot(original)) return state;
  return MedoSound.normalize({...state, ...MedoSound.presets[id]});
}
saveSoundPresetRecords();
const storedSoundCustom = loadJson("medo.soundCustom", null);
if (storedSoundCustom) SettingsStore.set("medo.soundCustom", JSON.stringify(MedoSound.fromStorage(storedSoundCustom)));
// Only factory presets can be hidden and later restored. Deleting user
// presets removes their records without accumulating obsolete UUIDs.
const storedDeletedPresets = loadJson("medo.deletedSoundPresets", []);
const deletedSoundPresets = new Set(storedDeletedPresets.filter(id => id !== "flat" && builtinSoundIds.includes(id)));
if (deletedSoundPresets.size !== storedDeletedPresets.length) {
  SettingsStore.setJson("medo.deletedSoundPresets", [...deletedSoundPresets]);
}
function soundPresetAvailable(id) {
  return id.startsWith("user-") ? Object.hasOwn(soundPresetRecords, id) : !deletedSoundPresets.has(id);
}
if (soundSettings.preset.startsWith("user-") && !soundPresetRecords[soundSettings.preset]) {
  soundSettings.preset = "custom";
}
if (deletedSoundPresets.has(soundSettings.preset)) {
  soundSettings = MedoSound.normalize({...savedSoundPreset("flat"),preset:"flat",enabled:soundSettings.enabled});
}
function soundPresetSnapshot(settings) {
  // A remembered, inactive target does not change the sound or mark a preset as edited.
  const { enabled, preset, normalizationTarget, ...values } = MedoSound.normalize(settings);
  return JSON.stringify(values);
}
function soundPresetName(id) {
  return soundPresetRecords[id]?.name || MedoSound.presets[id]?.name || "自定义";
}
function savedSoundPreset(id) {
  return soundPresetRecords[id]?.settings || (id === "custom" ? MedoSound.fromStorage(loadJson("medo.soundCustom", {})) : MedoSound.presets[id]);
}
function saveSoundPresetRecords() {
  SettingsStore.setJson("medo.soundPresets", soundPresetRecords);
}
let soundPanelReady = false;

// The inexpensive native delay keeps dry and enhanced samples on one clock
// even when the processor is completely unloaded. Wait for real worklet
// output before moving either fader, including on a cold or suspended device.
function connectSoundOutput(context, source, destination) {
  const delay = context.createDelay(.05);
  delay.delayTime.value = MedoSound.latencyFrames(context.sampleRate) / context.sampleRate;
  const dry = context.createGain(), wet = context.createGain();
  wet.gain.value = 0;
  source.connect(delay).connect(dry).connect(destination);
  wet.connect(destination);
  return {dry, wet, ready:false, active:false, until:0};
}
function blendSoundOutput(enabled, immediate = false) {
  if (!soundRouting || (!immediate && soundRouting.active === enabled)) return;
  const context = AppState.outputAudioContext;
  // Schedule both envelopes ahead of the same render quantum. Without an
  // explicit start, a Web Audio ramp may start at the last automation event.
  const now = context.currentTime + (immediate ? 0 : 256 / context.sampleRate);
  const previous = soundRouting.active, moving = now < soundRouting.until;
  soundRouting.active = enabled;
  soundRouting.until = immediate ? now : now + .015;
  for (const [node, value] of [[soundRouting.dry, enabled ? 0 : 1], [soundRouting.wet, enabled ? 1 : 0]]) {
    node.gain.cancelAndHoldAtTime(now);
    if (immediate) node.gain.setValueAtTime(value, now);
    else {
      if (!moving) node.gain.setValueAtTime(previous === enabled ? value : 1 - value, now);
      node.gain.linearRampToValueAtTime(value, soundRouting.until);
    }
  }
}

function detachSoundEngine() {
  clearTimeout(soundDetachTimer);
  soundDetachTimer = null;
  if (!soundEngine || soundSettings.enabled) return;
  const context = AppState.outputAudioContext;
  if (context.state === "running" && context.currentTime < soundRouting.until) {
    soundDetachTimer = setTimeout(detachSoundEngine, 10);
    return;
  }
  blendSoundOutput(false, true);
  soundRouting.ready = false;
  soundEngine.dispose();
  soundEngine = null;
}

function scheduleSoundEngineDetach() {
  clearTimeout(soundDetachTimer);
  if (!soundEngine || soundSettings.enabled) return;
  blendSoundOutput(false);
  if (AppState.outputAudioContext?.state !== "running") {
    detachSoundEngine();
    return;
  }
  soundDetachTimer = setTimeout(detachSoundEngine, 25);
}

function restoreOriginalAudio(error) {
  clearTimeout(soundDetachTimer);
  soundDetachTimer = null;
  soundEngine?.dispose();
  soundEngine = null;
  soundRouting.ready = false;
  blendSoundOutput(false, true);
  soundSettings.enabled = false;
  soundCompare = false;
  soundFailure = '声音增强暂不可用，已恢复原声，可重新开启重试';
  console.error('Sound processing failed', error);
  updateSoundSettings();
}

/** @param {AudioContext} context @param {boolean} cold */
async function attachSoundEngine(context, cold) {
  // Loading the first worklet on a running context restarts the destination.
  // Finish that handoff during initial setup, never suspend live playback.
  if (cold) {
    await context.suspend();
    if (!soundSettings.enabled) return;
  }
  await MedoSound.prepare(context);
  if (!soundSettings.enabled) return;
  const engine = MedoSound.create(context, outputAudioSource, soundRouting.wet,
    restoreOriginalAudio, () => {
      if (soundEngine !== engine) return;
      soundRouting.ready = true;
      if (soundSettings.enabled) blendSoundOutput(true);
    }, cold ? soundSettings : null);
  soundEngine = engine;
  engine.update(soundSettings, soundCompare, false, soundMatch, soundReference?.settings);
  if (engine.prepared) await engine.prepared;
}

function startAudioOutput() {
  const context = AppState.outputAudioContext;
  if (context.state === "suspended") return context.resume().catch(error => {
    console.error("Audio output could not resume", error);
  });
}

function ensureAudioProcessing() {
  const cold = !AppState.outputAudioContext;
  if (cold) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    // Keep the same low-latency graph alive through pauses and source changes.
    const context = AppState.outputAudioContext = new AudioContextClass({ latencyHint: "interactive" });
    if (soundPanelReady) drawEqResponse();
    outputAudioSource = context.createMediaElementSource(AppState.audio);
    outputVolumeGain = context.createGain();
    outputVolumeGain.gain.value = AppState.playbackMuted ? 0 : AppState.desiredVolume;
    // Leave the detector input at unity. Both the worklet and its fallback
    // feed the same downstream volume, followed by the transport envelope.
    AppState.audio.volume = 1;
    AppState.audio.muted = false;
    AppState.outputFadeGain = context.createGain();
    soundRouting = connectSoundOutput(context, outputAudioSource, outputVolumeGain);
    outputVolumeGain.connect(AppState.outputFadeGain).connect(context.destination);
  }
  if (soundSettings.enabled) {
    clearTimeout(soundDetachTimer);
    soundDetachTimer = null;
    if (soundRouting.ready) blendSoundOutput(true);
    if (!soundEngine && !soundInitialization) {
      soundFailure = null;
      soundInitialization = attachSoundEngine(AppState.outputAudioContext, cold)
        .catch(restoreOriginalAudio)
        .finally(() => {
          soundInitialization = null;
          return startAudioOutput();
        });
    }
  } else if (soundEngine) {
    scheduleSoundEngineDetach();
  }
  // Disabling effects while the module is pending immediately releases dry audio.
  if (!soundSettings.enabled || !soundInitialization) startAudioOutput();
}

function applyOutputVolume() {
  const normalizedVolume = Math.min(1, Math.max(0, AppState.desiredVolume));
  if (!outputVolumeGain) {
    AppState.audio.volume = normalizedVolume;
    AppState.audio.muted = AppState.playbackMuted;
    return;
  }
  const gain = outputVolumeGain.gain;
  const now = AppState.outputAudioContext.currentTime;
  const target = AppState.playbackMuted ? 0 : normalizedVolume;
  if (AppState.audio.paused || AppState.outputAudioContext.state !== "running") {
    gain.cancelScheduledValues(0);
    gain.value = target;
  } else {
    gain.cancelAndHoldAtTime(now);
    gain.linearRampToValueAtTime(target, now + .008);
  }
}

function setOutputMuted(value) {
  AppState.playbackMuted = Boolean(value);
  applyOutputVolume();
  AppEvents.emit("playback:muted");
  window.medo.setTrayMuted(AppState.playbackMuted);
}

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

const responsePanel = document.querySelector("#sound-response");
const responseValue = document.querySelector("#sound-response-value");
const responseGraph = responsePanel.querySelector(".response-graph");
const responseMarker = document.querySelector("#response-marker");
const soundBands = document.querySelector("#sound-bands");
let responseKey = "", frequencyAt, positionAt, gainAt, displayRange, responseSummary, probeX = .5;

function showEqProbe(active) {
  if (!frequencyAt) return;
  // Inspect the actual combined response at the edited band without moving the graph cursor.
  const band = !active && (soundBands.querySelector(".sound-band:is(:hover, .is-tuning)") ||
    soundBands.querySelector(".sound-band:has(:focus-visible)"));
  const center = band && Number(band.querySelector(".frequency-knob").getAttribute("aria-valuenow"));
  const x = center ? positionAt(center) : probeX;
  const hz = frequencyAt(x), db = gainAt(hz);
  const label = `${Math.round(hz)} Hz · ${formatGainDb(+db.toFixed(2))}`;
  responsePanel.setAttribute("aria-valuenow", String(Math.round(hz)));
  responsePanel.setAttribute("aria-valuetext", label);
  responseMarker.hidden = !(active || band) || x < 0 || x > 1;
  responseMarker.style.left = `${x * 100}%`;
  responseMarker.style.top = `${50 - db * 44 / displayRange}%`;
  responseValue.textContent = responseMarker.hidden ? responseSummary : label;
}
function drawEqResponse() {
  const { centers, eq, q } = soundSettings;
  const rate = AppState.outputAudioContext?.sampleRate || 48000;
  const key = [AppState.outputAudioContext?.sampleRate ?? "preview", ...centers, ...eq, ...q].join(",");
  if (key === responseKey) return;
  responseKey = key;
  const high = Math.min(20000, rate / 2 - 1);
  const span = Math.log(high / 20);
  positionAt = hz => Math.log(hz / 20) / span;
  frequencyAt = x => 20 * Math.exp(x * span);
  gainAt = MedoDSP.eqResponse(rate, centers, eq, q);
  // Explicitly sample the centers and their geometric midpoints to catch
  // adjacent bands dragged together, even if they lie between grid points.
  const x = Array.from({length:321}, (_, i) => i / 320);
  centers.forEach((hz,i) => {
    if (hz < high) x.push(positionAt(hz));
    if (i && hz < high) x.push(positionAt(Math.sqrt(centers[i-1] * hz)));
  });
  const points = x.sort((a,b) => a-b).map(t => [t, gainAt(frequencyAt(t))]);
  const peak = points.reduce((a,b) => Math.abs(b[1]) > Math.abs(a[1]) ? b : a);
  displayRange = Math.max(3, Math.ceil(Math.abs(peak[1]) / 3) * 3);
  const coords = points.map(([t,db]) => `${(1000*t).toFixed(2)},${(50 - db*44/displayRange).toFixed(2)}`);
  document.querySelector("#sound-eq-line").setAttribute("points", coords.join(" "));
  document.querySelector("#sound-eq-fill").setAttribute("d", "M0 50L" + coords.join("L") + "L1000 50Z");
  responsePanel.querySelector(".response-scale span:first-child").textContent = "+" + displayRange;
  responsePanel.querySelector(".response-scale span:last-child").textContent = "−" + displayRange;
  responsePanel.setAttribute("aria-valuemax", String(high));
  const ticks = responsePanel.querySelectorAll(".response-ticks span");
  let grid = "M0 6H1000 M0 94H1000";
  for (const [i, hz] of [[1,200],[2,2000]]) {
    ticks[i].style.left = positionAt(hz)*100 + "%";
    grid += " M" + positionAt(hz)*1000 + " 0V100";
  }
  responsePanel.querySelector(".response-grid").setAttribute("d", grid);
  ticks[3].textContent = +(high / 1000).toFixed(1) + " kHz";
  responseSummary = Math.abs(peak[1]) < .005 ? "" :
    `${Math.round(frequencyAt(peak[0]))} Hz · ${formatGainDb(+peak[1].toFixed(2))}`;
  responsePanel.title = `立体声 EQ 叠加响应 · ${rate / 1000} kHz${AppState.outputAudioContext ? "" : " 预览"}，不含主增益和其他音效。移动指针或按方向键读数。`;
  showEqProbe(responsePanel.matches(":hover,:focus-visible"));
}
for (const event of ["pointerover", "pointerleave", "focusin", "focusout"]) {
  soundBands.addEventListener(event, () => showEqProbe(responsePanel.matches(":hover,:focus-visible")));
}
responsePanel.addEventListener("pointermove", event => {
  const rect = responseGraph.getBoundingClientRect();
  probeX = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  showEqProbe(true);
});
responsePanel.addEventListener("pointerleave", () => showEqProbe(responsePanel.matches(":focus-visible")));
responsePanel.addEventListener("focus", () => showEqProbe(true));
responsePanel.addEventListener("blur", () => showEqProbe(false));
responsePanel.addEventListener("keydown", event => {
  const step = event.shiftKey ? .05 : .005;
  const target = {ArrowLeft:probeX-step,ArrowRight:probeX+step,ArrowUp:probeX+step,ArrowDown:probeX-step,Home:0,End:1}[event.key];
  if (target === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  probeX = Math.max(0, Math.min(1, target));
  showEqProbe(true);
});

let soundUpdateFrame = null;
function updateSoundControl(control) {
  // An edit always applies to A. Leave B (or the original) so the
  // sound follows the displayed control, including double-click resets.
  soundCompare = false;
  if (document.hidden || !control.matches(":active, .is-dragging")) { updateSoundSettings(); return; }
  if (soundUpdateFrame === null) soundUpdateFrame = requestAnimationFrame(updateSoundSettings);
}
function flushSoundControl() {
  if (soundUpdateFrame !== null) updateSoundSettings();
}
function soundFeedback(message) {
  const status = document.querySelector("#sound-status");
  const unsaved = ["medo.sound", "medo.soundPresets", "medo.deletedSoundPresets", "medo.soundCustom"]
    .some(key => profileReadOnly(key) || profileIssues.get(key) === "failed");
  status.textContent = unsaved && !soundFailure ? "音效修改暂未保存，请检查本地资料" : message;
  status.classList.add("is-feedback");
}
for (const event of ["change", "pointerup", "pointercancel", "close"]) {
  document.querySelector("#sound-dialog").addEventListener(event, flushSoundControl, true);
}
document.addEventListener("visibilitychange", flushSoundControl);
window.addEventListener("blur", flushSoundControl);
window.addEventListener("beforeunload", flushSoundControl);

function syncSoundEntry() {
  const soundEnabledCheckbox = document.querySelector("#sound-enabled");
  if (soundEnabledCheckbox) soundEnabledCheckbox.checked = soundSettings.enabled;
  const quickToggle = document.querySelector("#sound-quick-enabled");
  if (quickToggle) quickToggle.checked = soundSettings.enabled;
  const entryStatus = document.querySelector("#sound-entry-status");
  if (entryStatus) entryStatus.textContent = soundSettings.enabled ? "已启用" : "已关闭";
  const summary = document.querySelector("#sound-entry-preset");
  const subtitle = soundFailure || "预设 · " + soundPresetName(soundSettings.preset);
  if (summary.textContent !== subtitle) summary.textContent = summary.title = subtitle;
  const entry = document.querySelector("#sound-settings-entry");
  if (entry) entry.dataset.enabled = String(soundSettings.enabled);
  const presetSelect = document.querySelector("#sound-preset");
  if (presetSelect) {
    const available = new Set();
    for (const option of [...presetSelect.options]) {
      if (!soundPresetAvailable(option.value)) option.remove();
      else available.add(option.value);
    }
    for (const [id, record] of Object.entries(soundPresetRecords)) {
      if (id.startsWith("user-") && !available.has(id)) presetSelect.add(new Option(record.name, id));
    }
    presetSelect.value = soundSettings.preset;
  }
  return presetSelect;
}

function syncSoundPresets(presetSelect, modified) {
  document.querySelector(".sound-edits").hidden = !modified;
  document.querySelector("#sound-discard").disabled = !modified;
  document.querySelector("#sound-save").disabled = !modified;
  document.querySelector("#sound-save-as").disabled = !modified;
  for (const option of presetSelect.options) {
    const name = soundPresetName(option.value);
    const title = name + (option.value === soundSettings.preset && modified ? " *" : "");
    if (option.textContent !== title) option.textContent = title;
    const index = option.index + 1;
    const target = soundReferenceSelect.options[index];
    if (!target) soundReferenceSelect.add(new Option(name, option.value));
    else if (target.value !== option.value || target.textContent !== name) {
      target.value = option.value;
      target.textContent = name;
    }
  }
  if (soundReferenceSelect.length > presetSelect.length + 1) soundReferenceSelect.length = presetSelect.length + 1;
  soundReferenceSelect.disabled = !soundSettings.enabled;
  soundReferenceSelect.value = soundReference?.id || "";
  soundReferenceSelect.title = soundReference ? "B · " + soundPresetName(soundReference.id) : "选择原声或已保存的预设作为对照";
  document.querySelector("#sound-delete").disabled = soundSettings.preset === "flat";
  const compare = document.querySelector("#sound-compare");
  const match = document.querySelector("#sound-match");
  match.checked = soundMatch;
  match.disabled = !soundSettings.enabled;
  compare.disabled = !soundSettings.enabled;
  compare.setAttribute("aria-pressed", String(soundCompare));
  compare.querySelector("span").textContent = soundCompare ? "返回" : "对比";
  compare.title = soundCompare ? "返回当前调音" : "对比" + (soundReference ? soundPresetName(soundReference.id) : "原声");
  compare.setAttribute("aria-label", compare.title);
  const factory = !soundPresetRecords[soundSettings.preset] && !modified;
  const descriptions = {
    flat: "保持原始电平",
    recommended: "增强低频、空间感和轻声细节",
    algorithm: "轻提低频和人声，减弱齿音"
  };
  const description = (factory && descriptions[soundSettings.preset]) || "";
  document.querySelector("#sound-description").textContent = description;
  presetSelect.title = [presetSelect.selectedOptions[0]?.textContent, description].filter(Boolean).join(" · ");
}

function syncSoundOutputControls() {
  for (const key of MedoSound.EFFECT_KEYS) {
    const percent = soundSettings[key];
    const slider = document.querySelector(`#sound-${key}`);
    slider.value = String(percent);
    slider.style.setProperty("--fill", `${percent}%`);
    document.querySelector(`#sound-${key}-value`).textContent = `${Math.round(percent)}%`;
  }
  const gainRange = MedoSound.MASTER_GAIN_RANGE, balanceRange = MedoSound.BALANCE_RANGE;
  const gainFill = (soundSettings.masterGain - gainRange.min) / (gainRange.max - gainRange.min) * 100;
  const balanceFill = (soundSettings.balance - balanceRange.min) / (balanceRange.max - balanceRange.min) * 100;
  document.querySelector("#sound-master-gain").value = String(soundSettings.masterGain);
  document.querySelector("#sound-master-gain").style.setProperty("--fill", `${gainFill}%`);
  document.querySelector("#sound-master-gain-value").textContent = formatGainDb(soundSettings.masterGain);
  document.querySelector("#sound-balance").value = String(soundSettings.balance);
  document.querySelector("#sound-balance").style.setProperty("--fill", `${balanceFill}%`);
  document.querySelector("#sound-balance-value").textContent = formatBalance(soundSettings.balance);
  const normalization = document.querySelector("#sound-normalization");
  const limits = MedoSound.NORMALIZATION_RANGE;
  const target = soundSettings.normalization || soundSettings.normalizationTarget || limits.default;
  const active = soundSettings.normalization < 0;
  document.querySelector("#sound-normalization-enabled").checked = active;
  normalization.disabled = !active;
  normalization.value = String(target);
  normalization.setAttribute("aria-valuetext", `${target} dBFS`);
  normalization.style.setProperty("--fill", `${(target - limits.min) / (limits.max - limits.min) * 100}%`);
  document.querySelector("#sound-normalization-value").textContent = `${target} dBFS`;
  const leveling = document.querySelector("#sound-volume-leveling");
  leveling.value = String(soundSettings.volumeLeveling);
  leveling.style.setProperty("--fill", `${soundSettings.volumeLeveling / 4 * 100}%`);
  document.querySelector("#sound-volume-leveling-value").textContent = soundSettings.volumeLeveling ? `${soundSettings.volumeLeveling.toFixed(1)} / 4` : "关闭";
  document.querySelector("#sound-output-toggle").classList.toggle("has-adjustments",
    Boolean(soundSettings.masterGain || soundSettings.balance || active || soundSettings.volumeLeveling));
}

function soundFrequencyProgress(i, hz) {
  const [min, max] = MedoSound.frequencyRanges[i];
  const center = MedoSound.frequencies[i];
  return hz <= center
    ? .5 * (hz - min) / (center - min)
    : .5 + .5 * (hz - center) / (max - center);
}

function syncSoundBands() {
  document.querySelectorAll(".sound-band").forEach((label, i) => {
    const slider = label.querySelector("input");
    const db = soundSettings.eq[i];
    slider.value = String(db);
    slider.style.setProperty("--gain-position", String(db / 12));
    label.querySelector("output").textContent = formatGainDb(db);
    const hz = soundSettings.centers[i];
    label.querySelector(".sound-frequency").textContent = hz >= 1000 && hz % 100 === 0 ? `${hz / 1000} kHz` : `${hz} Hz`;
    const qInput = label.querySelector(".sound-q-value");
    const qRange = label.querySelector(".sound-q-range");
    const quality = soundSettings.q[i].toFixed(2);
    if (document.activeElement !== qInput) qInput.value = quality;
    qRange.value = quality;
    qInput.setAttribute("aria-label", hz + " Hz Q 值");
    qRange.setAttribute("aria-label", hz + " Hz 调节 Q 值");
    slider.setAttribute("aria-label", `${hz} Hz 增益`);
    slider.setAttribute("aria-valuetext", formatGainDb(db));
    const knob = label.querySelector(".frequency-knob");
    const progress = soundFrequencyProgress(i, hz);
    knob.setAttribute("aria-valuenow", String(hz));
    knob.setAttribute("aria-valuetext", `${hz} Hz`);
    knob.querySelector(".knob-value").setAttribute("stroke-dasharray", `${progress * (300 / 360 * 100)} 100`);
    const angle = (120 + progress * 300) * Math.PI / 180;
    knob.querySelector(".knob-dot").setAttribute("cx", String(22 + 17 * Math.cos(angle)));
    knob.querySelector(".knob-dot").setAttribute("cy", String(22 + 17 * Math.sin(angle)));
  });
  drawEqResponse();
}

function syncSoundStatus(snapshot) {
  const sameReference = soundReference && soundPresetSnapshot(soundReference.settings) === snapshot;
  const status = soundReference ? (soundCompare ? "等响试听 B" : "等响试听 A") : soundMatch ? (soundCompare ? "等响试听原声" : "等响试听增强") :
    soundCompare ? "正在试听原声" : "声音增强已启用";
  const statusEl = document.querySelector("#sound-status");
  statusEl.classList.toggle("is-feedback", Boolean(soundFailure || sameReference));
  const message = soundFailure || (sameReference ? "两组参数相同" : soundSettings.enabled ? status : "声音增强已关闭");
  if (statusEl.textContent !== message) statusEl.textContent = message;
}

function updateSoundSettings() {
  if (soundUpdateFrame !== null) cancelAnimationFrame(soundUpdateFrame);
  soundUpdateFrame = null;
  soundSettings = MedoSound.normalize(soundSettings);
  if (!soundSettings.enabled) soundMatch = soundCompare = false;
  if (!soundMatch || (soundReference && !soundPresetAvailable(soundReference.id))) soundReference = null;
  if (soundSettings.enabled) {
    clearTimeout(soundDetachTimer);
    soundDetachTimer = null;
  }
  soundEngine?.update(soundSettings, soundCompare, false, soundMatch, soundReference?.settings);
  if (!soundSettings.enabled && soundEngine) scheduleSoundEngineDetach();
  SettingsStore.setJson("medo.sound", soundSettings);
  const presetSelect = syncSoundEntry();
  if (!soundPanelReady && soundDialog.open) ensureSoundPanelReady();
  if (!soundPanelReady) {
    if (soundFailure) soundFeedback(soundFailure);
    return;
  }
  const snapshot = soundPresetSnapshot(soundSettings);
  syncSoundPresets(presetSelect, snapshot !== soundPresetSnapshot(savedSoundPreset(soundSettings.preset)));
  syncSoundOutputControls();
  syncSoundBands();
  syncSoundStatus(snapshot);
}

/** @param {HTMLInputElement} input @param {(value: number) => void} apply */
function bindSoundSlider(input, apply, reset = 0) {
  function change(value) {
    if (input.disabled) return;
    apply(value);
    updateSoundControl(input);
  }
  input.addEventListener("input", () => change(input.valueAsNumber));
  input.addEventListener("dblclick", () => change(reset));
}

function bindSoundDialog() {
  document.querySelector(".sound-match").title = document.querySelector("#sound-audition-hint").textContent;
  const outputPanel = document.querySelector("#sound-output-panel");
  const outputToggle = document.querySelector("#sound-output-toggle");
  outputPanel.addEventListener("toggle", () => {
    outputToggle.setAttribute("aria-expanded", String(outputPanel.matches(":popover-open")));
  });
  document.querySelector("#close-sound-settings").addEventListener("click", () => soundDialog.close());
  soundDialog.addEventListener("close", () => {
    if (soundDialog.open) return;
    if (outputPanel.matches(":popover-open")) outputPanel.hidePopover();
    soundCompare = false; soundMatch = false; updateSoundSettings(); document.querySelector("#open-sound-settings").focus();
  });
}

/** @param {HTMLDivElement} label @param {number} i @param {(value: number) => void} setFrequency */
function bindFrequencyEditor(label, i, setFrequency) {
  const [min, max] = MedoSound.frequencyRanges[i];
  const frequencyText = label.querySelector(".sound-frequency");
  frequencyText.tabIndex = 0;
  frequencyText.setAttribute("role", "button");
  frequencyText.setAttribute("aria-label", `编辑第 ${i + 1} 段频率`);
  frequencyText.title = `双击输入频率（${min}–${max} Hz），回车确认，Esc 取消`;
  const frequencyInput = document.createElement("input");
  frequencyInput.type = "number";
  frequencyInput.className = "sound-frequency-input";
  frequencyInput.min = String(min);
  frequencyInput.max = String(max);
  frequencyInput.step = String(1);
  frequencyInput.required = true;
  frequencyInput.hidden = true;
  frequencyInput.setAttribute("aria-label", `第 ${i + 1} 段频率，${min} 至 ${max} Hz`);
  frequencyText.after(frequencyInput);
  const openFrequencyEditor = () => {
    frequencyInput.value = String(soundSettings.centers[i]);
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
}

/** @param {HTMLDivElement} label @param {HTMLButtonElement} knob @param {number} i @param {(value: number) => void} setFrequency */
function bindFrequencyKnob(label, knob, i, setFrequency) {
  const frequency = MedoSound.frequencies[i];
  const [min, max] = MedoSound.frequencyRanges[i];
  let drag = null;
  const pointerAngle = event => {
    const rect = knob.getBoundingClientRect();
    const x = event.clientX - rect.left - rect.width / 2;
    const y = event.clientY - rect.top - rect.height / 2;
    return Math.hypot(x,y) < 5 ? null : Math.atan2(y,x) * 180 / Math.PI;
  };
  knob.addEventListener("contextmenu", event => { event.preventDefault(); setFrequency(frequency); flushSoundControl(); });
  knob.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    event.preventDefault(); knob.focus();
    const progress = soundFrequencyProgress(i, soundSettings.centers[i]);
    drag = {id:event.pointerId, lastAngle:pointerAngle(event), position:progress*300};
    knob.setPointerCapture(event.pointerId);
    knob.classList.add("is-dragging");
    label.classList.add("is-tuning");
    watchPointerEnd(knob, event.pointerId, () => {
      drag = null;
      knob.classList.remove("is-dragging");
      label.classList.remove("is-tuning");
      flushSoundControl();
    });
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
  knob.addEventListener("dblclick", () => setFrequency(frequency));
  knob.addEventListener("keydown", event => {
    const directions = {ArrowUp:1, ArrowRight:1, ArrowDown:-1, ArrowLeft:-1};
    if (directions[event.key]) { event.preventDefault(); setFrequency(soundSettings.centers[i] + directions[event.key] * (event.shiftKey ? 10 : 1)); }
    else if (event.key === "Home" || event.key === "End") { event.preventDefault(); setFrequency(event.key === "Home" ? min : max); }
  });
}

function createBandQuality(i) {
  const quality = document.createElement("div");
  quality.className = "sound-q";
  quality.title = "Q 值越高，影响的频段越窄。双击滑杆恢复默认带宽";
  const qInput = document.createElement("input");
  const qRange = document.createElement("input");
  qInput.type = "number";
  qInput.className = "sound-q-value";
  qRange.type = "range";
  qRange.className = "sound-q-range";
  const limits = MedoSound.Q_RANGE;
  for (const control of [qInput, qRange]) {
    control.min = String(limits.min);
    control.max = String(limits.max);
    control.step = "0.01";
  }
  const setQ = value => {
    if (soundSettings.q[i] === value) return;
    soundSettings.q[i] = value;
    updateSoundControl(qRange);
  };
  qRange.addEventListener("input", () => setQ(qRange.valueAsNumber));
  qRange.addEventListener("dblclick", () => setQ(limits.default));
  qInput.addEventListener("focus", () => qInput.select());
  qInput.addEventListener("change", () => {
    if (Number.isFinite(qInput.valueAsNumber)) setQ(Math.round(qInput.valueAsNumber * 100) / 100);
    qInput.value = soundSettings.q[i].toFixed(2);
  });
  qInput.addEventListener("keydown", event => {
    if (event.key !== "Escape" && event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") qInput.value = soundSettings.q[i].toFixed(2);
    qInput.blur();
  });
  quality.append(qInput, qRange);
  return quality;
}

function createSoundBand(i, frequency) {
  const label = document.createElement("div");
  label.className = "sound-band";
  const text = frequency >= 1000 ? `${frequency / 1000} kHz` : `${frequency} Hz`;
  label.innerHTML = '<output></output><input type="range" min="-12" max="12" step="0.5"><span class="sound-frequency"></span>';
  label.querySelector("span").textContent = text;
  const gain = label.querySelector("input");
  gain.setAttribute("aria-label", `${text} 增益`);
  bindSoundSlider(gain, value => { soundSettings.eq[i] = value; });
  const [min, max] = MedoSound.frequencyRanges[i];
  const knob = document.createElement("button");
  knob.type = "button";
  knob.className = "frequency-knob";
  knob.setAttribute("role", "slider");
  knob.setAttribute("aria-label", `第 ${i + 1} 段中心频率`);
  knob.setAttribute("aria-valuemin", String(min));
  knob.setAttribute("aria-valuemax", String(max));
  knob.dataset.soundHelp = `沿圆环拖动，按住 Shift 精细调节（${min}–${max} Hz），方向键调节，右键或双击恢复 ${frequency} Hz`;
  knob.style.setProperty("--knob-gradient", `url(#sound-knob-gradient-${i})`);
  knob.innerHTML = `<svg viewBox="0 0 44 44" aria-hidden="true"><defs><linearGradient id="sound-knob-gradient-${i}" x1="0" y1="0" x2="1" y2="1"><stop class="sound-gradient-start"/><stop class="sound-gradient-end" offset="1"/></linearGradient></defs><path class="knob-center-mark" d="M22 0v3"/><circle class="knob-face" cx="22" cy="22" r="11"/><circle class="knob-track" cx="22" cy="22" r="17" pathLength="100" stroke-dasharray="83.333 16.667" transform="rotate(120 22 22)"/><circle class="knob-value" cx="22" cy="22" r="17" pathLength="100" transform="rotate(120 22 22)"/><circle class="knob-dot" r="3.5"/></svg>`;
  const setFrequency = value => {
    const hz = Math.max(min, Math.min(max, Math.round(value)));
    if (hz === soundSettings.centers[i]) return;
    soundSettings.centers[i] = hz;
    updateSoundControl(knob);
  };
  bindFrequencyEditor(label, i, setFrequency);
  bindFrequencyKnob(label, knob, i, setFrequency);
  label.append(knob, createBandQuality(i));
  return label;
}

function bindSoundBands() {
  const frequencyMode = document.querySelector("#sound-mode-hz");
  const qualityMode = document.querySelector("#sound-mode-q");
  function selectBandMode(qMode) {
    frequencyMode.setAttribute("aria-pressed", String(!qMode));
    qualityMode.setAttribute("aria-pressed", String(qMode));
    soundBands.classList.toggle("is-q", qMode);
  }
  frequencyMode.addEventListener("click", () => selectBandMode(false));
  qualityMode.addEventListener("click", () => selectBandMode(true));
  for (const [i, frequency] of MedoSound.frequencies.entries()) soundBands.append(createSoundBand(i, frequency));
  document.querySelector("#sound-eq-reset").addEventListener("click", () => {
    soundCompare = false;
    soundSettings.eq = Array(MedoSound.frequencies.length).fill(0);
    soundSettings.centers = [...MedoSound.frequencies];
    soundSettings.q = Array(MedoSound.frequencies.length).fill(MedoSound.Q_RANGE.default);
    updateSoundSettings();
  });
}

function bindSoundOutputControls() {
  for (const key of MedoSound.EFFECT_KEYS) {
    bindSoundSlider(document.querySelector(`#sound-${key}`), value => { soundSettings[key] = value; });
  }
  bindSoundSlider(document.querySelector("#sound-master-gain"), value => { soundSettings.masterGain = value; });
  bindSoundSlider(document.querySelector("#sound-balance"), value => { soundSettings.balance = value; });
  const normalization = document.querySelector("#sound-normalization");
  const limits = MedoSound.NORMALIZATION_RANGE;
  normalization.min = String(limits.min);
  normalization.max = String(limits.max);
  const enableNormalization = document.querySelector("#sound-normalization-enabled");
  enableNormalization.addEventListener("change", () => {
    if (enableNormalization.checked) {
      soundSettings.normalization = soundSettings.normalizationTarget || limits.default;
    } else {
      soundSettings.normalizationTarget = soundSettings.normalization;
      soundSettings.normalization = 0;
    }
    updateSoundControl(enableNormalization);
  });
  bindSoundSlider(normalization, value => { soundSettings.normalization = value; }, limits.default);
  bindSoundSlider(document.querySelector("#sound-volume-leveling"), value => { soundSettings.volumeLeveling = value; });
}

function bindSoundComparison() {
  document.querySelector("#sound-compare").addEventListener("click", () => { soundCompare = !soundCompare; updateSoundSettings(); });
  document.querySelector("#sound-match").addEventListener("change", function () {
    if (soundReference) soundCompare = false;
    soundMatch = this.checked;
    updateSoundSettings();
  });
  soundReferenceSelect.addEventListener("change", () => {
    const id = soundReferenceSelect.value;
    soundReference = id ? {id, settings:MedoSound.normalize({...savedSoundPreset(id), preset:id})} : null;
    if (soundReference) soundMatch = true;
    soundCompare = false;
    updateSoundSettings();
  });
}

function loadSoundPreset(preset) {
  soundSettings = MedoSound.normalize({...savedSoundPreset(preset), enabled:soundSettings.enabled, preset});
  soundCompare = false;
  updateSoundSettings();
}

function copySoundPreset(name, settings) {
  const names = new Set([...document.querySelector("#sound-preset").options]
    .map(option => soundPresetName(option.value).toLocaleLowerCase()));
  for (const record of Object.values(soundPresetRecords)) if (record?.name) names.add(record.name.toLocaleLowerCase());
  const base = name.slice(0, 30) + " 副本";
  let copy = base, number = 2;
  while (names.has(copy.toLocaleLowerCase())) copy = base + " " + number++;
  const id = "user-" + crypto.randomUUID();
  soundPresetRecords[id] = {name:copy, settings:MedoSound.normalize({...settings, preset:id})};
  return id;
}

function bindSoundPresetActions() {
  document.querySelector("#sound-preset").addEventListener("change", function () { loadSoundPreset(this.value); });
  document.querySelector("#sound-discard").addEventListener("click", () => {
    loadSoundPreset(soundSettings.preset);
    document.querySelector("#sound-preset").focus();
  });
  document.querySelector("#sound-save").addEventListener("click", () => {
    const id = soundSettings.preset;
    soundPresetRecords[id] = {name:soundPresetName(id), settings:MedoSound.normalize(soundSettings)};
    if (soundReference?.id === id) {
      soundReference = null;
      soundCompare = false;
    }
    saveSoundPresetRecords();
    updateSoundSettings();
    soundFeedback("预设已保存");
    document.querySelector("#sound-preset").focus();
  });
  document.querySelector("#sound-reset").addEventListener("click", () => {
    soundSettings = MedoSound.normalize({...MedoSound.presets.flat, enabled: soundSettings.enabled, preset:"flat"});
    soundCompare = false; updateSoundSettings();
  });
}

function bindSoundPresetNameDialog() {
  const soundRenameDialog = document.querySelector("#sound-rename-dialog");
  const input = document.querySelector("#sound-preset-name");
  const error = document.querySelector("#sound-name-error");
  const clearError = () => {
    input.removeAttribute("aria-invalid");
    error.textContent = "";
  };
  input.addEventListener("input", clearError);
  let targetId = null;
  function openSoundPresetNameDialog(id) {
    targetId = id;
    const currentName = soundPresetName(id || soundSettings.preset);
    document.querySelector("#sound-rename-form h2").textContent = id ? "重命名预设" : "另存为新预设";
    document.querySelector('#sound-rename-form button[type="submit"]').textContent = id ? "保存名称" : "保存新预设";
    input.value = id ? currentName : `${currentName.slice(0, 34)} 副本`;
    clearError();
    soundRenameDialog.showModal();
    input.select();
  }
  document.querySelector("#sound-rename").addEventListener("click", () => openSoundPresetNameDialog(soundSettings.preset));
  document.querySelector("#sound-save-as").addEventListener("click", () => openSoundPresetNameDialog(null));
  document.querySelector("#sound-rename-cancel").addEventListener("click", () => soundRenameDialog.close());
  document.querySelector("#sound-rename-form").addEventListener("submit", event => {
    event.preventDefault();
    const name = input.value.trim();
    const id = targetId || `user-${crypto.randomUUID()}`;
    const duplicate = [...document.querySelector("#sound-preset").options].some(option =>
      option.value !== id && soundPresetName(option.value).toLocaleLowerCase() === name.toLocaleLowerCase());
    if (!name || duplicate) {
      input.setAttribute("aria-invalid", "true");
      error.textContent = !name ? "请输入预设名称" : "此名称已存在";
      input.focus();
      input.select();
      return;
    }
    soundPresetRecords[id] = { name, settings: MedoSound.normalize(targetId ? savedSoundPreset(id) : { ...soundSettings, preset: id }) };
    if (!targetId) soundSettings.preset = id;
    saveSoundPresetRecords(); updateSoundSettings(); soundRenameDialog.close();
    if (!targetId) document.querySelector("#sound-preset").focus();
    soundFeedback(targetId ? "预设已重命名" : `已另存为“${name}”`);
  });
  return openSoundPresetNameDialog;
}

function bindSoundPresetDeleteDialog() {
  const soundDeleteDialog = document.querySelector("#sound-delete-dialog");
  let soundPresetToDelete = null;
  function confirmDelete(id) {
    if (id === "flat") return;
    soundPresetToDelete = id;
    document.querySelector("#sound-delete-message").textContent =
      `删除“${soundPresetName(id)}”？` + (id === soundSettings.preset ? "删除后将切换到默认预设。" : "");
    soundDeleteDialog.showModal();
  }
  document.querySelector("#sound-delete").addEventListener("click", () => confirmDelete(soundSettings.preset));
  document.querySelector("#sound-delete-cancel").addEventListener("click", () => soundDeleteDialog.close());
  document.querySelector("#sound-delete-confirm").addEventListener("click", () => {
    const id = soundPresetToDelete;
    if (!id || id === "flat") return;
    delete soundPresetRecords[id];
    if (builtinSoundIds.includes(id)) deletedSoundPresets.add(id);
    if (id === "custom") SettingsStore.remove("medo.soundCustom");
    saveSoundPresetRecords();
    if (builtinSoundIds.includes(id)) SettingsStore.setJson("medo.deletedSoundPresets", [...deletedSoundPresets]);
    const active = id === soundSettings.preset;
    if (active) {
      soundSettings = MedoSound.normalize({ ...savedSoundPreset("flat"), preset: "flat", enabled: soundSettings.enabled });
    }
    if (active || soundReference?.id === id) soundCompare = false;
    updateSoundSettings();
    soundDeleteDialog.close();
    soundFeedback(active ? "已切换到默认预设" : "预设已删除");
    document.querySelector("#sound-preset").focus();
  });
  soundDeleteDialog.addEventListener("close", () => { if (!soundDeleteDialog.open) soundPresetToDelete = null; });
  return confirmDelete;
}

function bindSoundPresetRestoreDialog() {
  const restoreDialog = document.querySelector("#sound-restore-dialog");
  const restoreTarget = document.querySelector("#sound-restore-target");
  document.querySelector("#sound-restore").addEventListener("click", () => {
    restoreTarget.replaceChildren();
    for (const id of builtinSoundIds) {
      const name = MedoSound.presets[id]?.name || "自定义";
      const suffix = deletedSoundPresets.has(id) ? " · 已删除" : soundPresetRecords[id] || (id === "custom" && SettingsStore.get("medo.soundCustom")) ? " · 已保存" : "";
      restoreTarget.add(new Option(name + suffix, id));
    }
    restoreTarget.value = builtinSoundIds.find(id => deletedSoundPresets.has(id)) ||
      (builtinSoundIds.includes(soundSettings.preset) ? soundSettings.preset : "recommended");
    restoreDialog.showModal();
  });
  document.querySelector("#sound-restore-cancel").addEventListener("click", () => restoreDialog.close());
  document.querySelector("#sound-restore-form").addEventListener("submit", event => {
    event.preventDefault();
    const id = restoreTarget.value;
    if (!builtinSoundIds.includes(id)) return;
    const factory = MedoSound.presets[id] || MedoSound.normalize({});
    const saved = savedSoundPreset(id);
    const name = soundPresetName(id);
    const active = soundSettings.preset === id;
    // Never overwrite a saved edit or a live draft to recover a factory sound.
    if (active && soundPresetSnapshot(soundSettings) !== soundPresetSnapshot(saved) &&
        soundPresetSnapshot(soundSettings) !== soundPresetSnapshot(factory)) copySoundPreset(name, soundSettings);
    if (saved && soundPresetSnapshot(saved) !== soundPresetSnapshot(factory)) copySoundPreset(name, saved);
    if (id === "custom") SettingsStore.remove("medo.soundCustom");
    delete soundPresetRecords[id];
    deletedSoundPresets.delete(id);
    SettingsStore.setJson("medo.deletedSoundPresets", [...deletedSoundPresets]);
    const select = document.querySelector("#sound-preset");
    // A user may have reused a hidden preset's original name. Keep their
    // preset untouched and give the restored entry an unambiguous label.
    const names = new Set([...select.options].filter(o => o.value !== id).map(o => soundPresetName(o.value)));
    const original = soundPresetName(id);
    if (names.has(original)) {
      let label = original + "（内置）", count = 2;
      while (names.has(label)) label = original + "（内置 " + count++ + "）";
      soundPresetRecords[id] = {name:label, settings:MedoSound.normalize({...factory,preset:id})};
    }
    if (![...select.options].some(option => option.value === id)) {
      const next = [...select.options].find(option => !builtinSoundIds.includes(option.value) ||
        builtinSoundIds.indexOf(option.value) > builtinSoundIds.indexOf(id));
      select.add(new Option(soundPresetName(id), id), next || null);
    }
    saveSoundPresetRecords();
    soundReference = null;
    soundCompare = false;
    if (active) loadSoundPreset(id);
    else updateSoundSettings();
    restoreDialog.close();
    soundFeedback("已恢复“" + soundPresetName(id) + "”");
  });
}

function bindSoundPresetMenu(rename, confirmDelete) {
  let targetId = null;
  const soundPresetMenu = document.querySelector("#sound-preset-menu");
  document.querySelector("#sound-preset").addEventListener("contextmenu", event => {
    event.preventDefault();
    if (!(event.target instanceof Element)) return;
    const id = event.target.closest("option")?.value || soundSettings.preset;
    // Context actions target the item without switching the live DSP or discarding an edit.
    targetId = id;
    soundPresetMenu.querySelector('[data-preset-action="delete"]').disabled = id === "flat";
    soundPresetMenu.showModal();
    const anchor = document.querySelector("#sound-preset").getBoundingClientRect();
    const keyboard = !event.clientX && !event.clientY;
    const x = keyboard ? anchor.left : event.clientX;
    const y = keyboard ? anchor.bottom + 4 : event.clientY;
    const left = Math.max(8, Math.min(x, innerWidth - soundPresetMenu.offsetWidth - 8));
    const top = Math.max(8, Math.min(y, innerHeight - soundPresetMenu.offsetHeight - 8));
    soundPresetMenu.style.left = `${left}px`;
    soundPresetMenu.style.top = `${top}px`;
    soundPresetMenu.style.transformOrigin = `${Math.max(0, x - left)}px ${Math.max(0, y - top)}px`;
    soundPresetMenu.style.setProperty("--menu-y", y - top > soundPresetMenu.offsetHeight / 2 ? "4px" : "-4px");
  });
  soundPresetMenu.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const action = event.target.closest("[data-preset-action]")?.dataset.presetAction;
    if (!action) {
      const rect = soundPresetMenu.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) soundPresetMenu.close();
      return;
    }
    soundPresetMenu.close();
    if (action === "rename") rename(targetId);
    else if (action === "delete") confirmDelete(targetId);
    else if (action === "copy") {
      const active = targetId === soundSettings.preset;
      const id = copySoundPreset(soundPresetName(targetId), active ? soundSettings : savedSoundPreset(targetId));
      saveSoundPresetRecords();
      // Do not discard a live draft to inspect a copy of a different preset.
      if (active || soundPresetSnapshot(soundSettings) === soundPresetSnapshot(savedSoundPreset(soundSettings.preset))) loadSoundPreset(id);
      else updateSoundSettings();
      soundFeedback("已复制为“" + soundPresetName(id) + "”");
    }
  });
  soundPresetMenu.addEventListener("keydown", event => {
    if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...soundPresetMenu.querySelectorAll("button:not(:disabled)")];
    const index = items.findIndex(item => item === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length-1 : (index+(event.key === "ArrowDown" ? 1 : -1)+items.length)%items.length;
    items[next].focus();
  });
}

function ensureSoundPanelReady() {
  if (soundPanelReady) return;
  bindSoundDialog();
  bindSoundBands();
  bindSoundOutputControls();
  bindSoundComparison();
  bindSoundPresetActions();
  const rename = bindSoundPresetNameDialog();
  const confirmDelete = bindSoundPresetDeleteDialog();
  bindSoundPresetRestoreDialog();
  bindSoundPresetMenu(rename, confirmDelete);
  document.querySelectorAll("[data-sound-help]").forEach(element => {
    element.title = element.dataset.soundHelp;
  });
  soundPanelReady = true;
}

const soundDialog = document.querySelector("#sound-dialog");
const nativeSoundShowModal = soundDialog.showModal.bind(soundDialog);
soundDialog.showModal = () => {
  if (!soundPanelReady) {
    ensureSoundPanelReady();
    updateSoundSettings();
  }
  return nativeSoundShowModal();
};
document.querySelectorAll("#sound-enabled, #sound-quick-enabled").forEach(input => input.addEventListener("change", () => {
  soundSettings.enabled = input.checked;
  soundCompare = false;
  if (soundSettings.enabled || AppState.outputAudioContext) ensureAudioProcessing();
  updateSoundSettings();
}));
document.querySelector("#open-sound-settings").addEventListener("click", () => {
  soundDialog.showModal();
});
updateSoundSettings();
