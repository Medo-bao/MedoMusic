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
let closeBehavior = SettingsStore.get("medo.closeBehavior", "background");
let trayEnabled = SettingsStore.getBool("medo.trayEnabled");
let autoCheckUpdates = SettingsStore.getBool("medo.autoCheckUpdates", true);
const shortcutRows = new Map(window.MedoShortcutKeys.definitions.map(({ type }) => {
  const preference = "medo.global" + type[0].toUpperCase() + type.slice(1) + "ShortcutEnabled";
  const row = /** @type {HTMLElement} */ (document.querySelector(`[data-shortcut="${type}"]`));
  return [type, { row, preference, enabled: SettingsStore.getBool(preference, true) }];
}));
let pendingShortcutFeedback = null;
/** @type {Map<ShortcutAction, ShortcutState>} */
const lastShortcutStates = new Map();
let desktopLyricSize = SettingsStore.getNumber("medo.desktopLyricSize", 34);
let detailLyricSize = SettingsStore.getNumber("medo.detailLyricSize", 26);
let settingsPanelReady = false;
let scheduleSettingsIndexFn = null;

function scheduleSettingsIndex() {
  ensureSettingsPanelReady();
  scheduleSettingsIndexFn?.();
}

const systemLightScheme = window.matchMedia("(prefers-color-scheme: light)");
function moveSettingChoice(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target.closest('button[role="radio"]');
  const group = target?.closest('[role="radiogroup"]');
  if (!group) return;
  const buttons = [...group.querySelectorAll('button[role="radio"]:enabled')];
  const i = buttons.indexOf(target);
  if (i < 0) return;
  const next = { ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowDown: i + 1, Home: 0, End: buttons.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const choice = buttons[(next + buttons.length) % buttons.length];
  if (choice === target) return;
  choice.focus({ preventScroll: true });
  choice.click();
}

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
    setSettingChoice(button, button.dataset.themeValue === AppState.theme);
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
  // Highlights retain the selected colours unless a pale stop would disappear.
  const highlightGradient = reference => {
    const [start, end] = colors.map(rgb => adjustContrast(rgb, 0, reference, 3));
    return themeGradient(start, end);
  };
  return { channels, luminance, contrast, colors, adjustContrast, highlightGradient };
}

function updateThemeInkColors() {
  const root = document.documentElement;
  const light = root.dataset.theme === "light";
  const { channels, luminance, contrast, colors, adjustContrast, highlightGradient } = themeInkPalette();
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
  root.style.setProperty("--light-highlight", highlightGradient(luminance(channels("#edf1f7"))));
  const contrastWith = value => Math.min(...colors.map(rgb => contrast(luminance(rgb), value)));
  const lightInk = contrastWith(1) >= contrastWith(luminance(channels("#1c2330")));
  const onAccent = lightInk ? "#ffffff" : "#1c2330";
  root.style.setProperty("--on-accent", onAccent);
  const foreground = luminance(channels(onAccent));
  const stops = colors.map(rgb => adjustContrast(rgb, lightInk ? 0 : 255, foreground, 4.6));
  root.style.setProperty("--primary-action-gradient", `linear-gradient(105deg in srgb-linear, ${stops.join(", ")})`);
}

function themeGradient(primary, secondary) {
  return `linear-gradient(105deg, ${primary} 0%, color-mix(in srgb, ${primary} 46%, ${secondary}) 50%, ${secondary} 100%)`;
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
  root.style.setProperty("--accent-gradient", themeGradient(themePrimaryColor, themeSecondaryColor));
  document.querySelector("#theme-primary-color").value = themePrimaryColor;
  document.querySelector("#theme-secondary-color").value = themeSecondaryColor;
  if (save) {
    SettingsStore.set("medo.themePrimaryColor", themePrimaryColor);
    SettingsStore.set("medo.themeSecondaryColor", themeSecondaryColor);
  }
}

function applyCoverFit(nextFit) {
  AppState.coverFit = ["cover", "contain", "fill"].includes(nextFit) ? nextFit : "cover";
  document.documentElement.style.setProperty("--cover-fit", AppState.coverFit);
  document.querySelector("#cover-fit").value = AppState.coverFit;
  document.querySelector("#cover-fit-description").textContent = {
    cover: "保持原始比例铺满封面区域，超出部分会被裁切。",
    contain: "完整显示封面，保留原始比例。",
    fill: "将封面拉伸铺满显示区域。"
  }[AppState.coverFit];
  SettingsStore.set("medo.coverFit", AppState.coverFit);
}

function applyDisplayMode(nextMode) {
  AppState.displayMode = nextMode === "compact" ? "compact" : "thumbnail";
  const main = document.querySelector("main");
  main.classList.toggle("display-compact", AppState.displayMode === "compact");
  main.classList.toggle("display-thumbnail", AppState.displayMode === "thumbnail");
  document.querySelectorAll("[data-display-value]").forEach((button) => {
    setSettingChoice(button, button.dataset.displayValue === AppState.displayMode);
  });
}

function applyCloseBehavior(value) {
  closeBehavior = value === "quit" ? "quit" : "background";
  SettingsStore.set("medo.closeBehavior", closeBehavior);
  window.medo.setCloseBehavior(closeBehavior);
  document.querySelectorAll(".close-behavior-option").forEach((button) => {
    setSettingChoice(button, button.dataset.closeValue === closeBehavior);
  });
  document.querySelector("#tray-setting").hidden = closeBehavior !== "quit";
  // The background mode needs a tray even when the user prefers none in quit mode.
  syncTraySetting();
}

function reloadCurrentLyrics({ networkProvider = null } = {}) {
  const track = AppState.tracks[AppState.currentIndex];
  if (!track) return Promise.resolve();
  cancelPendingLyrics();
  const request = ensureLyrics(track, true, networkProvider);
  if (AppState.currentView === "player") renderLyrics(track);
  return request;
}

/** @param {ShortcutAction} [type] @param {boolean} [enabled] */
function applyGlobalShortcutSettings(type, enabled) {
  if (type) {
    const option = shortcutRows.get(type);
    option.enabled = Boolean(enabled);
    SettingsStore.setBool(option.preference, option.enabled);
    pendingShortcutFeedback = type;
  }
  /** @type {Parameters<MedoApi['setGlobalShortcuts']>[0]} */
  const requested = {};
  for (const [action, option] of shortcutRows) {
    requested[action] = option.enabled;
    if (type && action !== type) continue;
    for (const button of option.row.querySelectorAll("[data-enabled]")) {
      setSettingChoice(button, (button.getAttribute("data-enabled") === "true") === option.enabled);
    }
  }
  if (!type) requested.bindings = SettingsStore.getJson("medo.globalShortcutBindings", {});
  window.medo.setGlobalShortcuts(requested);
}

/** @param {ShortcutState[]} states */
function syncGlobalShortcutStatus(states) {
  const problems = [];
  const recovered = [];
  let feedback = null;
  let bindingsChanged = false;
  const messageFor = (state) => !state.enabled ? `已关闭 ${state.preferredAccelerator} 快捷键` :
    !state.registered ? `${state.preferredAccelerator} 无法启用，可能被其他程序占用；可更改组合键，释放占用后也会自动恢复` :
    `${state.accelerator} 快捷键已启用`;
  for (const state of states) {
    const option = shortcutRows.get(state.type);
    if (!option || state.enabled !== option.enabled) continue;
    const { row } = option;
    const previous = lastShortcutStates.get(state.type);
    const changed = !previous || previous.enabled !== state.enabled || previous.accelerator !== state.accelerator ||
      previous.registered !== state.registered || previous.preferredAccelerator !== state.preferredAccelerator;
    bindingsChanged ||= previous?.preferredAccelerator !== state.preferredAccelerator;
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
        // The main process also notifies other consumers. A second delivery is idempotent.
        syncGlobalShortcutStatus(result.states);
        row.querySelector(".shortcut-edit").focus({ preventScroll: true });
        showActionFeedback(profileIssues.get("medo.globalShortcutBindings") === "failed" || profileReadOnly("medo.globalShortcutBindings")
          ? "快捷键已应用，本次更改未能保存" : `${state.label}快捷键已保存：${result.accelerator}`);
      }));
      description.append(label, edit);

      let notice = row.querySelector(".shortcut-conflict");
      if (hasProblem && !notice) {
        notice = document.createElement("div");
        notice.className = "shortcut-conflict";
        notice.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 6v4.5m0 3h.01"/></svg><div><strong></strong><span></span></div><button type="button" class="secondary-button shortcut-retry">立即重试</button>';
        const retry = notice.querySelector("button");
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
          const retry = notice.querySelector("button");
          retry.setAttribute("aria-label", `重试 ${state.preferredAccelerator} 快捷键`);
          retry.setAttribute("aria-describedby", `${description.id} ${notice.id}-description`);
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
  if (feedback) pendingShortcutFeedback = null;
  if (bindingsChanged && lastShortcutStates.size === shortcutRows.size) {
    const bindings = Object.fromEntries([...lastShortcutStates.values()].map(state => [state.type, state.preferredAccelerator]));
    SettingsStore.setJson("medo.globalShortcutBindings", bindings);
  }
  if (feedback) showActionFeedback(feedback);
  else if (problems.length) {
    showActionFeedback(problems.length === 1 ? messageFor(problems[0]) : `${problems.length} 项全局快捷键暂时无法启用`, () => {
      if (AppState.currentView !== "settings") document.querySelector("#settings-button").click();
      requestAnimationFrame(() => {
        const { row } = shortcutRows.get(problems[0].type);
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

function applyLyricTranslationSetting(enabled, googleFallback = AppState.googleLyricTranslationEnabled) {
  const fallbackChanged = AppState.googleLyricTranslationEnabled !== googleFallback;
  AppState.lyricTranslationEnabled = Boolean(enabled);
  AppState.googleLyricTranslationEnabled = googleFallback === true;
  SettingsStore.set("medo.lyricTranslationEnabled", String(AppState.lyricTranslationEnabled));
  SettingsStore.set("medo.googleLyricTranslationEnabled", String(AppState.googleLyricTranslationEnabled));
  document.querySelectorAll(".lyric-translation-option").forEach((button) => {
    setSettingChoice(button, (button.dataset.translationValue === "on") === AppState.lyricTranslationEnabled);
  });
  document.querySelectorAll(".google-translation-option").forEach((button) => {
    button.disabled = !AppState.lyricTranslationEnabled;
    setSettingChoice(button, (button.dataset.googleTranslationValue === "on") === AppState.googleLyricTranslationEnabled);
  });
  const track = AppState.tracks[AppState.currentIndex];
  if (!AppState.lyricTranslationEnabled || fallbackChanged) cancelLyricTranslation();
  if (!track) return;
  if (AppState.lyricTranslationEnabled) ensureLyricTranslation(track);
  if (AppState.currentView === "player") renderLyrics(track);
  else updateLyricsAtTime();
}

function applyDesktopLyricSize(value) {
  desktopLyricSize = Math.min(64, Math.max(16, Math.round((Number(value) || 34) / 2) * 2));
  SettingsStore.set("medo.desktopLyricSize", String(desktopLyricSize));
  const input = document.querySelector("#desktop-lyric-size");
  input.value = String(desktopLyricSize);
  input.setAttribute("aria-valuetext", `${desktopLyricSize} 像素`);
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
    setSettingChoice(button, button.value === inactiveLyricMode);
  }
}

function setInactiveLyricMode(mode, save = true) {
  inactiveLyricMode = mode;
  renderInactiveLyricColor();
  if (save) {
    SettingsStore.set("medo.inactiveLyricMode", mode);
    if (inactiveLyricColor) SettingsStore.set("medo.inactiveLyricColor", inactiveLyricColor);
    else SettingsStore.remove("medo.inactiveLyricColor");
  }
}

function applyInactiveLyricColor(value, save = false) {
  inactiveLyricColor = /^#[0-9a-f]{6}$/i.test(value || "") ? value.toLowerCase() : null;
  setInactiveLyricMode(inactiveLyricColor ? "custom" : defaultInactiveLyricMode, save);
}

function applyDetailLyricSize(value) {
  detailLyricSize = Math.min(38, Math.max(18, Math.round(Number(value) || 26)));
  SettingsStore.set("medo.detailLyricSize", String(detailLyricSize));
  preserveLyricAnchorDuringReflow(AppState.currentView === "player", () => {
    document.documentElement.style.setProperty("--detail-lyric-size", `${detailLyricSize}px`);
  });
  const input = document.querySelector("#detail-lyric-size");
  input.value = String(detailLyricSize);
  input.setAttribute("aria-valuetext", `${detailLyricSize} 像素`);
  updateRangeGradient(input, (detailLyricSize - Number(input.min)) / (Number(input.max) - Number(input.min)));
  document.querySelector("#detail-lyric-size-value").textContent = `${detailLyricSize} px`;
}

function syncDesktopLyricLockSetting(locked) {
  document.querySelectorAll(".desktop-lyric-lock-option").forEach((button) => {
    setSettingChoice(button, button.dataset.lockedValue === String(locked));
  });
}
window.medo.onLyricsWindowLockState(syncDesktopLyricLockSetting);

function syncDesktopLyricCaptureSetting(enabled) {
  document.querySelectorAll("[data-lyrics-capture]").forEach((button) => {
    setSettingChoice(button, (button.dataset.lyricsCapture === "true") === enabled);
  });
}

function applyWordLyricsSetting(enabled, userInitiated = false) {
  AppState.wordLyricsEnabled = Boolean(enabled);
  if (!AppState.wordLyricsEnabled || userInitiated) clearLyricRetry();
  SettingsStore.set("medo.wordLyricsEnabled", String(AppState.wordLyricsEnabled));
  if (userInitiated) SettingsStore.set("medo.wordLyricsPreferenceSet", "true");
  document.querySelectorAll(".word-lyrics-option").forEach((button) => {
    setSettingChoice(button, (button.dataset.wordLyricsValue === "on") === AppState.wordLyricsEnabled);
  });
  const track = AppState.tracks[AppState.currentIndex];
  if (userInitiated && track) ensureLyrics(track);
  if (track && AppState.currentView === "player") renderLyrics(track);
  refreshLyricPosition();
}


function syncTraySetting() {
  document.querySelectorAll(".tray-option").forEach((button) => {
    setSettingChoice(button, (button.dataset.trayValue === "true") === trayEnabled);
  });
  window.medo.setTrayEnabled(closeBehavior === "background" || trayEnabled);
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

document.querySelector("#auto-check-updates").addEventListener("change", function () { applyAutoUpdateSetting(this.checked); });
document.querySelector("#check-for-updates").addEventListener("click", () => checkForAppUpdates());
const githubButton = document.querySelector("#open-github-page");
githubButton.addEventListener("click", async () => {
  if (githubButton.disabled) return;
  githubButton.disabled = true;
  githubButton.setAttribute("aria-busy", "true");
  try {
    if (!await window.medo.openGitHub()) throw new Error("github-unavailable");
  } catch {
    showActionFeedback("无法打开 GitHub，请检查默认浏览器设置");
  } finally {
    githubButton.disabled = false;
    githubButton.removeAttribute("aria-busy");
  }
});
async function checkForAppUpdates(automatic = false) {
  const button = document.querySelector("#check-for-updates");
  const label = button.querySelector("span:last-child");
  const icon = button.querySelector(".glyph");
  if (button.disabled) return;
  button.disabled = true;
  button.classList.remove("latest", "failed");
  button.classList.add("checking");
  button.setAttribute("aria-busy", "true");
  icon.textContent = "\uE895";
  label.textContent = "正在检查";
  let result;
  try {
    result = await window.medo.checkForUpdates({ automatic });
  } catch {
    result = { error: "unavailable" };
  }
  button.classList.remove("checking");
  button.removeAttribute("aria-busy");
  if (!result || result.error || typeof result.updateAvailable !== "boolean") {
    button.classList.toggle("failed", !automatic);
    label.textContent = automatic ? "检查更新" : "检查失败";
  } else if (result?.updateAvailable) {
    label.textContent = `发现 ${result.latestVersion}`;
    if (automatic && autoCheckUpdates) {
      showActionFeedback(`发现新版本 MedoMusic ${result.latestVersion}`, async () => {
        try {
          if (!await window.medo.openUpdateRelease(result.releaseUrl)) throw new Error("release-unavailable");
        } catch {
          showActionFeedback("更新页面未能打开，请稍后在设置中检查更新");
        }
      }, "查看更新");
    }
  } else {
    button.classList.add("latest");
    icon.textContent = "\uE73E";
    label.textContent = "已是最新版本";
  }
  button.disabled = false;
}


const interfaceScaleSelect = document.querySelector("#interface-scale");
let appliedScale = 1;
let scaleRequest = 0;
function syncInterfaceScale(state) {
  if (!state) return;
  appliedScale = state.requested;
  interfaceScaleSelect.value = String(appliedScale);
  const fitted = state.effective + .001 < state.requested;
  document.querySelector("#interface-scale-status").textContent = fitted
    ? `当前适配为 ${Math.round(state.effective * 100)}%，扩大窗口可使用所选比例。`
    : "跟随系统显示缩放，可按需调整界面大小。";
}
window.medo.onWindowScale(syncInterfaceScale);

async function requestInterfaceScale(requested, save = false) {
  const request = ++scaleRequest;
  try {
    const state = await window.medo.setWindowScale(requested);
    if (request !== scaleRequest) return;
    if (!state) throw new Error("scale-unavailable");
    syncInterfaceScale(state);
    if (save) SettingsStore.set("medo.interfaceScale", String(state.requested));
  } catch {
    if (request !== scaleRequest) return;
    interfaceScaleSelect.value = String(appliedScale);
    showActionFeedback("界面缩放未能应用，请重试");
  }
}

let captureRequest = 0;
window.medo.onLyricsWindowSaveFailed(() => showActionFeedback("桌面歌词设置未能保存，请检查可用空间和目录权限"));

function ensureSettingsPanelReady() {
  if (settingsPanelReady) return;
  settingsPanelReady = true;
  document.querySelector("#settings-panel").addEventListener("keydown", moveSettingChoice);
  scheduleSettingsIndexFn = createSettingsIndex(document.querySelector("main"),
    () => AppState.currentView === "settings", pageMotion.stop);
  document.querySelectorAll(".theme-option").forEach((button) => {
    button.addEventListener("click", () => {
      applyTheme(button.dataset.themeValue);
      SettingsStore.set("medo.theme", AppState.theme);
    });
  });

  interfaceScaleSelect.addEventListener("change", () => requestInterfaceScale(Number(interfaceScaleSelect.value), true));
  function bindColorInput(input, apply) {
    input.addEventListener("input", () => apply(input.value, false));
    input.addEventListener("change", () => apply(input.value, true));
  }
  bindColorInput(document.querySelector("#theme-primary-color"), (value, save) => applyThemeColors(value, themeSecondaryColor, save));
  bindColorInput(document.querySelector("#theme-secondary-color"), (value, save) => applyThemeColors(themePrimaryColor, value, save));
  document.querySelector("#reset-theme-colors").addEventListener("click", () => {
    SettingsStore.remove("medo.themePrimaryColor");
    SettingsStore.remove("medo.themeSecondaryColor");
    applyThemeColors(DEFAULT_THEME_PRIMARY, DEFAULT_THEME_SECONDARY);
  });
  document.querySelector("#cover-fit").addEventListener("change", function () { applyCoverFit(this.value); });

  document.querySelectorAll("[data-display-value]").forEach((button) => {
    button.addEventListener("click", () => {
      applyDisplayMode(button.dataset.displayValue);
      SettingsStore.set("medo.displayMode", AppState.displayMode);
      AppEvents.emit("catalog:changed");
    });
  });
  document.querySelectorAll(".close-behavior-option").forEach((button) => {
    button.addEventListener("click", () => applyCloseBehavior(button.dataset.closeValue));
  });
  document.querySelectorAll(".tray-option").forEach((button) => {
    button.addEventListener("click", () => {
      trayEnabled = button.dataset.trayValue === "true";
      SettingsStore.setBool("medo.trayEnabled", trayEnabled);
      syncTraySetting();
    });
  });
  for (const [type, { row }] of shortcutRows) {
    for (const button of row.querySelectorAll("[data-enabled]")) {
      button.addEventListener("click", () => applyGlobalShortcutSettings(type, button.getAttribute("data-enabled") === "true"));
    }
  }
  document.querySelectorAll(".lyric-translation-option").forEach((button) => {
    button.addEventListener("click", () => applyLyricTranslationSetting(button.dataset.translationValue === "on"));
  });
  document.querySelectorAll(".google-translation-option").forEach((button) => {
    button.addEventListener("click", () => applyLyricTranslationSetting(AppState.lyricTranslationEnabled, button.dataset.googleTranslationValue === "on"));
  });
  document.querySelectorAll(".word-lyrics-option").forEach((button) => {
    button.addEventListener("click", () => applyWordLyricsSetting(button.dataset.wordLyricsValue === "on", true));
  });
  document.querySelector("#desktop-lyric-size").addEventListener("input", function () {
    applyDesktopLyricSize(this.value);
  });
  bindColorInput(document.querySelector("#desktop-lyric-primary-color"), (value, save) => applyDesktopLyricColors(value, AppState.desktopLyricSecondaryColor, save));
  bindColorInput(document.querySelector("#desktop-lyric-secondary-color"), (value, save) => applyDesktopLyricColors(AppState.desktopLyricPrimaryColor, value, save));
  document.querySelector("#reset-desktop-lyric-colors").addEventListener("click", () => {
    SettingsStore.remove("medo.desktopLyricPrimaryColor");
    SettingsStore.remove("medo.desktopLyricSecondaryColor");
    applyDesktopLyricColors(DEFAULT_THEME_PRIMARY, DEFAULT_THEME_SECONDARY);
  });
  document.querySelector("#detail-lyric-size").addEventListener("input", function () {
    applyDetailLyricSize(this.value);
  });
  document.querySelectorAll("#inactive-lyric-mode button").forEach(button => {
    button.addEventListener("click", () => setInactiveLyricMode(button.value));
  });
  bindColorInput(document.querySelector("#inactive-lyric-color"), applyInactiveLyricColor);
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
      const request = ++captureRequest;
      try {
        const enabled = await window.medo.setLyricsWindowCaptureMode(button.dataset.lyricsCapture === "true");
        if (request === captureRequest) syncDesktopLyricCaptureSetting(enabled);
      } catch {
        if (request === captureRequest) showActionFeedback("桌面歌词捕获模式未能切换，请重试");
      }
    });
  });
  document.querySelector("#reset-desktop-lyric-position").addEventListener("click", (event) => {
    window.medo.resetLyricsWindowPosition();
    showActionFeedback("桌面歌词已还原到主显示器顶部");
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
window.medo.getWindowMaterial?.().then(applyWindowMaterial).catch(() => {
  if (!document.documentElement.dataset.windowMaterial) applyWindowMaterial("none");
});

let glassBackground = null;
function initSettingsStartup() {
  if (!glassBackground) {
    glassBackground = window.MedoGlassBackground.create({ onChange: updateThemeInkColors, updateRange: updateRangeGradient });
  }
  applyTheme(AppState.theme);
  requestInterfaceScale(SettingsStore.getNumber("medo.interfaceScale", 1));
  applyThemeColors();
  applyCoverFit(AppState.coverFit);
  applyDisplayMode(AppState.displayMode);
  applyCloseBehavior(closeBehavior);
  applyAutoUpdateSetting(autoCheckUpdates);
  applyGlobalShortcutSettings();
  applyLyricTranslationSetting(AppState.lyricTranslationEnabled);
  applyWordLyricsSetting(AppState.wordLyricsEnabled);
  SettingsStore.remove("medo.appleMusicEnabled");
  SettingsStore.remove("medo.appleMusicStorefront");
  applyDesktopLyricSize(desktopLyricSize);
  applyDesktopLyricColors();
  applyDetailLyricSize(detailLyricSize);
  window.medo.getLyricsWindowState().then((state) => {
    syncDesktopLyricLockSetting(state?.locked);
    if (!captureRequest) syncDesktopLyricCaptureSetting(state?.captureMode === true);
    syncDesktopLyricsVisibility(state?.visible);
  }).catch(() => {});
}
