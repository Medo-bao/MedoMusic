// Theme, appearance preferences, global shortcuts, desktop lyric settings, tray, and update checks.
const DEFAULT_THEME_PRIMARY = "#2864ff";
const DEFAULT_THEME_SECONDARY = "#d934ff";
let themePrimaryColor = SettingsStore.get("medo.themePrimaryColor") || DEFAULT_THEME_PRIMARY;
let themeSecondaryColor = SettingsStore.get("medo.themeSecondaryColor") || DEFAULT_THEME_SECONDARY;
const defaultInactiveLyricMode = "smart";
let inactiveLyricColor = SettingsStore.get("medo.inactiveLyricColor");
if (!/^#[0-9a-f]{6}$/i.test(inactiveLyricColor || "")) inactiveLyricColor = null;
let inactiveLyricMode = SettingsStore.get("medo.inactiveLyricMode");
if (!["fixed", "smart", "custom"].includes(inactiveLyricMode) || (inactiveLyricMode === "custom" && !inactiveLyricColor)) {
  // Earlier versions saved a custom colour without an explicit mode.
  inactiveLyricMode = inactiveLyricColor ? "custom" : defaultInactiveLyricMode;
}
let coverFit = SettingsStore.get("medo.coverFit") || "cover";
let closeBehavior = SettingsStore.get("medo.closeBehavior") || "background";
let trayEnabled = SettingsStore.get("medo.trayEnabled") === "true";
let autoCheckUpdates = SettingsStore.get("medo.autoCheckUpdates") !== "false";
let globalPlayPauseShortcutEnabled = SettingsStore.get("medo.globalPlayPauseShortcutEnabled") !== "false";
let globalDesktopLyricsShortcutEnabled = SettingsStore.get("medo.globalDesktopLyricsShortcutEnabled") !== "false";
let globalLyricsRefreshShortcutEnabled = SettingsStore.get("medo.globalLyricsRefreshShortcutEnabled") !== "false";
let globalPreviousShortcutEnabled = SettingsStore.get("medo.globalPreviousShortcutEnabled") !== "false";
let globalNextShortcutEnabled = SettingsStore.get("medo.globalNextShortcutEnabled") !== "false";
let pendingShortcutFeedback = null;
const lastShortcutStates = new Map();
let globalShortcutBindings = loadJson("medo.globalShortcutBindings", {});
let lyricTranslationEnabled = SettingsStore.get("medo.lyricTranslationEnabled") !== "false";
let googleLyricTranslationEnabled = SettingsStore.get("medo.googleLyricTranslationEnabled") === "true";
let desktopLyricSize = Math.min(64, Math.max(16, Number(SettingsStore.get("medo.desktopLyricSize")) || 34));
let detailLyricSize = Math.min(38, Math.max(18, Number(SettingsStore.get("medo.detailLyricSize")) || 26));
let desktopLyricsLocked = false;
let settingsPanelReady = false;
let scheduleSettingsIndexFn = null;

function scheduleSettingsIndex() {
  ensureSettingsPanelReady();
  scheduleSettingsIndexFn?.();
}

const systemLightScheme = window.matchMedia("(prefers-color-scheme: light)");
function applyTheme(nextTheme) {
  AppState.theme = ["system", "light", "dark"].includes(nextTheme) ? nextTheme : "system";
  const preferenceChanged = document.documentElement.dataset.themePreference !== AppState.theme;
  const resolvedTheme = AppState.theme === "system" ? (systemLightScheme.matches ? "light" : "dark") : AppState.theme;
  const previousTheme = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = resolvedTheme;
  document.documentElement.dataset.themePreference = AppState.theme;
  updateThemeInkColors();
  renderInactiveLyricColor();
  // The window needs the preference only. A system change already reached the page.
  if (preferenceChanged) window.medo.setTitleBarTheme(AppState.theme);
  document.querySelectorAll(".theme-option").forEach((button) => {
    const active = button.dataset.themeValue === AppState.theme;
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
  const colors = [themePrimaryColor, themeSecondaryColor].map(value => channels(/^#[0-9a-f]{6}$/i.test(value) ? value : DEFAULT_THEME_PRIMARY));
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
  themePrimaryColor = validColor.test(primary) ? primary : DEFAULT_THEME_PRIMARY;
  themeSecondaryColor = validColor.test(secondary) ? secondary : DEFAULT_THEME_SECONDARY;
  updateThemeInkColors();
  const root = document.documentElement;
  root.style.setProperty("--accent", themePrimaryColor);
  root.style.setProperty("--accent-secondary", themeSecondaryColor);
  root.style.setProperty("--accent-soft", `color-mix(in srgb, ${themePrimaryColor} 15%, transparent)`);
  root.style.setProperty("--accent-gradient", `linear-gradient(105deg, ${themePrimaryColor} 0%, color-mix(in srgb, ${themePrimaryColor} 46%, ${themeSecondaryColor}) 50%, ${themeSecondaryColor} 100%)`);
  document.querySelector("#theme-primary-color").value = themePrimaryColor;
  document.querySelector("#theme-secondary-color").value = themeSecondaryColor;
  if (save) {
    SettingsStore.set("medo.themePrimaryColor", themePrimaryColor);
    SettingsStore.set("medo.themeSecondaryColor", themeSecondaryColor);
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
  SettingsStore.set("medo.coverFit", coverFit);
}

function applyDisplayMode(nextMode) {
  AppState.displayMode = nextMode === "compact" ? "compact" : "thumbnail";
  const main = document.querySelector("main");
  main.classList.toggle("display-compact", AppState.displayMode === "compact");
  main.classList.toggle("display-thumbnail", AppState.displayMode === "thumbnail");
  document.querySelectorAll("[data-display-value]").forEach((button) => {
    const active = button.dataset.displayValue === AppState.displayMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
}

function applyCloseBehavior(value) {
  closeBehavior = value === "quit" ? "quit" : "background";
  SettingsStore.set("medo.closeBehavior", closeBehavior);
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
  const track = AppState.tracks[AppState.currentIndex];
  if (!track) return Promise.resolve();
  cancelPendingLyrics();
  const request = ensureLyrics(track, true, networkProvider);
  if (AppState.currentView === "player") renderLyrics(track);
  return request;
}

function applyGlobalShortcutSettings(type, enabled) {
  pendingShortcutFeedback = type || null;
  if (type === "playPause") {
    globalPlayPauseShortcutEnabled = Boolean(enabled);
    SettingsStore.set("medo.globalPlayPauseShortcutEnabled", String(globalPlayPauseShortcutEnabled));
  } else if (type === "desktopLyrics") {
    globalDesktopLyricsShortcutEnabled = Boolean(enabled);
    SettingsStore.set("medo.globalDesktopLyricsShortcutEnabled", String(globalDesktopLyricsShortcutEnabled));
  } else if (type === "lyricsRefresh") {
    globalLyricsRefreshShortcutEnabled = Boolean(enabled);
    SettingsStore.set("medo.globalLyricsRefreshShortcutEnabled", String(globalLyricsRefreshShortcutEnabled));
  } else if (type === "previous") {
    globalPreviousShortcutEnabled = Boolean(enabled);
    SettingsStore.set("medo.globalPreviousShortcutEnabled", String(globalPreviousShortcutEnabled));
  } else if (type === "next") {
    globalNextShortcutEnabled = Boolean(enabled);
    SettingsStore.set("medo.globalNextShortcutEnabled", String(globalNextShortcutEnabled));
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
  SettingsStore.set("medo.globalShortcutBindings", JSON.stringify(globalShortcutBindings));
  if (feedback) showActionFeedback(feedback);
  else if (problems.length) {
    showActionFeedback(problems.length === 1 ? messageFor(problems[0]) : `${problems.length} 项快捷键未能使用默认按键，请查看当前可用按键`, () => {
      if (AppState.currentView !== "settings") document.querySelector("#settings-button").click();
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
  const track = AppState.tracks[AppState.currentIndex];
  if (!track) return Promise.resolve();
  const provider = lyricRefreshProviders.get(track.id) || "netease";
  lyricRefreshProviders.set(track.id, provider === "qq" ? "netease" : "qq");
  return reloadCurrentLyrics({ networkProvider: provider });
}

function applyLyricTranslationSetting(enabled, googleFallback = googleLyricTranslationEnabled) {
  const fallbackChanged = googleLyricTranslationEnabled !== googleFallback;
  lyricTranslationEnabled = Boolean(enabled);
  googleLyricTranslationEnabled = googleFallback === true;
  SettingsStore.set("medo.lyricTranslationEnabled", String(lyricTranslationEnabled));
  SettingsStore.set("medo.googleLyricTranslationEnabled", String(googleLyricTranslationEnabled));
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
  const track = AppState.tracks[AppState.currentIndex];
  if (!lyricTranslationEnabled || fallbackChanged) cancelLyricTranslation();
  if (!track) return;
  if (lyricTranslationEnabled) ensureLyricTranslation(track);
  if (AppState.currentView === "player") renderLyrics(track);
  else updateLyricsAtTime();
}

function applyDesktopLyricSize(value) {
  desktopLyricSize = Math.min(64, Math.max(16, Number(value) || 34));
  SettingsStore.set("medo.desktopLyricSize", String(desktopLyricSize));
  const input = document.querySelector("#desktop-lyric-size");
  input.value = desktopLyricSize;
  updateRangeGradient(input, (desktopLyricSize - Number(input.min)) / (Number(input.max) - Number(input.min)));
  document.querySelector("#desktop-lyric-size-value").textContent = `${desktopLyricSize} px`;
  window.medo.setLyricsWindowSize(desktopLyricSize);
}

function applyDesktopLyricColors(primary = AppState.desktopLyricPrimaryColor, secondary = AppState.desktopLyricSecondaryColor, save = false) {
  const validColor = /^#[0-9a-f]{6}$/i;
  AppState.desktopLyricPrimaryColor = validColor.test(primary) ? primary : DEFAULT_THEME_PRIMARY;
  AppState.desktopLyricSecondaryColor = validColor.test(secondary) ? secondary : DEFAULT_THEME_SECONDARY;
  document.querySelector("#desktop-lyric-primary-color").value = AppState.desktopLyricPrimaryColor;
  document.querySelector("#desktop-lyric-secondary-color").value = AppState.desktopLyricSecondaryColor;
  if (save) {
    SettingsStore.set("medo.desktopLyricPrimaryColor", AppState.desktopLyricPrimaryColor);
    SettingsStore.set("medo.desktopLyricSecondaryColor", AppState.desktopLyricSecondaryColor);
  }
  sendLyricsWindowState({
    colorsOnly: true,
    primary: AppState.desktopLyricPrimaryColor,
    secondary: AppState.desktopLyricSecondaryColor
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
      else SettingsStore.remove("medo.inactiveLyricColor");
    } catch { showActionFeedback("无法保存非播放歌词颜色，请检查可用存储空间"); }
  }
}

function applyInactiveLyricColor(value, save = false) {
  inactiveLyricColor = /^#[0-9a-f]{6}$/i.test(value || "") ? value.toLowerCase() : null;
  setInactiveLyricMode(inactiveLyricColor ? "custom" : defaultInactiveLyricMode, save);
}

function applyDetailLyricSize(value) {
  detailLyricSize = Math.min(38, Math.max(18, Number(value) || 26));
  SettingsStore.set("medo.detailLyricSize", String(detailLyricSize));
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
  AppState.wordLyricsEnabled = Boolean(enabled);
  if (!AppState.wordLyricsEnabled || userInitiated) clearLyricRetry();
  SettingsStore.set("medo.wordLyricsEnabled", String(AppState.wordLyricsEnabled));
  if (userInitiated) SettingsStore.set("medo.wordLyricsPreferenceSet", "true");
  document.querySelectorAll(".word-lyrics-option").forEach((button) => {
    const active = (button.dataset.wordLyricsValue === "on") === AppState.wordLyricsEnabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
  const track = AppState.tracks[AppState.currentIndex];
  if (userInitiated && track) ensureLyrics(track);
  if (track && AppState.currentView === "player") renderLyrics(track);
  AppState.activeLyricIndex = null;
  updateLyricsAtTime();
}


function applyTrayEnabled(enabled) {
  trayEnabled = Boolean(enabled);
  SettingsStore.set("medo.trayEnabled", String(trayEnabled));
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
  SettingsStore.set("medo.autoCheckUpdates", String(autoCheckUpdates));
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
  if (AppState.listeningTimeMs <= 0 || document.querySelector("dialog[open]")) return;
  if (!await confirmPlaylistAction("重置听歌统计", "确认清空每日、每月、每年和总累计听歌时长？\n此操作不可撤销，最近播放记录和播放次数会保留。", "确认重置")) return;
  if (resetListeningTime()) showActionFeedback("听歌时长统计已重置");
});
const listeningMonthTrigger = document.querySelector("#listening-calendar-month");
const listeningMonthPicker = document.querySelector("#listening-month-picker");
listeningMonthPicker.addEventListener("beforetoggle", event => {
  if (event.newState === "open") {
    AppState.listeningPickerYear = Number(AppState.listeningCalendarMonth.slice(0, 4));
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
  AppState.listeningPickerYear -= 1;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-next-year").addEventListener("click", () => {
  AppState.listeningPickerYear += 1;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-year").addEventListener("change", event => {
  const year = event.target.valueAsNumber;
  if (Number.isInteger(year) && year >= 1 && year <= new Date().getFullYear()) AppState.listeningPickerYear = year;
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
  AppState.listeningSelectedDate = listeningDateKey(new Date());
  showListeningMonth(AppState.listeningSelectedDate.slice(0, 7));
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
  AppState.listeningSelectedDate = listeningDateKey(new Date());
  showListeningMonth(AppState.listeningSelectedDate.slice(0, 7));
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

function ensureSettingsPanelReady() {
  if (settingsPanelReady) return;
  settingsPanelReady = true;
  scheduleSettingsIndexFn = createSettingsIndex(document.querySelector("main"),
    () => AppState.currentView === "settings", pageMotion.stop);
  document.querySelectorAll(".theme-option").forEach((button) => {
    button.addEventListener("click", () => {
      applyTheme(button.dataset.themeValue);
      SettingsStore.set("medo.theme", AppState.theme);
    });
  });

  interfaceScaleSelect.addEventListener("change", async () => {
    const requested = interfaceScaleSelect.value;
    const state = await window.medo.setWindowScale(Number(requested));
    SettingsStore.set("medo.interfaceScale", requested);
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
    SettingsStore.remove("medo.themePrimaryColor");
    SettingsStore.remove("medo.themeSecondaryColor");
    applyThemeColors(DEFAULT_THEME_PRIMARY, DEFAULT_THEME_SECONDARY);
  });
  document.querySelector("#cover-fit").addEventListener("change", (event) => applyCoverFit(event.target.value));

  document.querySelectorAll("[data-display-value]").forEach((button) => {
    button.addEventListener("click", () => {
      applyDisplayMode(button.dataset.displayValue);
      SettingsStore.set("medo.displayMode", AppState.displayMode);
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
  document.querySelector("#desktop-lyric-size").addEventListener("input", (event) => {
    applyDesktopLyricSize(event.target.value);
  });
  document.querySelector("#desktop-lyric-primary-color").addEventListener("input", (event) => {
    applyDesktopLyricColors(event.target.value, AppState.desktopLyricSecondaryColor);
  });
  document.querySelector("#desktop-lyric-primary-color").addEventListener("change", (event) => {
    applyDesktopLyricColors(event.target.value, AppState.desktopLyricSecondaryColor, true);
  });
  document.querySelector("#desktop-lyric-secondary-color").addEventListener("input", (event) => {
    applyDesktopLyricColors(AppState.desktopLyricPrimaryColor, event.target.value);
  });
  document.querySelector("#desktop-lyric-secondary-color").addEventListener("change", (event) => {
    applyDesktopLyricColors(AppState.desktopLyricPrimaryColor, event.target.value, true);
  });
  document.querySelector("#reset-desktop-lyric-colors").addEventListener("click", () => {
    SettingsStore.remove("medo.desktopLyricPrimaryColor");
    SettingsStore.remove("medo.desktopLyricSecondaryColor");
    applyDesktopLyricColors(DEFAULT_THEME_PRIMARY, DEFAULT_THEME_SECONDARY);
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
}

systemLightScheme.addEventListener("change", () => {
  if (AppState.theme === "system") applyTheme("system");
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

let glassBackground = null;
function initSettingsStartup() {
  if (!glassBackground) {
    glassBackground = window.MedoGlassBackground.create({ onChange: updateThemeInkColors, updateRange: updateRangeGradient });
  }
  applyTheme(AppState.theme);
  window.medo.setWindowScale(Number(SettingsStore.get("medo.interfaceScale")) || 1).then(syncInterfaceScale);
  applyThemeColors();
  applyCoverFit(coverFit);
  applyDisplayMode(AppState.displayMode);
  applyCloseBehavior(closeBehavior);
  applyTrayEnabled(trayEnabled);
  applyAutoUpdateSetting(autoCheckUpdates);
  applyGlobalShortcutSettings();
  applyLyricTranslationSetting(lyricTranslationEnabled);
  applyWordLyricsSetting(AppState.wordLyricsEnabled);
  SettingsStore.remove("medo.appleMusicEnabled");
  SettingsStore.remove("medo.appleMusicStorefront");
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
}
