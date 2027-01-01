// Renderer storage and unified SettingsStore. Loaded before renderer.js; persists
// large library & listening data via main-process file storage when running in
// Electron, with localStorage fallback for lightweight preferences and browser tests.

const FILE_BACKED_KEYS = new Set(Object.keys(window.MedoProfileRecords.files));

function hasProfileStore() {
  return typeof window.medo?.readProfileStore === "function" &&
    typeof window.medo?.writeProfileStore === "function" &&
    typeof window.medo?.writeProfileStoreSync === "function" &&
    typeof window.medo?.removeProfileStoreSync === "function";
}

// File snapshots and any pending localStorage edit share the same retry and
// backup path. Successful local writes remain solely in localStorage.
/** @type {Map<string, string | null>} */
const profileStoreCache = new Map();
const profileIssues = new Map();
/** @type {Map<string, Promise<boolean>>} */
const pendingProfileWrites = new Map();
const protectedKeys = new Set();
const profileNames = { "medo.tracks": "音乐库", "medo.listeningStats": "听歌统计", "medo.recent": "最近播放",
  "medo.playStats": "播放次数", "medo.playlists": "歌单", "medo.favorites": "喜欢的歌曲",
  "medo.musicFolders": "音乐文件夹", "medo.excludedLibraryPaths": "排除的路径",
  "medo.playbackQueue": "播放队列", "medo.playNextIds": "下一首播放",
  "medo.playbackState": "播放进度", "medo.navigation": "上次浏览位置",
  "medo.sound": "声音增强", "medo.soundPresets": "音效预设", "medo.soundCustom": "自定义音效",
  "medo.deletedSoundPresets": "已删除的音效预设", "medo.globalShortcutBindings": "全局快捷键",
  "medo.liquidGlass": "液态玻璃", "medo.textEnhancement": "智能文字增强",
  "medo.themePrimaryColor": "主题主色", "medo.themeSecondaryColor": "主题渐变色",
  "medo.desktopLyricPrimaryColor": "桌面歌词主色", "medo.desktopLyricSecondaryColor": "桌面歌词渐变色",
  "medo.inactiveLyricColor": "非播放歌词颜色", "medo.inactiveLyricMode": "非播放歌词配色模式" };
const libraryKeys = new Set(["medo.tracks", "medo.playlists", "medo.favorites", "medo.musicFolders",
  "medo.excludedLibraryPaths", "medo.playbackQueue", "medo.playNextIds", "medo.recent",
  "medo.playStats", "medo.playbackState", "medo.initialScanComplete", "medo.indexSchema"]);
function protectRecord(key, reason) {
  profileIssues.set(key, reason);
  if (reason === "damaged" || reason === "unreadable") protectedKeys.add(key);
}
function profileReadOnly(key) {
  return protectedKeys.has(key) || (protectedKeys.has("medo.tracks") && libraryKeys.has(key)) ||
    (key === "medo.sound" && (protectedKeys.has("medo.soundPresets") || protectedKeys.has("medo.deletedSoundPresets")));
}
let profileStoreInitialized = false;

function ensureProfileStoreReady() {
  if (profileStoreInitialized || !hasProfileStore()) return;
  profileStoreInitialized = true;
  let snapshot;
  try { snapshot = window.medo.readProfileStore(); }
  catch { snapshot = null; }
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
      if (!window.MedoProfileRecords.valid(key, JSON.parse(legacy))) throw new Error("bad-profile");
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
  if (FILE_BACKED_KEYS.has(key) && hasProfileStore()) ensureProfileStoreReady();
  // A cached null explicitly represents an absent key during recovery.
  if (profileStoreCache.has(key)) return profileStoreCache.get(key) ?? null;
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
    const text = readStoredValue(key);
    if (text === null) return fallback;
    const value = JSON.parse(text);
    // Files and migrated records have already passed the same check.
    if ((!FILE_BACKED_KEYS.has(key) || !profileStoreInitialized) &&
        !window.MedoProfileRecords.valid(key, value)) throw new Error("bad-profile");
    return value ?? fallback;
  } catch {
    if (Object.hasOwn(profileNames, key)) protectRecord(key, "damaged");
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
    if (!sync && profileStoreCache.get(key) === text && (pendingProfileWrites.has(key) || profileIssues.get(key) !== "failed")) return true;
    if (sync) {
      const ok = window.medo.writeProfileStoreSync(key, text);
      if (!ok) return false;
      profileStoreCache.set(key, text);
      pendingProfileWrites.delete(key);
      reportProfileWrite(key, true);
      try { localStorage.removeItem(key); } catch {}
      return true;
    }
    // A newer edit, a sync retry or a restore supersedes this acknowledgement.
    const task = Promise.resolve(window.medo.writeProfileStore(key, text));
    pendingProfileWrites.set(key, task);
    profileStoreCache.set(key, text);
    task.catch(() => false).then(saved => {
      if (pendingProfileWrites.get(key) !== task) return;
      pendingProfileWrites.delete(key);
      reportProfileWrite(key, saved);
    });
    return true;
  }
  try {
    if (localStorage.getItem(key) !== text) localStorage.setItem(key, text);
  } catch {
    // Explicit transactions handle failure themselves and may roll back.
    if (!sync && !restoring) {
      profileStoreCache.set(key, text);
      reportProfileWrite(key, false);
    }
    return false;
  }
  if (profileStoreCache.delete(key)) reportProfileWrite(key, true);
  return true;
}

/**
 * @param {string} key
 * @param {boolean} [restoring]
 * @returns {boolean}
 */
function removeStoredValue(key, restoring = false) {
  if (!restoring && profileReadOnly(key)) return false;
  if (restoring && protectedKeys.has(key)) {
    const legacy = localStorage.getItem(key);
    if (legacy !== null) localStorage.setItem("damaged." + Date.now() + "." + key, legacy);
  }
  if (FILE_BACKED_KEYS.has(key) && hasProfileStore()) {
    ensureProfileStoreReady();
    if (!profileStoreInitialized) return false;
    const ok = window.medo.removeProfileStoreSync(key, restoring);
    if (!ok) return false;
    pendingProfileWrites.delete(key);
    profileStoreCache.set(key, null);
    try { localStorage.removeItem(key); } catch {}
  } else {
    try { localStorage.removeItem(key); }
    catch {
      if (!restoring) {
        // A reset is an edit too. Keep it distinct from a missing retry.
        profileStoreCache.set(key, null);
        reportProfileWrite(key, false);
      }
      return false;
    }
    if (profileStoreCache.delete(key)) reportProfileWrite(key, true);
  }
  if (restoring) {
    protectedKeys.delete(key);
    profileIssues.delete(key);
  }
  return true;
}

function retryProfileWrite(key) {
  if (profileIssues.get(key) !== "failed") return false;
  const text = profileStoreCache.get(key);
  if (text === null) return removeStoredValue(key);
  return typeof text === "string" && writeStoredValue(key, text, { sync: true });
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
    return raw === "true" ? true : raw === "false" ? false : fallback;
  },
  setBool(key, value) {
    return writeStoredValue(key, String(Boolean(value)));
  },
  getNumber(key, fallback, bounds = null) {
    const raw = SettingsStore.get(key);
    const parsed = raw?.trim() ? Number(raw) : NaN;
    let value = Number.isFinite(parsed) ? parsed : fallback;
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

function reportProfileWrite(key, saved) {
  const failed = profileIssues.get(key) === "failed";
  if (saved) {
    if (failed) profileIssues.delete(key);
    else if (key !== "medo.listeningStats") return;
  } else {
    if (failed || profileReadOnly(key)) return;
    profileIssues.set(key, "failed");
  }
  AppEvents.emit("profile:write", key, saved);
}

/**
 * @returns {Record<string, string>}
 */
function snapshotStoredValues() {
  ensureProfileStoreReady();
  const entries = Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith("medo."))
    .map(key => [key, localStorage.getItem(key)]));
  for (const [key, value] of profileStoreCache) {
    if (value === null) delete entries[key];
    else entries[key] = value;
  }
  return entries;
}

function flushFileBackedStorage() {
  if (hasProfileStore()) window.medo.flushProfileStoreSync?.();
}

// Apply a confirmed restore before the player reads any persisted library settings.
function applyPendingBackup() {
  const pending = window.medo?.pendingBackup?.();
  if (!pending) return null;
  const replace = values => {
    for (const key of Object.keys(values)) {
      if (!removeStoredValue(key, true)) throw new Error("storage-remove-failed");
    }
    for (const [key, value] of Object.entries(values)) {
      if (value !== null && !writeStoredValue(key, value, { sync: true, restoring: true })) {
        throw new Error("storage-write-failed");
      }
    }
  };
  try {
    replace(pending.storage);
    if (window.medo.finishBackup(pending.token, true)) return "restored";
  } catch { /* Restore the previous dataset if the profile cannot accept the backup. */ }
  try {
    replace(pending.previous);
    if (window.medo.finishBackup(pending.token, false)) return "reverted";
  } catch { /* Keep the transaction available if the profile is still unwritable. */ }
  // Both writes were interrupted. Use the last complete view in memory
  // and leave the journal intact for a fresh attempt on the next launch.
  for (const [key, value] of Object.entries(pending.previous)) {
    profileStoreCache.set(key, value);
    protectedKeys.add(key);
  }
  profileIssues.set("medo.tracks", "restore");
  return "pending";
}

const backupApplied = applyPendingBackup();
