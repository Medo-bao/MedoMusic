const path = require("node:path");
const fs = require("node:fs/promises");
const { writeAtomicSync } = require("./atomic-file");

function keepLyricsWindowOnTop(window) {
  if (!window || window.isDestroyed()) return;
  window.setAlwaysOnTop(true, "screen-saver");
  if (window.isVisible()) window.moveTop();
}

function registerLyricsWindowIpc({ app, BrowserWindow, ipcMain, screen, getMainWindow, isQuitting, onStateChanged }) {
  let lyricsWindow = null;
  let lastLyricsWindowPayload = null;
  // The settings page is the sole writer. Replay its latest size even if
  // the lyrics window was closed or still loading when the user changed it.
  let lyricsFontSize = 34;
  let lyricsWindowLocked = true;
  let lyricsWindowCaptureMode = false;
  // Never feed Windows' rounded screen bounds back into the next move at fractional DPI.
  const normalSize = { width: 680, height: 88 };
  let requestedBounds = null;
  // Store the user's horizontal centre, independent of each line's fitted width.
  let normalPosition = null;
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
      const state = JSON.parse(serialized) || {};
      lyricsWindowLocked = state.locked !== false;
      lyricsWindowCaptureMode = state.captureMode === true;
      if (Number.isSafeInteger(state.position?.x) && Number.isSafeInteger(state.position?.y)) {
        normalPosition = state.position;
      }
      return state;
    } catch {
      return {};
    }
  }

  function isShown() {
    return lyricsWindowShowWhenReady || Boolean(lyricsWindow && !lyricsWindow.isDestroyed() && lyricsWindow.isVisible());
  }

  function persistState(visible = isShown()) {
    const state = { visible, locked: lyricsWindowLocked, captureMode: lyricsWindowCaptureMode,
      position: normalPosition, savedAt: new Date().toISOString() };
    try {
      writeAtomicSync(lyricsVisibilityStatePath(), JSON.stringify(state));
    } catch (error) {
      console.warn("Could not save desktop lyrics settings", error.code);
      if (!isQuitting()) getMainWindow()?.webContents.send("lyrics-window:save-failed");
    }
  }

  function placeWindow(position = normalPosition, display = null) {
    if (!display && position) {
      display = screen.getAllDisplays().find(({ bounds: b }) => position.x >= b.x && position.x < b.x + b.width &&
        position.y >= b.y && position.y < b.y + b.height);
      if (!display) position = null;
    }
    const target = display || screen.getPrimaryDisplay();
    const area = target.workArea;
    const width = Math.min(lyricsWindowCaptureMode ? 1280 : normalSize.width, area.width);
    const height = Math.min(lyricsWindowCaptureMode ? 180 : normalSize.height, area.height);
    const center = position?.x ?? area.x + area.width / 2;
    requestedBounds = {
      width, height,
      x: Math.max(area.x, Math.min(area.x + area.width - width, Math.round(center - width / 2))),
      y: Math.max(area.y, Math.min(area.y + area.height - height, position?.y ?? area.y + 4))
    };
    if (!lyricsWindowCaptureMode) return requestedBounds;
    // Keep the capture canvas on whole physical pixels at 125%, 150% and 175%.
    const step = [1, 2, 4].find(n => Number.isInteger(n * target.scaleFactor)) || 1;
    const align = (value, start, room) => start + step * Math.min(Math.floor(room / step), Math.round((value - start) / step));
    return {
      width, height,
      x: align(requestedBounds.x, area.x, area.width - width),
      y: align(requestedBounds.y, area.y, area.height - height)
    };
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
    window.setResizable(!lyricsWindowCaptureMode);
    window.setBounds(placeWindow());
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
    lyricsWindow = new BrowserWindow({
      ...placeWindow(),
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
      lyricsWindow.webContents.send("lyrics-window:size", lyricsFontSize);
      if (lastLyricsWindowPayload) lyricsWindow?.webContents.send("lyrics-window:line", { ...lastLyricsWindowPayload, restoring: true });
      lyricsWindow?.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
      updatePointerTracking();
      if (lyricsWindowShowWhenReady && lyricsWindow && !lyricsWindow.isDestroyed()) {
        lyricsWindowShowWhenReady = false;
        lyricsWindow.showInactive();
        keepLyricsWindowOnTop(lyricsWindow);
      }
    });
    lyricsWindow.on("show", () => {
      keepLyricsWindowOnTop(lyricsWindow);
      updatePointerTracking();
      clearInterval(lyricsWindowTopTimer);
      lyricsWindowTopTimer = setInterval(() => keepLyricsWindowOnTop(lyricsWindow), 2000);
    });
    lyricsWindow.on("hide", () => {
      clearInterval(lyricsWindowTopTimer);
      updatePointerTracking();
    });
    const syncAfterBoundsChange = () => {
      if (!lyricsWindowPointerBounds) return;
      lyricsWindowPointerBounds = lyricsWindow.getBounds();
      syncPointer();
    };
    lyricsWindow.on("move", syncAfterBoundsChange);
    lyricsWindow.on("resize", syncAfterBoundsChange);
    lyricsWindow.on("will-resize", (_event, bounds) => {
      if (lyricsWindowCaptureMode) return;
      normalSize.width = bounds.width;
      normalSize.height = bounds.height;
      requestedBounds = bounds;
      normalPosition = { x: Math.round(bounds.x + bounds.width / 2), y: bounds.y };
    });
    lyricsWindow.on("close", (event) => {
      if (!lyricsWindowCaptureMode || isQuitting()) return;
      event.preventDefault();
      setVisible(false);
    });
    lyricsWindow.on("always-on-top-changed", (_event, isAlwaysOnTop) => {
      if (!isAlwaysOnTop) setTimeout(() => keepLyricsWindowOnTop(lyricsWindow), 0);
    });
    lyricsWindow.on("closed", () => {
      clearInterval(lyricsWindowPointerTimer);
      lyricsWindowPointerTimer = null;
      lyricsWindowPointerBounds = null;
      clearInterval(lyricsWindowTopTimer);
      lyricsWindowTopTimer = null;
      lyricsWindowReady = false;
      lyricsWindowShowWhenReady = false;
      requestedBounds = null;
      lyricsWindow = null;
      if (!isQuitting()) {
        persistState(false);
        getMainWindow()?.webContents.send("lyrics-window:visibility", false);
        onStateChanged?.();
      }
    });
    return lyricsWindow;
  }

  function setLocked(locked) {
    const changed = lyricsWindowLocked !== Boolean(locked);
    lyricsWindowLocked = Boolean(locked);
    if (lyricsWindowLocked && !isShown()) setVisible(true);
    else if (changed) persistState();
    if (lyricsWindow && !lyricsWindow.isDestroyed()) {
      keepLyricsWindowOnTop(lyricsWindow);
      lyricsWindow.setIgnoreMouseEvents(lyricsWindowLocked);
      lyricsWindow.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
      updatePointerTracking();
    }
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
    if (visible) {
      showWhenReady(createLyricsWindow());
    } else {
      lyricsWindowShowWhenReady = false;
      lyricsWindow?.hide();
    }
    const current = Boolean(visible);
    persistState(current);
    (senderWindow || getMainWindow())?.webContents.send("lyrics-window:visibility", current);
    onStateChanged?.();
    return current;
  }

  function restoreVisibility(visible) {
    if (visible) showWhenReady(createLyricsWindow());
    getMainWindow()?.webContents.send("lyrics-window:visibility", visible);
    onStateChanged?.();
  }

  function fitToDisplays() {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
    lyricsWindow.setBounds(placeWindow());
  }
  screen.on("display-added", fitToDisplays);
  screen.on("display-removed", fitToDisplays);
  screen.on("display-metrics-changed", fitToDisplays);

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
    normalPosition = null;
    fitToDisplays();
    persistState();
  });

  ipcMain.handle("lyrics-window:get-state", () => ({
    locked: lyricsWindowLocked,
    captureMode: lyricsWindowCaptureMode,
    visible: isShown()
  }));

  ipcMain.on("lyrics-window:set-size", (_event, size) => {
    lyricsFontSize = Math.min(64, Math.max(16, Number(size) || 34));
    if (lyricsWindowReady) lyricsWindow?.webContents.send("lyrics-window:size", lyricsFontSize);
  });

  ipcMain.on("lyrics-window:fit-height", (_event, height) => {
    if (lyricsWindowCaptureMode || !lyricsWindow || lyricsWindow.isDestroyed()) return;
    const targetHeight = Math.min(180, Math.max(68, Math.ceil(Number(height) || 88)));
    if (normalSize.height === targetHeight) return;
    normalSize.height = targetHeight;
    lyricsWindow.setBounds(placeWindow());
  });

  ipcMain.on("lyrics-window:fit-width", (_event, width) => {
    if (lyricsWindowCaptureMode || !lyricsWindow || lyricsWindow.isDestroyed()) return;
    const targetWidth = Math.max(420, Math.ceil(Number(width) || 680));
    if (normalSize.width === targetWidth) return;
    normalSize.width = targetWidth;
    lyricsWindow.setBounds(placeWindow());
  });

  ipcMain.on("lyrics-window:move", (_event, delta) => {
    if (lyricsWindowLocked || !lyricsWindow || lyricsWindow.isDestroyed()) return;
    const dx = Math.trunc(Number(delta?.x) || 0);
    const dy = Math.trunc(Number(delta?.y) || 0);
    if (!dx && !dy) return;
    const bounds = requestedBounds;
    // The pointer may already have crossed a monitor edge while the old window is still clamped.
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const center = { x: Math.round(bounds.x + bounds.width / 2) + dx, y: bounds.y + dy };
    const next = placeWindow(center, display);
    if (!lyricsWindowCaptureMode) normalPosition = { x: Math.round(next.x + next.width / 2), y: next.y };
    lyricsWindow.setBounds(next);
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
    restoreVisibility,
    persistState
  };
}

module.exports = { keepLyricsWindowOnTop, registerLyricsWindowIpc };
