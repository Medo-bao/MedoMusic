const { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, powerMonitor, Tray, Menu, protocol, screen, session, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { parseZpl, parseM3u } = require("./zpl");
const { registerLibraryTransfer } = require("./transfer-ipc");
const { pruneCoverCache } = require("./cover-cache");
const { decodeTextBuffer } = require("./text-decoder");
const { createMediaFileResponse } = require("./media-file-response");
const { hasNativeWordTiming, lyricTimingQuality } = require("./lyrics-timing");
const { createOnlineLyricsSearch, LYRICS_CACHE_VERSION } = require("./lyrics-search");
const { cleanLyricTag, isUsableLyricText } = require("./lyrics-matching");
const { resolveOnlineLyricProviders, selectLocalLyrics } = require("./lyrics-source-priority");
const { searchManualLyrics, readManualLyrics, createLyricSelections } = require("./manual-lyrics");
const { startMyFireflyExtension } = require("./myfirefly-extension");
const { attachWindowMaterial } = require("./window-material");
const { createBackgroundImageStore } = require("./background-image-store");
const { startupBounds, attachWindowScaling } = require("./window-scaling");
const { createGlobalShortcutManager } = require("./global-shortcuts");
const { createSleepTimer } = require("./sleep-timer");

const WINDOWS_APP_USER_MODEL_ID = "com.medomusic.desktop";
const WINDOWS_TRAY_GUID = "8c33d388-8b65-4e7c-a54d-1af447cd8bfa";
const AUDIO_EXTENSIONS = new Set([
  ".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".wma"
]);
const PLAYLIST_EXTENSIONS = new Set([".zpl", ".m3u8", ".m3u"]);
const SHELL_EXTENSIONS = new Set([...AUDIO_EXTENSIONS, ...PLAYLIST_EXTENSIONS]);
protocol.registerSchemesAsPrivileged([{
  scheme: "medo-media",
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
}]);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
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
let backgroundMaterialMode = 'frosted';
let pendingExternalFiles = [];
let externalDispatchTimer = null;
let tray = null;
let trayMenu = null;
let trayEnabled = false;
let myFireflyExtension = null;
const myFireflyPending = new Map();
let closeBehavior = "background";
let isQuitting = false;
const sleepTimer = createSleepTimer({
  onExpire() {
    isQuitting = true;
    app.quit();
  },
  onChange(state) {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send("app:sleep-timer", state);
  }
});
let metadataCache = null;
let metadataCacheLoad = null;
const pendingCoverPaths = new Set();
let metadataCacheWriteTimer = null;
let metadataCacheDirty = false;
let metadataCoverReferences = new Set();
let onlineLyricsCache = null;
let onlineLyricsCacheLoad = null;
let onlineLyricsCacheWriteTimer = null;
const lyricSearchRequests = new Map();
const manualLyricSessions = new Map();
const lyricSelections = createLyricSelections(path.join(app.getPath("userData"), "lyric-selections.json"));
const searchOnlineLyrics = createOnlineLyricsSearch({
  getCache: getOnlineLyricsCache,
  onCacheChange: scheduleOnlineLyricsCacheWrite,
  userAgent: `MedoMusic/${app.getVersion()} (local Windows music player)`
});

function manualLyricSession(sender) {
  if (!manualLyricSessions.has(sender.id)) {
    const session = { candidates: new Map(), controller: null };
    manualLyricSessions.set(sender.id, session);
    sender.once("destroyed", () => {
      session.controller?.abort();
      manualLyricSessions.delete(sender.id);
    });
  }
  return manualLyricSessions.get(sender.id);
}

async function runManualLyricRequest(sender, operation) {
  const session = manualLyricSession(sender);
  session.controller?.abort();
  const controller = new AbortController();
  session.controller = controller;
  try { return await operation(session, controller.signal); }
  catch { return controller.signal.aborted ? { cancelled: true } : { error: "network" }; }
  finally {
    controller.abort();
    if (session.controller === controller) session.controller = null;
  }
}
let lyricTranslationCache = null;
let lyricTranslationCacheWriteTimer = null;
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
let trayMuted = false;
let trayLyricsSize = 34;
const globalShortcuts = createGlobalShortcutManager(globalShortcut, {
  onCommand(command) {
    if (command === "toggle-desktop-lyrics") {
      setLyricsWindowVisible(!lyricsWindowIsShown());
    } else {
      sendGlobalPlaybackCommand(command);
    }
  },
  onStateChange(states) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("app:global-shortcuts-status", states);
  }
});
const musicFolderWatchers = new Map();
const METADATA_COVER_VERSION = 9;

function coverCacheDirectory() {
  return path.join(app.getPath("userData"), "cover-cache");
}

function coverCachePath(filePath, stat) {
  const key = crypto.createHash("sha1")
    .update(`${path.resolve(filePath)}\0${stat.mtimeMs}\0${stat.size}\0${METADATA_COVER_VERSION}`)
    .digest("hex");
  return path.join(coverCacheDirectory(), `${key}.jpg`);
}

function closeMusicFolderWatchers() {
  for (const entry of musicFolderWatchers.values()) {
    clearTimeout(entry.timer);
    entry.watcher.close();
  }
  musicFolderWatchers.clear();
}

function updateMusicFolderWatchers(folders = []) {
  const requested = new Map(folders
    .filter((folder) => typeof folder === "string" && folder.trim())
    .map((folder) => [path.resolve(folder).toLowerCase(), path.resolve(folder)]));
  for (const [key, entry] of musicFolderWatchers) {
    if (requested.has(key)) continue;
    clearTimeout(entry.timer);
    entry.watcher.close();
    musicFolderWatchers.delete(key);
  }
  for (const [key, folder] of requested) {
    if (musicFolderWatchers.has(key)) continue;
    try {
      const entry = { watcher: null, timer: null };
      entry.watcher = fsSync.watch(folder, { recursive: true }, () => {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("music:library-folder-changed", folder);
          }
        }, 1200);
      });
      entry.watcher.on("error", () => {
        clearTimeout(entry.timer);
        entry.watcher.close();
        musicFolderWatchers.delete(key);
      });
      musicFolderWatchers.set(key, entry);
    } catch {}
  }
}

function pathsFromArguments(args, extensions, workingDirectory = process.cwd()) {
  return [...new Set(args
    .map((value) => String(value || "").replace(/^"|"$/g, ""))
    .filter((value) => !value.startsWith("--") && extensions.has(path.extname(value).toLowerCase()))
    .map((value) => path.resolve(workingDirectory, value)))];
}

function queueExternalFiles(args, workingDirectory) {
  const files = pathsFromArguments(args, SHELL_EXTENSIONS, workingDirectory);
  if (!files.length) return;
  pendingExternalFiles = [...new Set([...pendingExternalFiles, ...files])];
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return;
  clearTimeout(externalDispatchTimer);
  externalDispatchTimer = setTimeout(dispatchExternalFiles, 60);
}

function dispatchExternalFiles() {
  clearTimeout(externalDispatchTimer);
  externalDispatchTimer = null;
  if (!pendingExternalFiles.length || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("app:open-files", pendingExternalFiles);
  pendingExternalFiles = [];
}

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  queueExternalFiles([filePath]);
});

function trimRecord(record, limit) {
  const keys = Object.keys(record || {});
  for (let index = 0; index < keys.length - limit; index += 1) delete record[keys[index]];
}

async function getMetadataCache() {
  if (metadataCache) return metadataCache;
  metadataCacheLoad ||= (async () => {
    try {
      const serialized = await fs.readFile(path.join(app.getPath("userData"), "metadata-cache.json"), "utf8");
      const saved = serialized.length <= 20 * 1024 * 1024 ? JSON.parse(serialized) : null;
      metadataCache ||= saved && typeof saved === "object" && !Array.isArray(saved)
        ? Object.fromEntries(Object.entries(saved).filter(([, entry]) => entry?.value && typeof entry.value === "object"))
        : {};
    } catch { metadataCache ||= {}; }
    scheduleMetadataCacheWrite(true);
    return metadataCache;
  })();
  return metadataCacheLoad;
}

function scheduleMetadataCacheWrite(changed = false) {
  if (changed) {
    trimRecord(metadataCache, 1200);
    metadataCacheDirty = true;
    metadataCoverReferences = new Set(Object.values(metadataCache || {}).map(entry => entry.coverPath).filter(Boolean));
  }
  clearTimeout(metadataCacheWriteTimer);
  metadataCacheWriteTimer = setTimeout(async () => {
    const prune = metadataCacheDirty;
    metadataCacheDirty = false;
    const entries = Object.entries(metadataCache || {}).slice(-1200);
    try {
      await fs.writeFile(
        path.join(app.getPath("userData"), "metadata-cache.json"),
        JSON.stringify(Object.fromEntries(entries)),
        "utf8"
      );
      if (prune) await pruneCoverCache(coverCacheDirectory(), filePath =>
        pendingCoverPaths.has(filePath) || metadataCoverReferences.has(filePath));
    } catch {
      // Cache failures must never interrupt playback or library loading.
    }
  }, metadataCacheDirty ? 800 : 30000);
}

async function getOnlineLyricsCache() {
  if (onlineLyricsCache) return onlineLyricsCache;
  if (!onlineLyricsCacheLoad) {
    onlineLyricsCacheLoad = (async () => {
      try {
        const saved = JSON.parse(await fs.readFile(path.join(app.getPath("userData"), "online-lyrics-cache.json"), "utf8"));
        onlineLyricsCache = Object.fromEntries(Object.entries(saved || {}).filter(([, entry]) =>
          entry?.version === LYRICS_CACHE_VERSION && entry.expiresAt > Date.now()));
      } catch {
        onlineLyricsCache = {};
      }
      return onlineLyricsCache;
    })().finally(() => { onlineLyricsCacheLoad = null; });
  }
  return onlineLyricsCacheLoad;
}

function scheduleOnlineLyricsCacheWrite() {
  trimRecord(onlineLyricsCache, 400);
  clearTimeout(onlineLyricsCacheWriteTimer);
  onlineLyricsCacheWriteTimer = setTimeout(async () => {
    try {
      await fs.writeFile(
        path.join(app.getPath("userData"), "online-lyrics-cache.json"),
        JSON.stringify(onlineLyricsCache || {}),
        "utf8"
      );
    } catch {
      // Online lyrics remain optional when the cache cannot be persisted.
    }
  }, 800);
}

async function getLyricTranslationCache() {
  if (lyricTranslationCache) return lyricTranslationCache;
  try {
    const saved = JSON.parse(await fs.readFile(path.join(app.getPath("userData"), "lyric-translations.json"), "utf8"));
    lyricTranslationCache ||= saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    lyricTranslationCache ||= {};
  }
  return lyricTranslationCache;
}

function scheduleLyricTranslationCacheWrite() {
  trimRecord(lyricTranslationCache, 600);
  clearTimeout(lyricTranslationCacheWriteTimer);
  lyricTranslationCacheWriteTimer = setTimeout(async () => {
    try {
      const entries = Object.entries(lyricTranslationCache || {}).slice(-600);
      await fs.writeFile(
        path.join(app.getPath("userData"), "lyric-translations.json"),
        JSON.stringify(Object.fromEntries(entries)),
        "utf8"
      );
    } catch {
      // Translation remains optional when its cache cannot be written.
    }
  }, 800);
}

async function translateLyricBlock(lines) {
  const text = lines.join("\n");
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", "auto");
  url.searchParams.set("tl", "zh-CN");
  url.searchParams.set("dt", "t");
  url.searchParams.set("q", text);
  const response = await fetch(url, {
    headers: { "User-Agent": "MedoMusic/1.0" },
    signal: AbortSignal.timeout(4500)
  });
  if (!response.ok) throw new Error(`Translation HTTP ${response.status}`);
  const payload = await response.json();
  const translated = (payload?.[0] || []).map((part) => part?.[0] || "").join("");
  const result = translated.split(/\r?\n/);
  if (result.length === lines.length) return result;
  return lines.map((line, index) => result[index] || (line.trim() ? "" : line));
}

async function getNeteaseLyricTranslation(options, lines) {
  const title = String(options.title || "").trim();
  const artist = String(options.artist || "").trim();
  if (!title) return null;
  const headers = {
    Referer: "https://music.163.com/",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MedoMusic"
  };
  const query = new URLSearchParams({
    s: `${title} ${artist}`.trim(),
    type: "1",
    offset: "0",
    total: "true",
    limit: "8"
  });
  const searchResponse = await fetch(`https://music.163.com/api/search/get/web?${query}`, {
    headers,
    signal: AbortSignal.timeout(6000)
  });
  if (!searchResponse.ok) return null;
  const songs = (await searchResponse.json())?.result?.songs || [];
  const normalize = (value) => String(value || "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
  const expectedDuration = Number(options.duration) || 0;
  const ranked = songs.map((song) => {
    const songArtists = (song.artists || song.ar || []).map((item) => item.name).join(" ");
    const titleScore = normalize(song.name) === normalize(title) ? 1 : normalize(song.name).includes(normalize(title)) ? .76 : 0;
    const artistScore = !artist ? .5 : normalize(songArtists).includes(normalize(artist)) ? 1 : 0;
    const duration = Number(song.duration || song.dt || 0) / 1000;
    const durationScore = !expectedDuration ? .5 : Math.max(0, 1 - Math.abs(duration - expectedDuration) / 12);
    return { song, score: titleScore * .58 + artistScore * .27 + durationScore * .15 };
  }).sort((left, right) => right.score - left.score);
  if (!ranked[0] || ranked[0].score < .58) return null;
  const lyricResponse = await fetch(
    `https://music.163.com/api/song/lyric?id=${ranked[0].song.id}&lv=1&kv=1&tv=-1`,
    { headers, signal: AbortSignal.timeout(6000) }
  );
  if (!lyricResponse.ok) return null;
  const translatedLrc = (await lyricResponse.json())?.tlyric?.lyric;
  if (!translatedLrc) return null;
  const translatedLines = [];
  for (const rawLine of translatedLrc.split(/\r?\n/)) {
    const stamps = [...rawLine.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const text = rawLine.replace(/\[[^\]]+\]/g, "").trim();
    for (const stamp of stamps) {
      const fraction = stamp[3] ? Number(stamp[3]) / (10 ** stamp[3].length) : 0;
      translatedLines.push({ start: Number(stamp[1]) * 60 + Number(stamp[2]) + fraction, text });
    }
  }
  if (!translatedLines.length) return null;
  const starts = Array.isArray(options.starts) ? options.starts : [];
  return lines.map((_line, index) => {
    const start = Number(starts[index]);
    if (!Number.isFinite(start)) return "";
    let best = null;
    for (const candidate of translatedLines) {
      const distance = Math.abs(candidate.start - start);
      if (distance <= .9 && (!best || distance < best.distance)) best = { ...candidate, distance };
    }
    return best?.text || "";
  });
}

function createWindow() {
  const startupBackground = nativeTheme.shouldUseDarkColors ? "#111416" : "#f4f6f7";
  const transparent = process.platform === "win32";
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const window = new BrowserWindow({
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
  });

  mainWindow = window;
  window.desktopMaterial = attachWindowMaterial(window, nativeTheme, backgroundMaterialMode);
  window.interfaceScaling = attachWindowScaling(window, screen);
  const sendMaximizedState = () => {
    if (!window.isDestroyed()) window.webContents.send("window:maximized", window.isMaximized());
  };
  window.on("maximize", sendMaximizedState);
  window.on("unmaximize", sendMaximizedState);
  window.webContents.on("did-finish-load", sendMaximizedState);
  // backgroundThrottling is disabled for desktop lyrics, so Chromium's page
  // visibility alone cannot describe a minimized/hidden native window.
  const sendWindowVisibility = () => {
    if (!window.isDestroyed()) window.webContents.send("window:visibility", window.isVisible() && !window.isMinimized());
  };
  for (const event of ["show", "hide", "minimize", "restore"]) window.on(event, sendWindowVisibility);
  window.webContents.on("did-finish-load", sendWindowVisibility);
  window.loadFile(path.join(__dirname, "index.html"), { query: { window: "main" } });
  window.once("ready-to-show", () => {
    if (!window.isDestroyed()) window.show();
  });
  window.webContents.on("did-finish-load", dispatchExternalFiles);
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
  if (!mainWindow.webContents.isLoading()) {
    mainWindow.show();
    mainWindow.focus();
    keepLyricsWindowOnTop();
  }
}

function sendTrayCommand(command, value) {
  showMainWindow();
  mainWindow.webContents.send("tray:command", { command, value });
}

function sendGlobalPlaybackCommand(command) {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  const send = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("tray:command", { command });
  };
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once("did-finish-load", send);
  else send();
}

function sendMyFireflyCommand(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      myFireflyPending.delete(id);
      reject(new Error("renderer-timeout"));
    }, 8000);
    myFireflyPending.set(id, { resolve, reject, timer });
    const send = () => mainWindow.webContents.send("myfirefly-extension:command", { id, ...payload });
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once("did-finish-load", send);
    else send();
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

function applyGlobalShortcutSettings(settings = {}) {
  return globalShortcuts.update(settings);
}

function keepLyricsWindowOnTop(window = lyricsWindow) {
  if (!window || window.isDestroyed()) return;
  window.setAlwaysOnTop(true, "screen-saver");
  if (window.isVisible()) window.moveTop();
}

function startLyricsWindowTopGuard() {
  clearInterval(lyricsWindowTopTimer);
  lyricsWindowTopTimer = setInterval(() => {
    if (!lyricsWindow || lyricsWindow.isDestroyed() || !lyricsWindow.isVisible()) return;
    keepLyricsWindowOnTop(lyricsWindow);
  }, 2000);
}

function showLyricsWindowWhenReady(window) {
  if (!window || window.isDestroyed()) return;
  if (!lyricsWindowReady || window.webContents.isLoading()) {
    lyricsWindowShowWhenReady = true;
    return;
  }
  if (lastLyricsWindowPayload) window.webContents.send("lyrics-window:line", { ...lastLyricsWindowPayload, restoring: true });
  window.showInactive();
  keepLyricsWindowOnTop(window);
}

function setLyricsWindowLocked(locked) {
  lyricsWindowLocked = Boolean(locked);
  const window = createLyricsWindow();
  if (lyricsWindowLocked && !window.isVisible()) showLyricsWindowWhenReady(window);
  keepLyricsWindowOnTop(window);
  window.setIgnoreMouseEvents(lyricsWindowLocked);
  window.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
  updateLyricsWindowPointerTracking();
  mainWindow?.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
  refreshTrayMenu();
}

function syncLyricsWindowPointer() {
  const bounds = lyricsWindowPointerBounds;
  if (!bounds || !lyricsWindow || lyricsWindow.isDestroyed() || !lyricsWindow.isVisible()) return;
  const point = screen.getCursorScreenPoint();
  const inside = point.x >= bounds.x && point.x < bounds.x + bounds.width &&
    point.y >= bounds.y && point.y < bounds.y + bounds.height;
  if (inside === lyricsWindowPointerInside) return;
  lyricsWindowPointerInside = inside;
  lyricsWindow.webContents.send("lyrics-window:pointer-inside", inside);
}

function updateLyricsWindowPointerTracking() {
  clearInterval(lyricsWindowPointerTimer);
  lyricsWindowPointerTimer = null;
  lyricsWindowPointerBounds = null;
  lyricsWindowPointerInside = false;
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  lyricsWindow.webContents.send("lyrics-window:pointer-inside", false);
  if (lyricsWindowCaptureMode || !lyricsWindowLocked || !lyricsWindow.isVisible()) return;
  lyricsWindowPointerBounds = lyricsWindow.getBounds();
  syncLyricsWindowPointer();
  lyricsWindowPointerTimer = setInterval(syncLyricsWindowPointer, 50);
}

function lyricsVisibilityStatePath() {
  return path.join(app.getPath("userData"), "desktop-lyrics-state.json");
}

async function readSavedLyricsWindowState() {
  try {
    const serialized = await fs.readFile(lyricsVisibilityStatePath(), "utf8");
    return JSON.parse(serialized) || {};
  } catch {
    return {};
  }
}

function lyricsWindowIsShown() {
  return lyricsWindowShowWhenReady || Boolean(lyricsWindow && !lyricsWindow.isDestroyed() && lyricsWindow.isVisible());
}

function persistLyricsWindowState(visible) {
  const state = { visible, captureMode: lyricsWindowCaptureMode, savedAt: new Date().toISOString() };
  try {
    fsSync.writeFileSync(lyricsVisibilityStatePath(), JSON.stringify(state), "utf8");
  } catch {}
}

function applyLyricsWindowCaptureMode(window) {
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
  updateLyricsWindowPointerTracking();
}

function setLyricsWindowCaptureMode(enabled) {
  if (lyricsWindowCaptureMode !== enabled) {
    lyricsWindowCaptureMode = enabled;
    if (lyricsWindow && !lyricsWindow.isDestroyed()) applyLyricsWindowCaptureMode(lyricsWindow);
  }
  if (enabled) setLyricsWindowVisible(true);
  else persistLyricsWindowState(lyricsWindowIsShown());
  return lyricsWindowCaptureMode;
}

function setLyricsWindowVisible(visible, senderWindow) {
  const window = createLyricsWindow();
  if (visible) {
    showLyricsWindowWhenReady(window);
    keepLyricsWindowOnTop(window);
  } else {
    lyricsWindowShowWhenReady = false;
    window.hide();
  }
  const current = Boolean(visible);
  persistLyricsWindowState(current);
  (senderWindow || mainWindow)?.webContents.send("lyrics-window:visibility", current);
  refreshTrayMenu();
  return current;
}

function restoreLyricsWindowVisibility(visible) {
  if (visible) {
    const window = createLyricsWindow();
    showLyricsWindowWhenReady(window);
    keepLyricsWindowOnTop(window);
    if (lastLyricsWindowPayload) window.webContents.send("lyrics-window:line", { ...lastLyricsWindowPayload, restoring: true });
  }
  mainWindow?.webContents.send("lyrics-window:visibility", visible);
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  const attachMenu = !trayMenu;
  trayMenu ??= Menu.buildFromTemplate([
    {
      id: "desktop-lyrics-visibility",
      label: "显示桌面歌词",
      click: () => {
        setLyricsWindowVisible(!lyricsWindowIsShown());
      }
    },
    {
      id: "desktop-lyrics-lock",
      label: "锁定桌面歌词",
      click: () => setLyricsWindowLocked(!lyricsWindowLocked)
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
      click: () => {
        trayMuted = !trayMuted;
        mainWindow?.webContents.send("tray:command", { command: "toggle-mute" });
        refreshTrayMenu();
      }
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
  trayMenu.getMenuItemById("desktop-lyrics-visibility").label = lyricsWindowIsShown() ? "隐藏桌面歌词" : "显示桌面歌词";
  trayMenu.getMenuItemById("desktop-lyrics-lock").label = lyricsWindowLocked ? "解除锁定桌面歌词" : "锁定桌面歌词";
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

function setTrayEnabled(enabled) {
  trayEnabled = Boolean(enabled);
  if (trayEnabled) createTray();
  else destroyTray();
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
  if (lyricsWindowCaptureMode) applyLyricsWindowCaptureMode(lyricsWindow);
  lyricsWindow.setIgnoreMouseEvents(lyricsWindowLocked);
  lyricsWindow.setAlwaysOnTop(true, "screen-saver");
  lyricsWindow.loadFile(path.join(__dirname, "lyrics.html"));
  lyricsWindow.webContents.on("did-finish-load", () => {
    lyricsWindowReady = true;
    keepLyricsWindowOnTop(lyricsWindow);
    lyricsWindow.webContents.send("lyrics-window:capture-mode", lyricsWindowCaptureMode);
    if (lastLyricsWindowPayload) lyricsWindow?.webContents.send("lyrics-window:line", { ...lastLyricsWindowPayload, restoring: true });
    lyricsWindow?.webContents.send("lyrics-window:lock-state", lyricsWindowLocked);
    updateLyricsWindowPointerTracking();
    if (lyricsWindowShowWhenReady && lyricsWindow && !lyricsWindow.isDestroyed()) {
      lyricsWindowShowWhenReady = false;
      lyricsWindow.showInactive();
      keepLyricsWindowOnTop(lyricsWindow);
    }
  });
  lyricsWindow.on("show", () => { keepLyricsWindowOnTop(lyricsWindow); updateLyricsWindowPointerTracking(); });
  lyricsWindow.on("hide", updateLyricsWindowPointerTracking);
  const syncAfterBoundsChange = () => {
    if (!lyricsWindowPointerBounds) return;
    lyricsWindowPointerBounds = lyricsWindow.getBounds();
    syncLyricsWindowPointer();
  };
  lyricsWindow.on("move", syncAfterBoundsChange);
  lyricsWindow.on("resize", syncAfterBoundsChange);
  lyricsWindow.on("close", (event) => {
    if (!lyricsWindowCaptureMode || isQuitting) return;
    event.preventDefault();
    setLyricsWindowVisible(false);
  });
  lyricsWindow.on("always-on-top-changed", (_event, isAlwaysOnTop) => {
    if (!isAlwaysOnTop) setTimeout(() => keepLyricsWindowOnTop(lyricsWindow), 0);
  });
  startLyricsWindowTopGuard();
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
    if (!isQuitting) refreshTrayMenu();
  });
  return lyricsWindow;
}

async function readPlaylistFile(playlistPath) {
  const playlist = path.extname(playlistPath).toLowerCase() === ".zpl"
    ? await parseZpl(playlistPath, toTrack) : await parseM3u(playlistPath, toTrack, AUDIO_EXTENSIONS);
  playlist.tracks = await mapFileBatch(playlist.tracks, async track => ({
    ...await toTrackWithFileTimes(track.path), playlists: track.playlists
  }));
  return playlist;
}

async function scanMusicFolder(folder, discoverPlaylists = false) {
  const audioFiles = [];
  const playlistFiles = [];
  const skippedDirectories = [];
  async function visit(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (directory === folder) throw error;
      skippedDirectories.push(directory);
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      const extension = path.extname(entry.name).toLowerCase();
      if (entry.isDirectory()) await visit(fullPath);
      else if (AUDIO_EXTENSIONS.has(extension)) audioFiles.push(fullPath);
      else if (discoverPlaylists && PLAYLIST_EXTENSIONS.has(extension)) playlistFiles.push(fullPath);
    }
  }
  await visit(folder);
  const tracks = await mapFileBatch(audioFiles, async filePath => ({
    ...await toTrackWithFileTimes(filePath), sourceDirectory: folder
  }));
  const playlists = [];
  for (const file of playlistFiles) {
    try { playlists.push(await readPlaylistFile(file)); }
    catch { /* One unreadable playlist must not discard the rest of the library. */ }
  }
  return { folder, tracks, playlists, skippedDirectories };
}

function toTrack(filePath) {
  const extension = path.extname(filePath);
  const fileName = path.basename(filePath, extension);
  const separatorIndex = fileName.indexOf(" - ");
  return {
    id: filePath,
    path: filePath,
    url: pathToFileURL(filePath).href,
    title: separatorIndex > 0 ? fileName.slice(separatorIndex + 3).trim() : fileName,
    artist: separatorIndex > 0 ? fileName.slice(0, separatorIndex).trim() : null,
    album: path.basename(path.dirname(filePath)),
    format: extension.slice(1).toUpperCase(),
    playlists: []
  };
}

async function toTrackWithFileTimes(filePath) {
  const track = toTrack(filePath);
  try {
    const stat = await fs.stat(filePath);
    track.createdAt = stat.birthtimeMs || stat.ctimeMs || stat.mtimeMs;
    track.modifiedAt = stat.mtimeMs;
    track.fileSize = stat.size;
  } catch {
    track.createdAt = Date.now();
  }
  return track;
}

async function mapFileBatch(items, read = toTrackWithFileTimes) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(16, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await read(items[index]);
    }
  }));
  return results;
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  // Start the default session early so Electron can prepare the first sandboxed renderer.
  const mediaProtocol = session.defaultSession.protocol;
  const userData = app.getPath("userData");
  const backgroundImages = createBackgroundImageStore(userData, nativeImage);
  queueExternalFiles(process.argv.slice(1));
  getMetadataCache().catch(() => {});
  // Retire credentials saved by the removed account-only lyrics provider.
  const retiredSettings = fs.rm(path.join(userData, "apple-music.json"), { force: true })
    .catch(error => console.warn("Retired lyrics settings cleanup failed", error.code));
  const [savedLyricsState, backgroundSettings] = await Promise.all([
    readSavedLyricsWindowState(), backgroundImages.get(), retiredSettings
  ]);
  lyricsWindowCaptureMode = savedLyricsState.captureMode === true;
  backgroundMaterialMode = backgroundSettings.material;
  registerLibraryTransfer({ ipcMain, dialog, getWindow: () => mainWindow, directory: userData, lyricSelections, nativeImage });
  const updateBackground = async operation => {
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
  mediaProtocol.handle("medo-media", async (request) => {
    try {
      const filePath = new URL(request.url).searchParams.get("path");
      if (!filePath) return new Response("Missing media path", { status: 400 });
      return await createMediaFileResponse(filePath, request.headers.get("range"));
    } catch {
      return new Response("Media file unavailable", { status: 404 });
    }
  });
  ipcMain.handle("app:get-info", () => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    installDirectory: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath()
  }));
  const openUpdateRelease = async (url) => {
    if (!/^https:\/\/github\.com\/Medo-bao\/MedoMusic\/releases\//i.test(String(url || ""))) return false;
    await shell.openExternal(url);
    return true;
  };
  ipcMain.handle("app:open-update-release", (_event, url) => openUpdateRelease(url));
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
      const latestVersion = String(release.tag_name || release.name || "").replace(/^v/i, "").trim();
      const parts = (version) => String(version).split(/[+-]/, 1)[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
      const current = parts(currentVersion);
      const latest = parts(latestVersion);
      let comparison = 0;
      for (let index = 0; index < Math.max(current.length, latest.length); index += 1) {
        const difference = (latest[index] || 0) - (current[index] || 0);
        if (difference !== 0) {
          comparison = difference;
          break;
        }
      }
      const isPrerelease = (version) => version.split("+", 1)[0].includes("-");
      const updateAvailable = comparison > 0 ||
        (comparison === 0 && isPrerelease(currentVersion) && !isPrerelease(latestVersion));
      const releaseUrl = String(release.html_url || "");
      if (updateAvailable && options?.automatic !== true) await openUpdateRelease(releaseUrl);
      return { currentVersion, latestVersion, updateAvailable, releaseUrl };
    } catch (error) {
      return { error: error?.name === "AbortError" ? "timeout" : "unavailable" };
    } finally {
      clearTimeout(timeout);
    }
  });

  ipcMain.handle("music:discover-default-library", async () => {
    const folder = app.getPath("music");
    try {
      return await scanMusicFolder(folder, true);
    } catch {
      return null;
    }
  });

  ipcMain.on("theme:set-titlebar", (_event, theme) => {
    nativeTheme.themeSource = ["system", "light", "dark"].includes(theme) ? theme : "system";
    mainWindow?.desktopMaterial?.update();
  });
  ipcMain.handle("window:get-material", (event) => BrowserWindow.fromWebContents(event.sender)?.desktopMaterial?.get() || "none");
  ipcMain.handle("window:set-scale", (event, value) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return window?.interfaceScaling?.set(value);
  });

  ipcMain.on("window:minimize", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    window?.minimize();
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
    setTrayEnabled(enabled);
  });

  ipcMain.on("app:set-global-shortcuts", (_event, settings) => {
    applyGlobalShortcutSettings(settings);
  });
  ipcMain.handle("app:check-global-shortcut", (_event, type, accelerator) => globalShortcuts.checkBinding(type, accelerator));
  ipcMain.handle("app:set-global-shortcut", (_event, type, accelerator) => globalShortcuts.setBinding(type, accelerator));

  ipcMain.on("music:cancel-lyrics", event => {
    lyricSearchRequests.get(event.sender.id)?.abort();
  });
  ipcMain.on("music:cancel-manual-lyrics", event => {
    const session = manualLyricSessions.get(event.sender.id);
    session?.controller?.abort();
    session?.candidates.clear();
  });
  ipcMain.handle("music:search-lyrics-candidates", (event, options) => runManualLyricRequest(event.sender, async (session, signal) => {
    session.candidates.clear();
    const publishMatch = (result, remembered = false) => {
      const provider = result.source.split("-")[0];
      const candidate = {
        key: `${remembered ? "remembered" : "auto"}:${provider}`, provider,
        title: result.match?.title || options.title, artist: result.match?.artist || options.artist || "",
        album: result.match?.album || options.album || "", duration: result.match?.duration || options.duration || 0
      };
      session.candidates.set(candidate.key, { candidate, result });
      return { candidates: [candidate], failedSources: [], preferredKey: candidate.key,
        provider: remembered ? provider : "auto", remembered };
    };
    if (options?.initial && typeof options.filePath === "string") {
      const selected = await lyricSelections.get(options.filePath);
      if (signal.aborted) return { cancelled: true };
      if (selected) return publishMatch(selected, true);
    }
    if (options?.provider === "auto") {
      const result = await searchOnlineLyrics({ ...options, mode: "auto", force: !options.initial }, { signal });
      if (signal.aborted || result.cancelled) return { cancelled: true };
      return result.text ? publishMatch(result) : { candidates: [], failedSources: [], error: result.error || null };
    }
    const result = await searchManualLyrics(options, { signal });
    if (signal.aborted) return { cancelled: true };
    result.candidates.forEach(candidate => session.candidates.set(candidate.key, { candidate, result: null }));
    return {
      candidates: result.candidates.map(({ key, provider, title, artist, album, duration }) => ({ key, provider, title, artist, album, duration })),
      failedSources: result.failedSources,
      titleOnlySources: result.titleOnlySources
    };
  }));
  ipcMain.handle("music:preview-lyrics-candidate", (event, key) => runManualLyricRequest(event.sender, async (session, signal) => {
    const entry = session.candidates.get(key);
    if (!entry) return { error: "not-found" };
    const result = entry.result || await readManualLyrics(entry.candidate, { signal });
    if (signal.aborted) return { cancelled: true };
    if (!result) return { error: "no-lyrics" };
    entry.result = result;
    return result;
  }));
  ipcMain.handle("music:apply-lyrics-candidate", async (event, options = {}) => {
    const entry = manualLyricSessions.get(event.sender.id)?.candidates.get(options.key);
    if (typeof options.filePath !== "string" || !options.filePath.trim() || !entry?.result) return { error: "not-found" };
    try {
      await lyricSelections.save(options.filePath, entry.result);
      return { ...entry.result, manual: true, retryAt: Number.MAX_SAFE_INTEGER };
    } catch { return { error: "storage" }; }
  });
  ipcMain.handle("music:clear-lyrics-selection", async (_event, filePath) => {
    if (typeof filePath !== "string" || !filePath.trim()) return { error: "invalid-file" };
    try { await lyricSelections.clear(filePath); return { ok: true }; }
    catch { return { error: "storage" }; }
  });
  ipcMain.handle("music:lyrics", async (event, rawOptions) => {
    const options = typeof rawOptions === "string" ? { filePath: rawOptions, mode: "auto" } : rawOptions || {};
    const { filePath } = options;
    if (typeof filePath !== "string") return { text: "", source: null };
    const senderId = event.sender.id;
    lyricSearchRequests.get(senderId)?.abort();
    const controller = new AbortController();
    lyricSearchRequests.set(senderId, controller);
    const cancel = () => controller.abort();
    event.sender.once("destroyed", cancel);
    try {
      const lrcPath = path.join(path.dirname(filePath), `${path.basename(filePath, path.extname(filePath))}.lrc`);
      const mode = options.mode || "auto";
      if (mode === "auto" && !options.force && !options.ignoreLocal) {
        const selected = await lyricSelections.get(filePath);
        if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
        if (selected) return selected;
      }
      const requireWordTiming = mode === "network" || options.requireWordTiming === true;
      const onlineProviders = resolveOnlineLyricProviders(mode, requireWordTiming);
      let embeddedText = "";
      let sidecarText = "";
      if (mode === "local" || (!options.force && !options.ignoreLocal)) {
        try {
          const { parseFile } = await import("music-metadata");
          const metadata = await parseFile(filePath, { duration: false, skipCovers: true });
          const lyrics = metadata.common.lyrics;
          embeddedText = Array.isArray(lyrics)
            ? lyrics.map(item => typeof item === "string" ? item : item?.text || "").filter(Boolean).join("\n")
            : typeof lyrics === "string" ? lyrics : "";
        } catch {}
        if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
        try { sidecarText = decodeTextBuffer(await fs.readFile(lrcPath)); } catch {}
      }
      if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
      const local = selectLocalLyrics(isUsableLyricText(embeddedText) ? embeddedText : "",
        isUsableLyricText(sidecarText) ? sidecarText : "");
      if (!onlineProviders.length || (local.text && (!requireWordTiming && mode === "auto" || hasNativeWordTiming(local.text)))) return local;
      const found = await searchOnlineLyrics({
        ...options,
        title: cleanLyricTag(options.title) || path.basename(filePath, path.extname(filePath))
      }, { signal: controller.signal });
      if (found.cancelled) return found;
      if (found.text && (options.force || options.ignoreLocal)) {
        const selected = await lyricSelections.get(filePath);
        if (controller.signal.aborted) return { text: "", source: null, cancelled: true };
        if (!requireWordTiming || !hasNativeWordTiming(selected?.text) || hasNativeWordTiming(found.text)) {
          await lyricSelections.clear(filePath);
        }
      }
      // Automatic word lookup upgrades local lyrics only when synchronization
      // improves. Keep the online retry deadline for a local fallback.
      if (local.text && lyricTimingQuality(local.text) >= lyricTimingQuality(found.text)) {
        return { ...local, retryAt: found.retryAt };
      }
      return found;
    } finally {
      controller.abort();
      event.sender.removeListener("destroyed", cancel);
      if (lyricSearchRequests.get(senderId) === controller) lyricSearchRequests.delete(senderId);
    }
  });

  ipcMain.handle("lyrics:translate", async (_event, options = {}) => {
    const lines = Array.isArray(options.lines)
      ? options.lines.map((line) => String(line || "").trim()).slice(0, 240)
      : [];
    if (!lines.length) return [];
    const cacheKey = String(options.cacheKey || JSON.stringify(lines));
    const cache = await getLyricTranslationCache();
    if (Array.isArray(cache[cacheKey]) && cache[cacheKey].length === lines.length) return cache[cacheKey];
    try {
      let translated = await getNeteaseLyricTranslation(options, lines);
      if (!translated?.some(Boolean)) {
        translated = [];
        for (let index = 0; index < lines.length; index += 24) {
          const chunk = lines.slice(index, index + 24);
          translated.push(...await translateLyricBlock(chunk));
        }
      }
      cache[cacheKey] = translated;
      scheduleLyricTranslationCacheWrite();
      return translated;
    } catch {
      return [];
    }
  });

  ipcMain.on("lyrics-window:toggle", (event) => {
    setLyricsWindowVisible(!lyricsWindowIsShown(), BrowserWindow.fromWebContents(event.sender));
  });

  ipcMain.on("tray:set-muted", (_event, muted) => {
    const next = Boolean(muted);
    if (next === trayMuted) return;
    trayMuted = next;
    refreshTrayMenu();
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
    setLyricsWindowLocked(Boolean(locked));
  });
  ipcMain.handle("lyrics-window:set-capture-mode", (_event, enabled) => setLyricsWindowCaptureMode(enabled === true));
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
    visible: lyricsWindowIsShown()
  }));

  ipcMain.on("lyrics-window:set-size", (_event, size) => {
    const value = Math.min(64, Math.max(16, Number(size) || 28));
    trayLyricsSize = value;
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
    const display = screen.getDisplayNearestPoint({ x: bounds.x + Math.round(bounds.width / 2), y: bounds.y + Math.round(bounds.height / 2) });
    const area = display.workArea;
    const x = Math.max(area.x, Math.min(area.x + area.width - bounds.width, bounds.x + dx));
    const y = Math.max(area.y, Math.min(area.y + area.height - bounds.height, bounds.y + dy));
    lyricsWindow.setPosition(x, y, false);
  });

  ipcMain.on("lyrics-window:command", (_event, command) => {
    if (command === "hide") {
      setLyricsWindowVisible(false);
      return;
    }
    if (["previous", "toggle-play", "next"].includes(command)) {
      mainWindow?.webContents.send("tray:command", { command });
    }
  });

  ipcMain.handle("track:properties", async (event, filePath) => {
    if (typeof filePath !== "string") return null;
    try {
      const stat = await fs.stat(filePath);
      return {
        name: path.basename(filePath),
        path: filePath,
        extension: path.extname(filePath).slice(1).toUpperCase(),
        size: stat.size,
        createdAt: stat.birthtime.toISOString(),
        modifiedAt: stat.mtime.toISOString()
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle("track:show-in-folder", async (_event, filePath) => {
    if (typeof filePath !== "string" || !filePath) return false;
    try {
      await fs.access(filePath);
      shell.showItemInFolder(filePath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle("music:metadata", async (_event, filePath) => {
    try {
      const stat = await fs.stat(filePath);
      const cache = await getMetadataCache();
      const cached = cache[filePath];
      const validCachedMetadata = cached?.mtimeMs === stat.mtimeMs && cached?.size === stat.size &&
        cached.coverVersion === METADATA_COVER_VERSION && cached.value && Object.hasOwn(cached.value, "albumArtist");
      if (validCachedMetadata) {
        try {
          if (cached.coverPath) await fs.access(cached.coverPath);
          delete cache[filePath];
          cache[filePath] = cached;
          scheduleMetadataCacheWrite();
          return cached.value;
        } catch {}
      }
      const { parseFile, selectCover } = await import("music-metadata");
      const metadata = await parseFile(filePath, {
        duration: true,
        skipCovers: false
      });
      let cover = null;
      let writtenCoverPath = null;
      try {
        const picture = selectCover(metadata.common.picture);
        const image = picture ? nativeImage.createFromBuffer(Buffer.from(picture.data)) : null;
        if (image && !image.isEmpty()) {
          const size = image.getSize();
          const resized = Math.max(size.width, size.height) > 800
            ? image.resize(size.width >= size.height
              ? { width: 800, quality: "best" }
              : { height: 800, quality: "best" })
            : image;
          const jpeg = resized.toJPEG(100);
          const cachedCoverPath = coverCachePath(filePath, stat);
          writtenCoverPath = cachedCoverPath;
          pendingCoverPaths.add(cachedCoverPath);
          await fs.mkdir(path.dirname(cachedCoverPath), { recursive: true });
          await fs.writeFile(cachedCoverPath, jpeg);
          cover = `medo-media://local/cover?path=${encodeURIComponent(cachedCoverPath)}`;
        }
      } catch {
        // Broken or unsupported embedded artwork must not discard valid audio metadata.
      }
      const value = {
        title: metadata.common.title || null,
        artist: metadata.common.artist || metadata.common.albumartist || null,
        album: metadata.common.album || null,
        albumArtist: metadata.common.albumartist?.trim() || (metadata.common.compilation ? "群星" : null),
        discNumber: metadata.common.disk?.no > 0 ? metadata.common.disk.no : null,
        trackNumber: metadata.common.track?.no > 0 ? metadata.common.track.no : null,
        duration: metadata.format.duration || null,
        bitrate: metadata.format.bitrate || null,
        sampleRate: metadata.format.sampleRate || null,
        bitsPerSample: metadata.format.bitsPerSample || null,
        cover
      };
      const cachedCoverPath = cover ? new URL(cover).searchParams.get("path") : null;
      delete cache[filePath];
      cache[filePath] = { mtimeMs: stat.mtimeMs, size: stat.size, coverVersion: METADATA_COVER_VERSION, coverPath: cachedCoverPath, value };
      if (writtenCoverPath) pendingCoverPaths.delete(writtenCoverPath);
      scheduleMetadataCacheWrite(true);
      return value;
    } catch {
      return null;
    }
  });

  ipcMain.handle("music:resolve-source", async (_event, filePath) => {
    if (typeof filePath !== "string" || !filePath) return null;
    try {
      await fs.access(filePath);
      return `medo-media://local/audio?path=${encodeURIComponent(path.resolve(filePath))}`;
    } catch {
      return null;
    }
  });

  ipcMain.handle("music:external-tracks", async (_event, filePaths = []) => {
    const validPaths = pathsFromArguments(filePaths, AUDIO_EXTENSIONS);
    const tracks = [];
    for (const filePath of validPaths) {
      try {
        await fs.access(filePath);
        tracks.push(await toTrackWithFileTimes(filePath));
      } catch {
        // Ignore paths that disappeared before the renderer handled them.
      }
    }
    return tracks;
  });

  ipcMain.handle("music:clear-metadata-cache", async () => {
    metadataCache = {};
    metadataCacheLoad = null;
    metadataCoverReferences.clear();
    metadataCacheDirty = false;
    clearTimeout(metadataCacheWriteTimer);
    try {
      await fs.rm(path.join(app.getPath("userData"), "metadata-cache.json"), { force: true });
    } catch {}
    try {
      await fs.rm(coverCacheDirectory(), { recursive: true, force: true });
    } catch {}
    return true;
  });

  ipcMain.handle("music:choose-files", async () => {
    const result = await dialog.showOpenDialog({
      title: "选择音乐",
      properties: ["openFile", "multiSelections"],
      filters: [{
        name: "音频文件",
        extensions: [...AUDIO_EXTENSIONS].map((item) => item.slice(1))
      }]
    });
    return result.canceled ? [] : mapFileBatch(result.filePaths);
  });

  ipcMain.handle("music:choose-folder", async () => {
    const result = await dialog.showOpenDialog({
      title: "选择音乐文件夹",
      properties: ["openDirectory"]
    });
    if (result.canceled) return null;
    return scanMusicFolder(result.filePaths[0]);
  });

  ipcMain.handle("music:scan-folder", async (_event, folder) => {
    if (typeof folder !== "string") return null;
    try {
      return await scanMusicFolder(folder);
    } catch {
      return null;
    }
  });

  ipcMain.on("music:set-watched-folders", (_event, folders) => {
    updateMusicFolderWatchers(Array.isArray(folders) ? folders : []);
  });

  ipcMain.handle("music:choose-playlist", async () => {
    const result = await dialog.showOpenDialog({
      title: "导入播放列表",
      properties: ["openFile"],
      filters: [{ name: "播放列表", extensions: ["zpl", "m3u8", "m3u"] }]
    });
    if (result.canceled) return null;
    return readPlaylistFile(result.filePaths[0]);
  });

  ipcMain.handle("music:choose-cover", async () => {
    const result = await dialog.showOpenDialog({
      title: "选择播放列表封面",
      properties: ["openFile"],
      filters: [{ name: "图片", extensions: ["jpg", "jpeg", "png", "webp", "bmp"] }]
    });
    if (result.canceled) return null;
    return pathToFileURL(result.filePaths[0]).href;
  });

  ipcMain.handle("music:load-playlist", async (_event, playlistPath) => {
    if (typeof playlistPath !== "string" || !PLAYLIST_EXTENSIONS.has(path.extname(playlistPath).toLowerCase())) {
      return null;
    }
    try {
      return await readPlaylistFile(playlistPath);
    } catch {
      return null;
    }
  });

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
  setTrayEnabled(false);
  restoreLyricsWindowVisibility(savedLyricsState.visible === true);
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
  closeMusicFolderWatchers();
  for (const pending of myFireflyPending.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error("app-quitting"));
  }
  myFireflyPending.clear();
  myFireflyExtension?.stop().catch(() => {});
  if (applicationInitialized) persistLyricsWindowState(lyricsWindowIsShown());
});
