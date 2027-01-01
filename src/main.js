const { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, powerMonitor, Tray, Menu, protocol, screen, session, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const { registerLibraryTransfer } = require("./transfer-ipc");
const { createProfileStore, registerProfileStoreIpc } = require("./profile-store");
const { registerLibraryIpc, pathsFromArguments, SHELL_EXTENSIONS } = require("./library-ipc");
const { registerLyricsIpc } = require("./lyrics-ipc");
const { registerLyricsWindowIpc } = require("./lyrics-window-ipc");
const { startMyFireflyExtension } = require("./myfirefly-extension");
const { attachWindowMaterial } = require("./window-material");
const { createBackgroundImageStore, DEFAULT_BACKGROUND } = require("./background-image-store");
const { startupBounds, attachWindowScaling } = require("./window-scaling");
const { createGlobalShortcutManager } = require("./global-shortcuts");
const { createSleepTimer } = require("./sleep-timer");

const WINDOWS_APP_USER_MODEL_ID = "com.medomusic.desktop";
const WINDOWS_TRAY_GUID = "8c33d388-8b65-4e7c-a54d-1af447cd8bfa";

protocol.registerSchemesAsPrivileged([{
  scheme: "medo-media",
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
}]);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
if (process.platform === "win32") {
  // Check WASAPI buffer padding before counting a startup clock offset as a glitch.
  const feature = "WasapiImproveGlitchDetection";
  const enabled = app.commandLine.getSwitchValue("enable-features");
  const disabled = app.commandLine.getSwitchValue("disable-features");
  const specified = [enabled, disabled].some(list =>
    list.split(",").some(entry => entry.trim().split(/[<:]/, 1)[0] === feature));
  if (!specified) app.commandLine.appendSwitch("enable-features", enabled ? enabled + "," + feature : feature);
}
app.on("browser-window-created", (_event, window) => {
  const contents = window.webContents;
  // loadFile() is controlled by the main process. Keep the exact reload used
  // after restoring a backup, without granting navigation to other local files.
  contents.on("will-frame-navigate", event => {
    if (!event.isMainFrame || event.url !== contents.getURL()) event.preventDefault();
  });
  contents.on("will-redirect", event => event.preventDefault());
  contents.on("will-attach-webview", event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});
if (process.platform === "win32") app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine, workingDirectory) => {
    showMainWindow();
    queueExternalFiles(commandLine, workingDirectory);
  });
}

let mainWindow = null;
let applicationInitialized = false;
let backgroundMaterialMode = DEFAULT_BACKGROUND.material;
let pendingExternalFiles = [];
let externalDispatchTimer = null;
let tray = null;
let trayMenu = null;
let trayMuted = false;
let myFireflyExtension = null;
const myFireflyPending = new Map();
let closeBehavior = "background";
let isQuitting = false;
let libraryController = null;
let lyricsWindowController = null;
let profileStore = null;

const sleepTimer = createSleepTimer({
  onExpire() {
    isQuitting = true;
    app.quit();
  },
  onChange(state) {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send("app:sleep-timer", state);
    }
  }
});

const globalShortcuts = createGlobalShortcutManager(globalShortcut, {
  onCommand(command) {
    if (command === "toggle-desktop-lyrics") {
      lyricsWindowController?.setVisible(!lyricsWindowController.isShown());
    } else {
      sendTrayCommand(command);
    }
  },
  onStateChange(states) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("app:global-shortcuts-status", states);
  }
});

function queueExternalFiles(args, workingDirectory) {
  const files = pathsFromArguments(args, SHELL_EXTENSIONS, workingDirectory);
  if (!files.length) return;
  pendingExternalFiles = [...new Set([...pendingExternalFiles, ...files])];
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) return;
  clearTimeout(externalDispatchTimer);
  externalDispatchTimer = setTimeout(dispatchExternalFiles, 60);
}

function dispatchExternalFiles() {
  clearTimeout(externalDispatchTimer);
  externalDispatchTimer = null;
  if (!pendingExternalFiles.length || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) return;
  mainWindow.webContents.send("app:open-files", pendingExternalFiles);
  pendingExternalFiles = [];
}

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  queueExternalFiles([filePath]);
});

function createWindow() {
  const startupBackground = nativeTheme.shouldUseDarkColors ? "#111416" : "#f4f6f7";
  const transparent = process.platform === "win32";
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const window = /** @type {import("electron").BrowserWindow & { desktopMaterial?: any, interfaceScaling?: any }} */ (new BrowserWindow({
    ...startupBounds(display.workArea),
    // The compositor needs an alpha-capable surface before applying the Windows material.
    transparent,
    backgroundColor: transparent ? "#00000000" : startupBackground,
    show: false,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  }));

  mainWindow = window;
  window.desktopMaterial = attachWindowMaterial(window, nativeTheme, backgroundMaterialMode);
  window.interfaceScaling = attachWindowScaling(window, screen);
  // backgroundThrottling is disabled for desktop lyrics, so Chromium's page
  // visibility alone cannot describe a minimized/hidden native window.
  const sendWindowVisibility = () => {
    if (!window.isDestroyed()) window.webContents.send("window:visibility", window.isVisible() && !window.isMinimized());
  };
  window.on("show", sendWindowVisibility);
  window.on("hide", sendWindowVisibility);
  window.on("minimize", sendWindowVisibility);
  window.on("restore", sendWindowVisibility);
  window.webContents.on("did-finish-load", sendWindowVisibility);
  window.loadFile(path.join(__dirname, "index.html"), { query: { window: "main" } });
  window.once("ready-to-show", () => {
    if (!window.isDestroyed()) window.show();
  });
  // Electron can still report isLoadingMainFrame() during did-finish-load.
  // Drain shell handoffs once that flag actually clears, including on reload.
  window.webContents.on("did-stop-loading", dispatchExternalFiles);
  window.on("close", (event) => {
    if (!isQuitting && closeBehavior === "background") {
      event.preventDefault();
      window.hide();
      return;
    }
    if (closeBehavior === "quit" && !isQuitting) {
      isQuitting = true;
      app.quit();
    }
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  return window;
}

function showMainWindow() {
  // Shell launches can arrive while startup is awaiting the background settings.
  // Open the window only after its IPC handlers have been registered.
  if (!applicationInitialized) return;
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.webContents.isLoadingMainFrame()) {
    mainWindow.show();
    mainWindow.focus();
    lyricsWindowController?.keepOnTop();
  }
}

// Capture the original renderer so commands waiting on startup cannot be
// delivered to another window after a close or restart.
function whenRendererReady(deliver) {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  const { webContents } = mainWindow;
  const send = () => {
    if (!isQuitting && !webContents.isDestroyed()) deliver(webContents);
  };
  if (webContents.isLoadingMainFrame()) webContents.once("did-stop-loading", send);
  else send();
}

function sendTrayCommand(command, value = undefined) {
  if (command === "open-settings" || command === "open-desktop-lyric-settings") showMainWindow();
  whenRendererReady(webContents => webContents.send("tray:command", { command, value }));
}

function sendMyFireflyCommand(payload) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      myFireflyPending.delete(id);
      reject(new Error("renderer-timeout"));
    }, 8000);
    myFireflyPending.set(id, { resolve, reject, timer });
    whenRendererReady(webContents => {
      if (myFireflyPending.has(id)) webContents.send("myfirefly-extension:command", { id, ...payload });
    });
  });
}

async function controlWindowFromMyFirefly(action) {
  if (action === "show" || action === "open") {
    showMainWindow();
  } else if (action === "hide") {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  } else if (action === "minimize") {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  } else {
    throw new Error("unsupported-native-action");
  }
  return { action, visible: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) };
}

function refreshTrayMenu() {
  if (!tray) return;
  const attachMenu = !trayMenu;
  trayMenu ??= Menu.buildFromTemplate([
    {
      id: "desktop-lyrics-visibility",
      label: "显示桌面歌词",
      click: () => lyricsWindowController?.setVisible(!lyricsWindowController.isShown())
    },
    {
      id: "desktop-lyrics-lock",
      label: "锁定桌面歌词",
      click: () => lyricsWindowController?.setLocked(!lyricsWindowController.isLocked())
    },
    {
      label: "桌面歌词字号",
      click: () => sendTrayCommand("open-desktop-lyric-settings")
    },
    { type: "separator" },
    { label: "打开播放器", click: showMainWindow },
    { type: "separator" },
    {
      id: "mute",
      label: "静音",
      click: () => sendTrayCommand("toggle-mute")
    },
    {
      label: "播放模式",
      submenu: [
        { label: "列表播放", click: () => sendTrayCommand("set-mode", "list-once") },
        { label: "队列循环", click: () => sendTrayCommand("set-mode", "sequence") },
        { label: "无序播放", click: () => sendTrayCommand("set-mode", "shuffle") },
        { label: "单曲循环", click: () => sendTrayCommand("set-mode", "repeat-one") }
      ]
    },
    { type: "separator" },
    { label: "上一曲", click: () => sendTrayCommand("previous") },
    { label: "暂停 / 播放", click: () => sendTrayCommand("toggle-play") },
    { label: "下一曲", click: () => sendTrayCommand("next") },
    { type: "separator" },
    { label: "设置", click: () => sendTrayCommand("open-settings") },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  trayMenu.getMenuItemById("desktop-lyrics-visibility").label = lyricsWindowController?.isShown() ? "隐藏桌面歌词" : "显示桌面歌词";
  trayMenu.getMenuItemById("desktop-lyrics-lock").label = lyricsWindowController?.isLocked() ? "解除锁定桌面歌词" : "锁定桌面歌词";
  trayMenu.getMenuItemById("mute").label = trayMuted ? "取消静音" : "静音";
  if (attachMenu || process.platform === "linux") tray.setContextMenu(trayMenu);
}

function createTray() {
  if (tray) return;
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icon.ico")
    : path.join(__dirname, "..", "build", "icon.ico");
  let trayImage = nativeImage.createFromPath(iconPath);
  if (trayImage.isEmpty()) trayImage = nativeImage.createEmpty();
  const trayGuid = process.platform === "win32" ? WINDOWS_TRAY_GUID : undefined;
  tray = new Tray(trayImage.resize({ width: 16, height: 16 }), trayGuid);
  tray.setToolTip("MedoMusic");
  refreshTrayMenu();
  tray.on("double-click", showMainWindow);
}

function destroyTray() {
  if (!tray) return;
  tray.destroy();
  tray = null;
  trayMenu = null;
}


app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  const userData = app.getPath("userData");
  const backgroundImages = createBackgroundImageStore(userData, nativeImage);
  queueExternalFiles(process.argv.slice(1));

  // Register domain IPC modules before creating windows.
  profileStore = createProfileStore(userData);
  libraryController = registerLibraryIpc({
    app, ipcMain, dialog, nativeImage, session, shell, getMainWindow: () => mainWindow
  });
  const lyricsController = registerLyricsIpc({ app, ipcMain });
  lyricsWindowController = registerLyricsWindowIpc({
    app, BrowserWindow, ipcMain, screen,
    getMainWindow: () => mainWindow,
    isQuitting: () => isQuitting,
    onStateChanged: refreshTrayMenu
  });
  libraryController.preloadMetadataCache();

  // Retire credentials saved by the removed account-only lyrics provider.
  const retiredSettings = fs.rm(path.join(userData, "apple-music.json"), { force: true })
    .catch((error) => console.warn("Retired lyrics settings cleanup failed", error.code));
  const [savedLyricsState, backgroundSettings] = await Promise.all([
    lyricsWindowController.readSavedState(), backgroundImages.get(), retiredSettings
  ]);
  backgroundMaterialMode = backgroundSettings.material;
  const transfer = registerLibraryTransfer({
    ipcMain, dialog, getWindow: () => mainWindow, directory: userData,
    lyricSelections: lyricsController.lyricSelections, nativeImage
  });
  registerProfileStoreIpc({ ipcMain, store: profileStore, getWindow: () => mainWindow,
    openFolder: folder => shell.openPath(folder), restoringKey: transfer.restoringKey });

  const updateBackground = async (operation) => {
    const settings = await operation();
    backgroundMaterialMode = settings.material;
    mainWindow?.desktopMaterial?.set(settings.material);
    return settings;
  };
  ipcMain.handle("background-image:get", () => backgroundImages.get());
  ipcMain.handle("background-image:update", (_event, values) => updateBackground(() => backgroundImages.update(values)));
  ipcMain.handle("background-image:apply", (_event, values) => backgroundImages.apply(values));
  ipcMain.handle("background-image:reset", () => updateBackground(() => backgroundImages.reset()));
  ipcMain.handle("background-image:choose", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择玻璃染色图片",
      properties: ["openFile"],
      filters: [{ name: "图片", extensions: ["jpg", "jpeg", "png", "webp", "bmp"] }]
    });
    return result.canceled ? null : backgroundImages.choose(result.filePaths[0]);
  });

  ipcMain.on("myfirefly-extension:response", (_event, payload = {}) => {
    const pending = myFireflyPending.get(payload.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    myFireflyPending.delete(payload.id);
    if (payload.ok) pending.resolve(payload.result);
    else pending.reject(new Error(payload.error || "renderer-command-failed"));
  });

  ipcMain.handle("app:get-info", () => ({
    // Keep the display name independent of the package name used for userData.
    name: "MedoMusic",
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    installDirectory: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath()
  }));

  const releaseTarget = url => {
    if (typeof url !== "string" || !URL.canParse(url)) return null;
    const target = new URL(url);
    if (target.origin !== "https://github.com" || target.username || target.password ||
        !/^\/Medo-bao\/MedoMusic\/releases\/(?:latest|tag\/[\w.+-]+)\/?$/i.test(target.pathname)) return null;
    return target.href;
  };
  ipcMain.handle("app:open-update-release", async (_event, url) => {
    const target = releaseTarget(url);
    if (!target) return false;
    await shell.openExternal(target);
    return true;
  });
  ipcMain.handle("app:open-github", async () => {
    await shell.openExternal("https://github.com/Medo-bao/MedoMusic");
    return true;
  });
  ipcMain.handle("app:sleep-timer:get", () => sleepTimer.getState());
  ipcMain.handle("app:sleep-timer:start", (_event, minutes) => sleepTimer.start(minutes));
  ipcMain.handle("app:sleep-timer:cancel", () => sleepTimer.cancel());
  powerMonitor.on("resume", sleepTimer.check);

  ipcMain.handle("app:check-update", async (_event, options) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch("https://api.github.com/repos/Medo-bao/MedoMusic/releases/latest", {
        signal: controller.signal,
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `MedoMusic/${app.getVersion()}`,
          "X-GitHub-Api-Version": "2022-11-28"
        }
      });
      if (!response.ok) throw new Error(`github-${response.status}`);
      const release = await response.json();
      const currentVersion = app.getVersion();
      const latestVersion = String(release.tag_name || release.name || "").trim().replace(/^v/i, "");
      const releaseUrl = releaseTarget(release.html_url);
      if (!releaseUrl || !/^\d+\.\d+\.\d+(?:\+[\w.-]+)?$/.test(latestVersion) || release.draft || release.prerelease) {
        return { error: "unavailable" };
      }
      const parts = version => version.split(/[+-]/, 1)[0].split(".").map(Number);
      const current = parts(currentVersion);
      const latest = parts(latestVersion);
      const difference = latest.findIndex((part, index) => part !== current[index]);
      const updateAvailable = difference === -1
        ? currentVersion.split("+", 1)[0].includes("-")
        : latest[difference] > current[difference];
      if (updateAvailable && options?.automatic !== true) await shell.openExternal(releaseUrl);
      return { currentVersion, latestVersion, updateAvailable, releaseUrl };
    } catch (error) {
      return { error: error?.name === "AbortError" ? "timeout" : "unavailable" };
    } finally {
      clearTimeout(timeout);
    }
  });

  ipcMain.on("theme:set-titlebar", (_event, theme) => {
    nativeTheme.themeSource = ["system", "light", "dark"].includes(theme) ? theme : "system";
    mainWindow?.desktopMaterial?.update();
  });
  ipcMain.handle("window:get-material", (event) => /** @type {any} */ (BrowserWindow.fromWebContents(event.sender))?.desktopMaterial?.get() || "none");
  ipcMain.handle("window:set-scale", (event, value) => {
    const window = /** @type {any} */ (BrowserWindow.fromWebContents(event.sender));
    return window?.interfaceScaling?.set(value);
  });
  ipcMain.on("window:minimize", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.on("window:toggle-maximize", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    window.isMaximized() ? window.unmaximize() : window.maximize();
  });
  ipcMain.on("window:close", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  ipcMain.on("app:set-close-behavior", (_event, value) => {
    closeBehavior = value === "quit" ? "quit" : "background";
  });
  ipcMain.on("app:set-tray-enabled", (_event, enabled) => {
    if (enabled || closeBehavior === "background") createTray();
    else destroyTray();
  });
  ipcMain.on("tray:set-muted", (_event, muted) => {
    const next = Boolean(muted);
    if (next === trayMuted) return;
    trayMuted = next;
    refreshTrayMenu();
  });
  ipcMain.on("app:set-global-shortcuts", (_event, settings) => {
    globalShortcuts.update(settings);
  });
  ipcMain.handle("app:check-global-shortcut", (_event, type, accelerator) => globalShortcuts.checkBinding(type, accelerator));
  ipcMain.handle("app:set-global-shortcut", (_event, type, accelerator) => globalShortcuts.setBinding(type, accelerator));

  applicationInitialized = true;
  showMainWindow();
  startMyFireflyExtension({
    app,
    dispatch: sendMyFireflyCommand,
    nativeControl: controlWindowFromMyFirefly
  }).then((bridge) => {
    myFireflyExtension = bridge;
    console.log(`[MyFirefly] MedoMusic extension ready at ${bridge.endpoint}`);
  }).catch((error) => {
    console.error("[MyFirefly] Failed to start MedoMusic extension:", error);
  });
  lyricsWindowController.restoreVisibility(savedLyricsState.visible === true);
  app.on("activate", () => {
    showMainWindow();
  });
});

app.on("window-all-closed", () => {
  if (isQuitting || closeBehavior === "quit") app.quit();
});

app.on("before-quit", () => {
  isQuitting = true;
  sleepTimer.cancel();
  globalShortcuts.stop();
  libraryController?.closeWatchers();
  profileStore?.flushSync();
  for (const pending of myFireflyPending.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error("app-quitting"));
  }
  myFireflyPending.clear();
  myFireflyExtension?.stop().catch(() => {});
  if (applicationInitialized) lyricsWindowController?.persistState();
});
