const { contextBridge, ipcRenderer } = require("electron");
const pendingOpenFiles = [];
const openFileListeners = new Set();
let lyricSequence = 0;
let translationSequence = 0;

ipcRenderer.on("app:open-files", (_event, filePaths) => {
  if (openFileListeners.size) {
    openFileListeners.forEach((callback) => callback(filePaths));
  } else {
    pendingOpenFiles.push(filePaths);
  }
});

contextBridge.exposeInMainWorld("medo", {
  automation: process.argv.some(arg => arg.startsWith("--remote-debugging-")),
  soundWorkletUrl: "medo-media://local/worklet/sound-worklet-entry.mjs",
  chooseFiles: () => ipcRenderer.invoke("music:choose-files"),
  chooseFolder: () => ipcRenderer.invoke("music:choose-folder"),
  scanFolder: (folder) => ipcRenderer.invoke("music:scan-folder", folder),
  setWatchedMusicFolders: (folders) => ipcRenderer.send("music:set-watched-folders", folders),
  onLibraryFolderChanged: (callback) => {
    const listener = (_event, folder) => callback(folder);
    ipcRenderer.on("music:library-folder-changed", listener);
    return () => ipcRenderer.removeListener("music:library-folder-changed", listener);
  },
  discoverDefaultLibrary: () => ipcRenderer.invoke("music:discover-default-library"),
  choosePlaylist: () => ipcRenderer.invoke("music:choose-playlist"),
  exportPlaylist: (name, tracks) => ipcRenderer.invoke("transfer:playlist", name, tracks),
  exportBackup: values => ipcRenderer.invoke("transfer:export", values),
  openBackup: () => ipcRenderer.invoke("transfer:open"),
  mapBackupFolder: (token, root, options) => ipcRenderer.invoke("transfer:folder", token, root, options),
  restoreBackup: (token, previous) => ipcRenderer.invoke("transfer:restore", token, previous),
  cancelBackup: token => ipcRenderer.send("transfer:cancel", token),
  pendingBackup: () => ipcRenderer.sendSync("transfer:pending"),
  finishBackup: (token, applied) => ipcRenderer.sendSync("transfer:finish", token, applied),
  readProfileStore: () => ipcRenderer.sendSync("profile-store:read-all"),
  writeProfileStore: (key, value) => ipcRenderer.send("profile-store:write", key, value),
  writeProfileStoreSync: (key, value) => ipcRenderer.sendSync("profile-store:write-sync", key, value),
  removeProfileStoreSync: (key, restoring = false) => ipcRenderer.sendSync("profile-store:remove-sync", key, restoring),
  openProfileFolder: () => ipcRenderer.send("profile-store:open"),
  onProfileWriteFailed: callback => ipcRenderer.on("profile-store:failed", (_event, key) => callback(key)),
  flushProfileStoreSync: () => ipcRenderer.sendSync("profile-store:flush-sync"),
  chooseCover: () => ipcRenderer.invoke("music:choose-cover"),
  getBackgroundImageSettings: () => ipcRenderer.invoke("background-image:get"),
  chooseBackgroundImage: () => ipcRenderer.invoke("background-image:choose"),
  applyBackgroundImage: (values) => ipcRenderer.invoke("background-image:apply", values),
  setBackgroundImageSettings: (values) => ipcRenderer.invoke("background-image:update", values),
  resetBackgroundImage: () => ipcRenderer.invoke("background-image:reset"),
  loadPlaylist: (playlistPath) => ipcRenderer.invoke("music:load-playlist", playlistPath),
  readMetadata: (filePath) => ipcRenderer.invoke("music:metadata", filePath),
  clearMetadataCache: () => ipcRenderer.invoke("music:clear-metadata-cache"),
  resolveMediaSource: (filePath) => ipcRenderer.invoke("music:resolve-source", filePath),
  getExternalTracks: (filePaths) => ipcRenderer.invoke("music:external-tracks", filePaths),
  readLyrics: async (options, onLocal) => {
    if (!onLocal) return ipcRenderer.invoke("music:lyrics", options);
    const id = ++lyricSequence;
    const preview = (_event, requestId, lyrics) => {
      if (requestId === id) onLocal(lyrics);
    };
    ipcRenderer.on("music:local-lyrics", preview);
    try { return await ipcRenderer.invoke("music:lyrics", options, id); }
    finally { ipcRenderer.removeListener("music:local-lyrics", preview); }
  },
  cancelLyrics: () => ipcRenderer.send("music:cancel-lyrics"),
  searchLyricsCandidates: (options) => ipcRenderer.invoke("music:search-lyrics-candidates", options),
  previewLyricsCandidate: (key) => ipcRenderer.invoke("music:preview-lyrics-candidate", key),
  applyLyricsCandidate: (options) => ipcRenderer.invoke("music:apply-lyrics-candidate", options),
  clearLyricsSelection: (filePath) => ipcRenderer.invoke("music:clear-lyrics-selection", filePath),
  cancelManualLyrics: () => ipcRenderer.send("music:cancel-manual-lyrics"),
  openGitHub: () => ipcRenderer.invoke("app:open-github"),
  translateLyrics: async (options, onProgress) => {
    const id = ++translationSequence;
    const progress = (_event, requestId, values) => {
      if (requestId === id) onProgress(values);
    };
    if (onProgress) ipcRenderer.on("lyrics:translation-progress", progress);
    try { return await ipcRenderer.invoke("lyrics:translate", options, id); }
    finally { if (onProgress) ipcRenderer.removeListener("lyrics:translation-progress", progress); }
  },
  cancelLyricTranslation: () => ipcRenderer.send("lyrics:cancel-translation"),
  showTrackProperties: (filePath) => ipcRenderer.invoke("track:properties", filePath),
  showTrackInFolder: (filePath) => ipcRenderer.invoke("track:show-in-folder", filePath),
  toggleLyricsWindow: () => ipcRenderer.send("lyrics-window:toggle"),
  updateLyricsWindow: (payload) => ipcRenderer.send("lyrics-window:update", payload),
  lockLyricsWindow: (locked = true) => ipcRenderer.send("lyrics-window:set-locked", Boolean(locked)),
  setLyricsWindowCaptureMode: (enabled) => ipcRenderer.invoke("lyrics-window:set-capture-mode", enabled),
  resetLyricsWindowPosition: () => ipcRenderer.send("lyrics-window:reset-position"),
  getLyricsWindowState: () => ipcRenderer.invoke("lyrics-window:get-state"),
  sendLyricsWindowCommand: (command) => ipcRenderer.send("lyrics-window:command", command),
  setLyricsWindowSize: (size) => ipcRenderer.send("lyrics-window:set-size", size),
  fitLyricsWindowHeight: (height) => ipcRenderer.send("lyrics-window:fit-height", height),
  fitLyricsWindowWidth: (width) => ipcRenderer.send("lyrics-window:fit-width", width),
  setTrayMuted: (muted) => ipcRenderer.send("tray:set-muted", Boolean(muted)),
  moveLyricsWindow: (delta) => ipcRenderer.send("lyrics-window:move", delta),
  onLyricsWindowLine: (callback) => ipcRenderer.on("lyrics-window:line", (_event, payload) => callback(payload)),
  onLyricsWindowLockState: (callback) => ipcRenderer.on("lyrics-window:lock-state", (_event, locked) => callback(locked)),
  onLyricsWindowCaptureMode: (callback) => ipcRenderer.on("lyrics-window:capture-mode", (_event, enabled) => callback(enabled)),
  onLyricsWindowPointerInside: (callback) => ipcRenderer.on("lyrics-window:pointer-inside", (_event, inside) => callback(inside)),
  onLyricsWindowSize: (callback) => ipcRenderer.on("lyrics-window:size", (_event, size) => callback(size)),
  onLyricsWindowVisibility: (callback) => ipcRenderer.on("lyrics-window:visibility", (_event, visible) => callback(visible)),
  onOpenFiles: (callback) => {
    openFileListeners.add(callback);
    pendingOpenFiles.splice(0).forEach((filePaths) => callback(filePaths));
    return () => openFileListeners.delete(callback);
  },
  setTitleBarTheme: (theme) => ipcRenderer.send("theme:set-titlebar", theme),
  getWindowMaterial: () => ipcRenderer.invoke("window:get-material"),
  onWindowMaterial: (callback) => ipcRenderer.on("window:material", (_event, material) => callback(material)),
  minimizeWindow: () => ipcRenderer.send("window:minimize"),
  setWindowScale: (value) => ipcRenderer.invoke("window:set-scale", value),
  onWindowScale: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("window:scale", listener);
    return () => ipcRenderer.removeListener("window:scale", listener);
  },
  onWindowVisibility: (callback) => {
    const listener = (_event, visible) => callback(visible);
    ipcRenderer.on("window:visibility", listener);
    return () => ipcRenderer.removeListener("window:visibility", listener);
  },
  toggleMaximizeWindow: () => ipcRenderer.send("window:toggle-maximize"),
  onWindowMaximized: (callback) => {
    const listener = (_event, maximized) => callback(maximized);
    ipcRenderer.on("window:maximized", listener);
    return () => ipcRenderer.removeListener("window:maximized", listener);
  },
  closeWindow: () => ipcRenderer.send("window:close"),
  getSleepTimer: () => ipcRenderer.invoke("app:sleep-timer:get"),
  startSleepTimer: (minutes) => ipcRenderer.invoke("app:sleep-timer:start", minutes),
  cancelSleepTimer: () => ipcRenderer.invoke("app:sleep-timer:cancel"),
  onSleepTimer: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("app:sleep-timer", listener);
    return () => ipcRenderer.removeListener("app:sleep-timer", listener);
  },
  setCloseBehavior: (value) => ipcRenderer.send("app:set-close-behavior", value),
  setTrayEnabled: (enabled) => ipcRenderer.send("app:set-tray-enabled", Boolean(enabled)),
  setGlobalShortcuts: (settings) => ipcRenderer.send("app:set-global-shortcuts", settings),
  checkGlobalShortcut: (type, accelerator) => ipcRenderer.invoke("app:check-global-shortcut", type, accelerator),
  setGlobalShortcut: (type, accelerator) => ipcRenderer.invoke("app:set-global-shortcut", type, accelerator),
  onGlobalShortcutStatus: (callback) => {
    const listener = (_event, states) => callback(states);
    ipcRenderer.on("app:global-shortcuts-status", listener);
    return () => ipcRenderer.removeListener("app:global-shortcuts-status", listener);
  },
  onTrayCommand: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("tray:command", listener);
    return () => ipcRenderer.removeListener("tray:command", listener);
  },
  getAppInfo: () => ipcRenderer.invoke("app:get-info"),
  checkForUpdates: (options) => ipcRenderer.invoke("app:check-update", options),
  openUpdateRelease: (url) => ipcRenderer.invoke("app:open-update-release", url),
  onMyFireflyCommand: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("myfirefly-extension:command", listener);
    return () => ipcRenderer.removeListener("myfirefly-extension:command", listener);
  },
  respondToMyFirefly: (payload) => ipcRenderer.send("myfirefly-extension:response", payload)
});
