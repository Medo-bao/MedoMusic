const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { writeAtomic, writeAtomicSync } = require("./atomic-file");

const STORAGE_FILES = Object.freeze({
  "medo.tracks": "tracks.json",
  "medo.listeningStats": "listening-stats.json",
  "medo.recent": "recent.json",
  "medo.playStats": "play-stats.json"
});

// Validate both the live file and its fallback. Valid JSON of the wrong
// shape is just as dangerous as truncated JSON during the next full save.
function validRecord(key, text) {
  const record = x => x && typeof x === "object" && !Array.isArray(x);
  const counts = x => record(x) && Object.values(x).every(n => Number.isFinite(n) && n >= 0);
  try {
    const value = JSON.parse(text);
    switch (key) {
      case "medo.tracks": return Array.isArray(value) && value.every(t =>
        record(t) && typeof t.id === "string" && t.id.length &&
        (t.playlists == null || Array.isArray(t.playlists)));
      case "medo.recent": return Array.isArray(value) && value.every(id => typeof id === "string");
      case "medo.playStats": return counts(value);
      case "medo.listeningStats": return record(value) && counts(value.dailyMs);
      default: return false;
    }
  } catch { return false; }
}

function createProfileStore(directory) {
  const storeDir = path.join(directory, "profile-store");
  const cache = new Map();
  const dirty = new Set();
  const revisions = new Map();
  const pendingWrites = new Map();
  const committed = new Map();
  const issues = new Map();
  const blocked = new Set();
  let loaded = false;

  function filePathFor(key) {
    if (!Object.hasOwn(STORAGE_FILES, key)) return null;
    return path.join(storeDir, STORAGE_FILES[key]);
  }

  function readFile(file) {
    try { return fsSync.readFileSync(file, "utf8"); }
    catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  function preserve(file) {
    fsSync.copyFileSync(file, file + ".damaged-" + randomUUID(), fsSync.constants.COPYFILE_EXCL);
  }

  function loadRecord(key, file) {
    const text = readFile(file);
    const backup = file + ".bak";
    if (text !== null && validRecord(key, text)) {
      // Seed an existing installation once. Subsequent writes rotate a
      // verified, committed generation, never an in-flight renderer value.
      if (!fsSync.existsSync(backup)) {
        try { writeAtomicSync(backup, text); }
        catch { issues.set(key, "backup"); }
      }
      return text;
    }
    const fallback = readFile(backup);
    if (text === null && fallback === null) return null;
    if (fallback !== null && validRecord(key, fallback)) {
      if (text !== null) preserve(file);
      writeAtomicSync(file, fallback);
      issues.set(key, "recovered");
      return fallback;
    }
    blocked.add(key);
    issues.set(key, "damaged");
    return null;
  }

  function ensureLoaded() {
    if (loaded) return;
    for (const key of Object.keys(STORAGE_FILES)) {
      const file = filePathFor(key);
      try {
        cache.set(key, loadRecord(key, file));
      } catch {
        // Access denied must never be mistaken for a new installation.
        blocked.add(key);
        issues.set(key, "unreadable");
        cache.set(key, null);
      }
      committed.set(key, cache.get(key));
    }
    loaded = true;
  }

  function readAll() {
    ensureLoaded();
    const snapshot = {};
    for (const key of Object.keys(STORAGE_FILES)) {
      snapshot[key] = cache.get(key) ?? null;
    }
    return snapshot;
  }

  function backupValue(key, next) {
    const last = committed.get(key);
    // A newly initialized empty library is not a useful recovery point
    // for its first import. Protect the first real dataset immediately.
    return !last || last === "[]" || last === "{}" || last === '{"dailyMs":{}}' ? next : last;
  }

  function writeAsync(key, value, onFailure = null) {
    const file = filePathFor(key);
    if (!file || typeof value !== "string") return false;
    ensureLoaded();
    if (blocked.has(key)) return false;
    if (cache.get(key) === value && !dirty.has(key)) return true;
    if (!validRecord(key, value)) return false;
    const revision = (revisions.get(key) || 0) + 1;
    revisions.set(key, revision);
    cache.set(key, value);
    dirty.add(key);

    const previous = pendingWrites.get(key) || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      if (revisions.get(key) !== revision) return;
      try {
        await fs.mkdir(storeDir, { recursive: true });
        const current = () => revisions.get(key) === revision;
        if (!current()) return;
        await writeAtomic(file + ".bak", backupValue(key, value), current);
        if (!current()) return;
        await writeAtomic(file, value, current);
        if (current()) {
          committed.set(key, value);
          dirty.delete(key);
        }
      } catch (error) {
        console.warn(`Profile store write failed for ${key}:`, error?.code || error?.message || error);
        if (revisions.get(key) === revision) onFailure?.(key);
      }
    });
    pendingWrites.set(key, task);
    return true;
  }

  function writeSync(key, value) {
    const file = filePathFor(key);
    if (!file || typeof value !== "string") return false;
    ensureLoaded();
    if (blocked.has(key)) return false;
    if (committed.get(key) === value && !dirty.has(key)) return true;
    if (!validRecord(key, value)) return false;
    const revision = (revisions.get(key) || 0) + 1;
    try {
      fsSync.mkdirSync(storeDir, { recursive: true });
      writeAtomicSync(file + ".bak", backupValue(key, value));
      writeAtomicSync(file, value);
      revisions.set(key, revision);
      cache.set(key, value);
      committed.set(key, value);
      dirty.delete(key);
      return true;
    } catch (error) {
      console.warn(`Profile store sync write failed for ${key}:`, error?.code || error?.message || error);
      return false;
    }
  }

  function removeSync(key, restoring = false) {
    const file = filePathFor(key);
    if (!file) return false;
    ensureLoaded();
    if (blocked.has(key) && !restoring) return false;
    const revision = (revisions.get(key) || 0) + 1;
    try {
      if (blocked.has(key)) {
        for (const source of [file, file + ".bak"]) {
          if (fsSync.existsSync(source)) preserve(source);
        }
      }
      fsSync.rmSync(file + ".bak", { force: true });
      fsSync.rmSync(file, { force: true });
      blocked.delete(key);
      issues.delete(key);
      committed.set(key, null);
      revisions.set(key, revision);
      cache.set(key, null);
      dirty.delete(key);
      return true;
    } catch (error) {
      console.warn(`Profile store remove failed for ${key}:`, error?.code || error?.message || error);
      return false;
    }
  }

  function flushSync() {
    if (!dirty.size) return true;
    let ok = true;
    for (const key of [...dirty]) {
      const value = cache.get(key);
      if (typeof value === "string") ok = writeSync(key, value) && ok;
      else ok = removeSync(key) && ok;
    }
    return ok;
  }

  async function waitForIdle() {
    await Promise.all([...pendingWrites.values()]);
  }

  return {
    directory: storeDir,
    keys: Object.keys(STORAGE_FILES),
    readAll,
    status: () => Object.fromEntries(issues),
    writeAsync,
    writeSync,
    removeSync,
    flushSync,
    waitForIdle
  };
}

function registerProfileStoreIpc({ ipcMain, store, getWindow, openFolder, restoringKey }) {
  const mainSender = (event) => Boolean(
    getWindow() && event.sender === getWindow().webContents && event.senderFrame === event.sender.mainFrame
  );

  ipcMain.on("profile-store:read-all", (event) => {
    if (!mainSender(event)) { event.returnValue = null; return; }
    const values = store.readAll();
    const status = store.status();
    if (Object.keys(status).length) values.__issues = JSON.stringify(status);
    event.returnValue = values;
  });

  ipcMain.on("profile-store:open", event => {
    if (mainSender(event)) openFolder(store.directory);
  });

  ipcMain.on("profile-store:write", (event, key, value) => {
    if (!mainSender(event)) return;
    const notify = () => {
      if (!event.sender.isDestroyed()) event.sender.send("profile-store:failed", key);
    };
    if (!store.writeAsync(key, value, notify)) notify();
  });

  ipcMain.on("profile-store:write-sync", (event, key, value) => {
    event.returnValue = mainSender(event) ? store.writeSync(key, value) : false;
  });

  ipcMain.on("profile-store:remove-sync", (event, key, restoring) => {
    event.returnValue = mainSender(event) && store.removeSync(key, restoring === true && restoringKey(key));
  });

  ipcMain.on("profile-store:flush-sync", (event) => {
    event.returnValue = mainSender(event) ? store.flushSync() : false;
  });
}

module.exports = { STORAGE_FILES, createProfileStore, registerProfileStoreIpc };
