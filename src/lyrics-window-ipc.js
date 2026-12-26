const path = require("node:path");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");

function keepLyricsWindowOnTop(window) {
  if (!window || window.isDestroyed()) return;
  window.setAlwaysOnTop(true, "screen-saver");
  if (window.isVisible()) window.moveTop();
}

function registerLyricsWindowIpc({ app, BrowserWindow, ipcMain, screen, getMainWindow, isQuitting, onStateChanged }) {
  let lyricsWindow = null;
  let lastLyricsWindowPayload = null;
  let lyricsWindowLocked = true;
  let lyricsWindowCaptureMode = false;
  let lyricsWindowNormalBounds = null;
  let lyricsWindowReady = false;
  let lyricsWindowShowWhenReady = false;
  let lyricsWindowPointerTimer = null;
  let lyricsWindowPointerInside = false;
  let lyricsWindowPointerBounds = null;
  let lyricsWindowTopTimer = null;

  function lyricsVisibilityStatePath() {
    return path.join(app.getPath("userData"), "desktop-lyrics-state.json");
  }

  async function readSavedState() {
    try {
      const serialized = await fs.readFile(lyricsVisibilityStatePath(), "utf8");
      return JSON.parse(serialized) || {};
    } catch {
      return {};
    }
  }

  function isShown() {
    return lyricsWindowShowWhenReady || Boolean(lyricsWindow && !lyricsWindow.isDestroyed() && lyricsWindow.isVisible());
  }

  function persistState(visible = isShown()) {
    const state = { visible, captureMode: lyricsWindowCaptureMode, savedAt: new Date().toISOString() };
    try {
      fsSync.writeFileSync(lyricsVisibilityStatePath(), JSON.stringify(state), "utf8");
    } catch {}
  }

  function startTopGuard() {
    clearInterval(lyricsWindowTopTimer);
    lyricsWindowTopTimer = setInterval(() => {
      if (!lyricsWindow || lyricsWindow.isDestroyed() || !lyricsWindow.isVisible()) return;
      keepLyricsWindowOnTop(lyricsWindow);
    }, 2000);
  }

  function syncPointer() {
    const bounds = lyricsWindowPointerBounds;
    if (!bounds || !lyricsWindow || lyricsWindow.isDestroyed() || !lyricsWindow.isVisible()) return;
    const point = screen.getCursorScreenPoint();
    const inside = point.x >= bounds.x && point.x < bounds.x + bounds.width &&
      point.y >= bounds.y && point.y < bounds.y + bounds.height;
    if (inside === lyricsWindowPointerInside) return;
    lyricsWindowPointerInside = inside;
    lyricsWindow.webContents.send("lyrics-window:pointer-inside", inside);
  }

  function updatePointerTracking() {
    clearInterval(lyricsWindowPointerTimer);
    lyricsWindowPointerTimer = null;
    lyricsWindowPointerBounds = null;
    lyricsWindowPointerInside = false;
    if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
    lyricsWindow.webContents.send("lyrics-window:pointer-inside", false);
    if (lyricsWindowCaptureMode || !lyricsWindowLocked || !lyricsWindow.isVisible()) return;
    lyricsWindowPointerBounds = lyricsWindow.getBounds();
    syncPointer();
    lyricsWindowPointerTimer = setInterval(syncPointer, 50);
  }

  function applyCaptureMode(window) {
    if (lyricsWindowCaptureMode) lyricsWindowNormalBounds = window.getBounds();
    const bounds = lyricsWindowNormalBounds;
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(area.width, lyricsWindowCaptureMode ? 1280 : bounds.width);
    const height = Math.min(area.height, lyricsWindowCaptureMode ? 180 : bounds.height);
    const x = Math.max(area.x, Math.min(area.x + area.width - width, Math.round(bounds.x + (bounds.width - width) / 2)));
    const y = Math.max(area.y, Math.min(area.y + area.height - height, bounds.y));
    window.setResizable(!lyricsWindowCaptureMode);
    window.setBounds({ x, y, width, height });
    window.setSkipTaskbar(!lyricsWindowCaptureMode);
    window.webContents.setBackgroundThrottling(!lyricsWindowCaptureMode);
    window.webContents.send("lyrics-window:capture-mode", lyricsWindowCaptureMode);
    updatePointerTracking();
  }

  function showWhenReady(window) {
    if (!window || window.isDestroyed()) return;
    if (!lyricsWindowReady || window.webContents.isLoading()) {
      lyricsWindowShowWhenReady = true;
      return;
    }
    if (lastLyricsWindowPayload) window.webContents.send("lyrics-window:line", { ...lastLyricsWindowPayload, restoring: true });
    window.showInactive();
    keepLyricsWindowOnTop(window);
  }

  function createLyricsWindow() {
    if (lyricsWindow && !lyricsWindow.isDestroyed()) return lyricsWindow;
    const width = 680;
    const height = 88;
    const workArea = screen.getPrimaryDisplay().workArea;
    lyricsWindow = new BrowserWindow({
      width,
      height,
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + 4,
      minWidth: 420,
      minHeight: 68,
      frame: false,
      transparent: true,
      thickFrame: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    lyricsWindowReady = false;
    lyricsWindowShowWhenReady = false;
    if (lyricsWindowCaptureMode) applyCaptureMode(lyricsWindow);
    lyricsWindow.setIgnoreMouseEvents(lyricsWindowLocked);
    lyricsWindow.setAlwaysOnTop(true, "screen-saver");
    lyricsWindow.loadFile(path.join(__dirname, "lyrics.html"));
    lyricsWindow.webContents.on("did-finish-load", () => {
      lyricsWindowReady = true;
      keepLyricsWindowOnTop(lyricsWindow);
      lyricsWindow.webContents.send("lyrics-window:capture-mode", lyricsWindowCaptureMode);
      if (lastLyricsWindowPayload) lyricsWindow?.webContents.send("lyrics-window:line", { ...lastLyricsWindowPayload, restoring: true });
      lyricsWindow?.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
      updatePointerTracking();
      if (lyricsWindowShowWhenReady && lyricsWindow && !lyricsWindow.isDestroyed()) {
        lyricsWindowShowWhenReady = false;
        lyricsWindow.showInactive();
        keepLyricsWindowOnTop(lyricsWindow);
      }
    });
    lyricsWindow.on("show", () => { keepLyricsWindowOnTop(lyricsWindow); updatePointerTracking(); });
    lyricsWindow.on("hide", updatePointerTracking);
    const syncAfterBoundsChange = () => {
      if (!lyricsWindowPointerBounds) return;
      lyricsWindowPointerBounds = lyricsWindow.getBounds();
      syncPointer();
    };
    lyricsWindow.on("move", syncAfterBoundsChange);
    lyricsWindow.on("resize", syncAfterBoundsChange);
    lyricsWindow.on("close", (event) => {
      if (!lyricsWindowCaptureMode || isQuitting()) return;
      event.preventDefault();
      setVisible(false);
    });
    lyricsWindow.on("always-on-top-changed", (_event, isAlwaysOnTop) => {
      if (!isAlwaysOnTop) setTimeout(() => keepLyricsWindowOnTop(lyricsWindow), 0);
    });
    startTopGuard();
    lyricsWindow.on("closed", () => {
      clearInterval(lyricsWindowPointerTimer);
      lyricsWindowPointerTimer = null;
      lyricsWindowPointerBounds = null;
      clearInterval(lyricsWindowTopTimer);
      lyricsWindowTopTimer = null;
      lyricsWindowReady = false;
      lyricsWindowShowWhenReady = false;
      lyricsWindowNormalBounds = null;
      lyricsWindow = null;
      if (!isQuitting()) onStateChanged?.();
    });
    return lyricsWindow;
  }

  function setLocked(locked) {
    lyricsWindowLocked = Boolean(locked);
    const window = createLyricsWindow();
    if (lyricsWindowLocked && !window.isVisible()) showWhenReady(window);
    keepLyricsWindowOnTop(window);
    window.setIgnoreMouseEvents(lyricsWindowLocked);
    window.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
    updatePointerTracking();
    getMainWindow()?.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
    onStateChanged?.();
  }

  function setCaptureMode(enabled) {
    if (lyricsWindowCaptureMode !== enabled) {
      lyricsWindowCaptureMode = enabled;
      if (lyricsWindow && !lyricsWindow.isDestroyed()) applyCaptureMode(lyricsWindow);
    }
    if (enabled) setVisible(true);
    else persistState(isShown());
    return lyricsWindowCaptureMode;
  }

  function setVisible(visible, senderWindow) {
    const window = createLyricsWindow();
    if (visible) {
      showWhenReady(window);
      keepLyricsWindowOnTop(window);
    } else {
      lyricsWindowShowWhenReady = false;
      window.hide();
    }
    const current = Boolean(visible);
    persistState(current);
    (senderWindow || getMainWindow())?.webContents.send("lyrics-window:visibility", current);
    onStateChanged?.();
    return current;
  }

  function restoreVisibility(visible) {
    if (visible) {
      const window = createLyricsWindow();
      showWhenReady(window);
      keepLyricsWindowOnTop(window);
      if (lastLyricsWindowPayload) window.webContents.send("lyrics-window:line", { ...lastLyricsWindowPayload, restoring: true });
    }
    getMainWindow()?.webContents.send("lyrics-window:visibility", visible);
    onStateChanged?.();
  }

  ipcMain.on("lyrics-window:toggle", (event) => {
    setVisible(!isShown(), BrowserWindow.fromWebContents(event.sender));
  });

  ipcMain.on("lyrics-window:update", (_event, payload) => {
    const { positionOnly, colorsOnly, ...state } = payload;
    // Replaying a style or time update before the first lyric must leave the canvas empty.
    lastLyricsWindowPayload = positionOnly || colorsOnly
      ? { ...(lastLyricsWindowPayload || { colorsOnly: true }), ...state }
      : state;
    if (!lyricsWindow || lyricsWindow.isDestroyed() || !lyricsWindow.isVisible()) return;
    lyricsWindow.webContents.send("lyrics-window:line", payload);
  });

  ipcMain.on("lyrics-window:set-locked", (_event, locked) => {
    setLocked(Boolean(locked));
  });

  ipcMain.handle("lyrics-window:set-capture-mode", (_event, enabled) => setCaptureMode(enabled === true));

  ipcMain.on("lyrics-window:reset-position", () => {
    const window = createLyricsWindow();
    const bounds = window.getBounds();
    const workArea = screen.getPrimaryDisplay().workArea;
    window.setPosition(
      workArea.x + Math.round((workArea.width - bounds.width) / 2),
      workArea.y + 4,
      true
    );
  });

  ipcMain.handle("lyrics-window:get-state", () => ({
    locked: lyricsWindowLocked,
    captureMode: lyricsWindowCaptureMode,
    visible: isShown()
  }));

  ipcMain.on("lyrics-window:set-size", (_event, size) => {
    const value = Math.min(64, Math.max(16, Number(size) || 28));
    lyricsWindow?.webContents.send("lyrics-window:size", value);
  });

  ipcMain.on("lyrics-window:fit-height", (_event, height) => {
    if (lyricsWindowCaptureMode || !lyricsWindow || lyricsWindow.isDestroyed()) return;
    const bounds = lyricsWindow.getBounds();
    const workArea = screen.getDisplayMatching(bounds).workArea;
    const targetHeight = Math.min(180, Math.max(68, Math.ceil(Number(height) || 88)));
    if (bounds.height >= targetHeight) return;
    const y = Math.min(
      Math.max(bounds.y, workArea.y),
      workArea.y + workArea.height - targetHeight
    );
    lyricsWindow.setBounds({ x: bounds.x, y, width: bounds.width, height: targetHeight }, true);
  });

  ipcMain.on("lyrics-window:fit-width", (_event, width) => {
    if (lyricsWindowCaptureMode || !lyricsWindow || lyricsWindow.isDestroyed()) return;
    const bounds = lyricsWindow.getBounds();
    const workArea = screen.getDisplayMatching(bounds).workArea;
    const targetWidth = Math.min(workArea.width, Math.max(420, Math.ceil(Number(width) || 680)));
    if (Math.abs(bounds.width - targetWidth) < 2) return;
    const centerX = bounds.x + bounds.width / 2;
    const x = Math.max(
      workArea.x,
      Math.min(workArea.x + workArea.width - targetWidth, Math.round(centerX - targetWidth / 2))
    );
    lyricsWindow.setBounds({ x, y: bounds.y, width: targetWidth, height: bounds.height }, true);
  });

  ipcMain.on("lyrics-window:move", (_event, delta) => {
    if (lyricsWindowLocked || !lyricsWindow || lyricsWindow.isDestroyed()) return;
    const dx = Math.trunc(Number(delta?.x) || 0);
    const dy = Math.trunc(Number(delta?.y) || 0);
    if (!dx && !dy) return;
    const bounds = lyricsWindow.getBounds();
    const display = screen.getDisplayNearestPoint({
      x: bounds.x + Math.round(bounds.width / 2),
      y: bounds.y + Math.round(bounds.height / 2)
    });
    const area = display.workArea;
    const x = Math.max(area.x, Math.min(area.x + area.width - bounds.width, bounds.x + dx));
    const y = Math.max(area.y, Math.min(area.y + area.height - bounds.height, bounds.y + dy));
    lyricsWindow.setPosition(x, y, false);
  });

  ipcMain.on("lyrics-window:command", (_event, command) => {
    if (command === "hide") {
      setVisible(false);
      return;
    }
    if (["previous", "toggle-play", "next"].includes(command)) {
      getMainWindow()?.webContents.send("tray:command", { command });
    }
  });

  return {
    isShown,
    isLocked: () => lyricsWindowLocked,
    setVisible,
    setLocked,
    keepOnTop: () => keepLyricsWindowOnTop(lyricsWindow),
    readSavedState,
    initCaptureMode: (enabled) => { lyricsWindowCaptureMode = enabled === true; },
    restoreVisibility,
    persistState
  };
}

module.exports = { keepLyricsWindowOnTop, registerLyricsWindowIpc };
