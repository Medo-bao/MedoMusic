// Renderer storage and unified SettingsStore. Loaded before renderer.js; persists
// large library & listening data via main-process file storage when running in
// Electron, with localStorage fallback for lightweight preferences and browser tests.

const FILE_BACKED_KEYS = new Set([
  "medo.tracks",
  "medo.listeningStats",
  "medo.recent",
  "medo.playStats"
]);

function hasProfileStore() {
  return typeof window.medo?.readProfileStore === "function" &&
    typeof window.medo?.writeProfileStore === "function" &&
    typeof window.medo?.writeProfileStoreSync === "function" &&
    typeof window.medo?.removeProfileStoreSync === "function";
}

/** @type {Map<string, string | null>} */
const profileStoreCache = new Map();
const profileIssues = new Map();
const protectedKeys = new Set();
const libraryKeys = new Set(["medo.tracks", "medo.playlists", "medo.favorites", "medo.musicFolders",
  "medo.excludedLibraryPaths", "medo.playbackQueue", "medo.playNextIds", "medo.recent",
  "medo.playStats", "medo.playbackState", "medo.initialScanComplete", "medo.indexSchema"]);
function protectRecord(key, reason) {
  profileIssues.set(key, reason);
  if (reason === "damaged" || reason === "unreadable") protectedKeys.add(key);
}
function profileReadOnly(key) {
  return protectedKeys.has(key) || (protectedKeys.has("medo.tracks") && libraryKeys.has(key));
}
let profileStoreInitialized = false;

function ensureProfileStoreReady() {
  if (profileStoreInitialized || !hasProfileStore()) return;
  profileStoreInitialized = true;
  const snapshot = window.medo.readProfileStore();
  if (!snapshot) {
    profileStoreInitialized = false;
    for (const key of FILE_BACKED_KEYS) protectRecord(key, "unreadable");
    return;
  }
  if (snapshot.__issues) {
    for (const [key, reason] of Object.entries(JSON.parse(snapshot.__issues))) protectRecord(key, reason);
  }
  for (const key of FILE_BACKED_KEYS) {
    profileStoreCache.set(key, typeof snapshot[key] === "string" ? snapshot[key] : null);
  }
  // An existing profile wins even if a previous migration left localStorage behind.
  for (const key of FILE_BACKED_KEYS) {
    if (protectedKeys.has(key)) continue;
    let legacy = null;
    try { legacy = localStorage.getItem(key); } catch {}
    if (legacy === null) continue;
    const current = profileStoreCache.get(key);
    if (current !== null) {
      if (current === legacy) {
        try { localStorage.removeItem(key); } catch {}
      }
      continue;
    }
    try {
      const value = JSON.parse(legacy);
      const list = key === "medo.tracks" || key === "medo.recent";
      if (!value || typeof value !== "object" || Array.isArray(value) !== list ||
          (key === "medo.tracks" && value.some(t => !t || typeof t.id !== "string")) ||
          (key === "medo.recent" && value.some(id => typeof id !== "string"))) throw new Error("bad-profile");
    } catch {
      protectRecord(key, "damaged");
      continue;
    }
    if (window.medo.writeProfileStoreSync(key, legacy)) {
      profileStoreCache.set(key, legacy);
      try { localStorage.removeItem(key); } catch {}
    } else {
      profileStoreCache.set(key, legacy);
      protectRecord(key, "unreadable");
    }
  }
}

ensureProfileStoreReady();

/**
 * @param {string} key
 * @returns {string | null}
 */
function readStoredValue(key) {
  if (FILE_BACKED_KEYS.has(key) && hasProfileStore()) {
    ensureProfileStoreReady();
    if (!profileStoreInitialized) return localStorage.getItem(key);
    return profileStoreCache.get(key) ?? null;
  }
  return localStorage.getItem(key);
}

/**
 * @template T
 * @param {string} key
 * @param {T} fallback
 * @returns {T}
 */
function loadJson(key, fallback) {
  try {
    const value = JSON.parse(readStoredValue(key)) ?? fallback;
    if (key === "medo.playlists" && (!Array.isArray(value) ||
        value.some(list => typeof list?.name !== "string"))) throw new Error("bad-playlists");
    return value;
  } catch {
    if (FILE_BACKED_KEYS.has(key) || key === "medo.playlists") protectRecord(key, "damaged");
    return fallback;
  }
}

/**
 * @param {string} key
 * @param {unknown} value
 * @param {{ sync?: boolean, restoring?: boolean }} [options]
 * @returns {boolean}
 */
function writeStoredValue(key, value, { sync = false, restoring = false } = {}) {
  if (!restoring && profileReadOnly(key)) return false;
  const text = String(value);
  if (FILE_BACKED_KEYS.has(key) && hasProfileStore()) {
    ensureProfileStoreReady();
    if (!profileStoreInitialized) return false;
    if (profileStoreCache.get(key) === text && !sync) return true;
    if (sync) {
      const ok = window.medo.writeProfileStoreSync(key, text);
      if (!ok) return false;
      profileStoreCache.set(key, text);
      try { localStorage.removeItem(key); } catch {}
      return true;
    }
    profileStoreCache.set(key, text);
    window.medo.writeProfileStore(key, text);
    return true;
  }
  if (localStorage.getItem(key) !== text) localStorage.setItem(key, text);
  return true;
}

/**
 * @param {string} key
 * @param {boolean} [restoring]
 * @returns {boolean}
 */
function removeStoredValue(key, restoring = false) {
  if (!restoring && profileReadOnly(key)) return false;
  if (FILE_BACKED_KEYS.has(key) && hasProfileStore()) {
    ensureProfileStoreReady();
    if (!profileStoreInitialized) return false;
    const ok = window.medo.removeProfileStoreSync(key, restoring);
    if (!ok) return false;
    profileStoreCache.set(key, null);
    if (restoring && protectedKeys.has(key)) {
      const legacy = localStorage.getItem(key);
      if (legacy !== null) localStorage.setItem("damaged." + Date.now() + "." + key, legacy);
      protectedKeys.delete(key);
      profileIssues.delete(key);
    }
    try { localStorage.removeItem(key); } catch {}
    return true;
  }
  localStorage.removeItem(key);
  return true;
}

/** @type {SettingsStoreApi} */
const SettingsStore = {
  get(key, fallback = null) {
    try {
      const value = readStoredValue(key);
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  },
  set(key, value, options) {
    return writeStoredValue(key, value, options);
  },
  remove(key) {
    return removeStoredValue(key);
  },
  getBool(key, fallback = false) {
    const raw = SettingsStore.get(key, null);
    if (raw === null) return fallback;
    return raw === "true";
  },
  setBool(key, value) {
    return writeStoredValue(key, String(Boolean(value)));
  },
  getNumber(key, fallback, bounds = null) {
    const raw = Number(SettingsStore.get(key, null));
    let value = Number.isFinite(raw) && raw !== 0 ? raw : fallback;
    if (bounds) {
      if (typeof bounds.min === "number") value = Math.max(bounds.min, value);
      if (typeof bounds.max === "number") value = Math.min(bounds.max, value);
    }
    return value;
  },
  getJson(key, fallback) {
    return loadJson(key, fallback);
  },
  setJson(key, value, options) {
    return writeStoredValue(key, JSON.stringify(value), options);
  }
};

window.SettingsStore = SettingsStore;

function showProfileIssues() {
  if (!profileIssues.size) return;
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById("profile-warning"));
  const names = { "medo.tracks": "音乐库", "medo.listeningStats": "听歌统计", "medo.recent": "最近播放",
    "medo.playStats": "播放次数", "medo.playlists": "歌单" };
  const messages = {
    recovered: "已从本地备份恢复，请核对最近的更改。",
    damaged: "记录损坏，原件已保留。已暂停相关写入，请导入备份或退出后修复原件。",
    unreadable: "资料无法读写，已暂停保存。请检查目录权限和可用空间，再重新启动。",
    backup: "自动备份失败，请检查目录权限和可用空间。",
    failed: "保存失败，请检查磁盘空间和目录权限。"
  };
  document.getElementById("profile-message").textContent = Array.from(profileIssues,
    ([key, issue]) => names[key] + " · " + messages[issue]).join("\n");
  if (!dialog.open) dialog.showModal();
  document.getElementById("profile-folder").onclick = () => window.medo.openProfileFolder();
  document.getElementById("profile-close").onclick = () => dialog.close();
  document.getElementById("profile-import").onclick = () => {
    dialog.close();
    document.getElementById("backup-import").click();
  };
}
if (typeof document !== "undefined") {
  window.addEventListener("load", showProfileIssues, { once: true });
  window.medo?.onProfileWriteFailed?.(key => {
    if (profileIssues.get(key) === "failed") return;
    profileIssues.set(key, "failed");
    showProfileIssues();
  });
}

/**
 * @returns {Record<string, string>}
 */
function exportFileBackedStorage() {
  if (!hasProfileStore()) return {};
  ensureProfileStoreReady();
  /** @type {Record<string, string>} */
  const entries = {};
  for (const key of FILE_BACKED_KEYS) {
    const value = profileStoreCache.get(key);
    if (typeof value === "string") entries[key] = value;
  }
  return entries;
}

function flushFileBackedStorage() {
  if (hasProfileStore()) window.medo.flushProfileStoreSync?.();
}

const persistedSections = ["tracks", "playlists", "folders", "favorites", "recent", "queue", "settings", "playback"];
const pendingPersistSections = new Set();

/** @param {string[]} sections */
function markPendingSections(sections) {
  for (const section of sections) {
    pendingPersistSections.add(section);
    if (AppState.currentView === "player" && section !== "playback") AppState.underlayDirty = true;
  }
}

/** @param {string | string[] | Event} [sections] */
function persist(sections = persistedSections) {
  // beforeunload supplies an Event; a plain persist() remains a complete flush.
  const unloading = typeof Event !== "undefined" && sections instanceof Event;
  const sectionList = Array.isArray(sections)
    ? sections
    : (typeof sections === "string" ? [sections] : persistedSections);
  markPendingSections(sectionList);
  clearTimeout(AppState.persistTimer);
  AppState.persistTimer = null;
  persistNavigation();
  const changed = pendingPersistSections;
  if (changed.has("tracks")) {
    const storedTracks = AppState.tracks.filter(track => !track.transient).map(({ transient: _transient, ...track }) => track);
    writeStoredValue("medo.tracks", JSON.stringify(storedTracks));
    writeStoredValue("medo.excludedLibraryPaths", JSON.stringify([...AppState.excludedLibraryPaths]));
  }
  if (changed.has("playlists")) writeStoredValue("medo.playlists", JSON.stringify(AppState.playlists));
  if (changed.has("folders")) writeStoredValue("medo.musicFolders", JSON.stringify(AppState.musicFolders));
  if (changed.has("favorites")) {
    writeStoredValue("medo.favorites", JSON.stringify([...AppState.favorites]));
    writeStoredValue("medo.manualFavoriteOrder", String(AppState.manualFavoriteOrder));
  }
  if (changed.has("recent")) {
    writeStoredValue("medo.recent", JSON.stringify(AppState.recent));
    writeStoredValue("medo.playStats", JSON.stringify(AppState.playStats));
  }
  if (changed.has("queue") || changed.has("tracks")) {
    const persistentTrackIds = new Set(AppState.tracks.filter(track => !track.transient).map(track => track.id));
    writeStoredValue("medo.playbackQueue", JSON.stringify(AppState.playbackQueueIds.filter(id => persistentTrackIds.has(id))));
    writeStoredValue("medo.playNextIds", JSON.stringify(AppState.playNextIds.filter(id => persistentTrackIds.has(id))));
  }
  if (changed.has("settings")) {
    writeStoredValue("medo.theme", AppState.theme);
    writeStoredValue("medo.displayMode", AppState.displayMode);
    writeStoredValue("medo.librarySort", AppState.librarySort);
    writeStoredValue("medo.recentSortByPlays", String(AppState.recentSortByPlays));
    writeStoredValue("medo.sidebarCollapsed", String(AppState.sidebarCollapsed));
    writeStoredValue("medo.playMode", AppState.playMode);
  }
  if (changed.has("playback")) persistPlaybackState();
  changed.clear();
  if (unloading) flushFileBackedStorage();
}

function persistPlaybackState() {
  persistListeningTime();
  const currentTrack = AppState.tracks[AppState.currentIndex];
  const shouldPersistTrack = Boolean(currentTrack && !currentTrack.transient);
  writeStoredValue("medo.playbackState", JSON.stringify({
    trackId: shouldPersistTrack ? currentTrack.id : null,
    currentTime: shouldPersistTrack ? (Number(AppState.audio.currentTime) || 0) : 0,
    playing: Boolean(shouldPersistTrack && AppState.audio.src && !AppState.audio.paused && !AppState.playbackPausePending),
    volume: AppState.desiredVolume,
    muted: AppState.playbackMuted
  }));
}

function persistListeningTime() {
  AppEvents.emit("listening:accumulate");
  return storeListeningDays(AppState.listeningDailyMs);
}

/**
 * @param {Record<string, number>} days
 * @returns {boolean}
 */
function storeListeningDays(days) {
  if (profileReadOnly("medo.listeningStats")) return false;
  try {
    const saved = writeStoredValue("medo.listeningStats", JSON.stringify({ dailyMs: days }), { sync: true });
    if (!saved) throw new Error("listening-stats-write-failed");
    AppState.listeningStatsSaveFailed = false;
    return true;
  } catch {
    if (!AppState.listeningStatsSaveFailed) AppEvents.emit("feedback:show", "听歌统计保存失败，请检查可用存储空间");
    AppState.listeningStatsSaveFailed = true;
    return false;
  }
}

/** @param {string | string[]} [sections] */
function schedulePersist(sections = persistedSections) {
  const sectionList = typeof sections === "string" ? [sections] : sections;
  markPendingSections(sectionList);
  clearTimeout(AppState.persistTimer);
  AppState.persistTimer = setTimeout(() => persist([]), 300);
}

function persistNavigation() {
  writeStoredValue("medo.navigation", JSON.stringify({
    view: AppState.currentView === "player" ? AppState.viewBeforePlayer : AppState.currentView,
    playlist: AppState.currentPlaylist,
    sort: AppState.currentSort,
    collection: AppState.currentCollection
  }));
}

function restoreNavigation() {
  const saved = loadJson("medo.navigation", null);
  if (!saved || !["library", "recent", "favorites", "playlists", "now", "settings"].includes(saved.view)) return;
  AppState.currentView = saved.view;
  AppState.currentSort = ["songs", "albums", "artists"].includes(saved.sort) ? saved.sort : "songs";
  AppState.currentPlaylist = AppState.playlists.some(playlist => playlist.name === saved.playlist) ? saved.playlist : null;
  AppState.currentCollection = saved.collection && ["albums", "artists"].includes(saved.collection.type) &&
    typeof saved.collection.name === "string" ? saved.collection : null;
  if (saved.playlist && !AppState.currentPlaylist) {
    AppState.currentView = "library";
    AppState.currentCollection = null;
  }
  AppState.viewBeforePlayer = AppState.currentView;
  AppEvents.emit("nav:active", AppState.currentPlaylist ? null : document.querySelector(`.nav-item[data-view="${AppState.currentView}"]`));
  document.querySelectorAll(".pivot").forEach(button => button.classList.toggle("active", /** @type {HTMLElement} */ (button).dataset.sort === AppState.currentSort));
}
