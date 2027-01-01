const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { createHash, randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { formatM3u } = require("./zpl");
const { writeAtomic } = require("./atomic-file");
const { createBackup, validateBackup, listRoots, createPathMapper, restoreValues } = require("./library-transfer");

function registerLibraryTransfer({ ipcMain, dialog, getWindow, directory, lyricSelections, nativeImage }) {
  const journal = path.join(directory, "pending-library-restore.json");
  const receipt = path.join(directory, "last-library-restore.json");
  let pending = null, selection = null, preparing = false;
  if (fsSync.existsSync(journal)) {
    let completedToken;
    try { completedToken = JSON.parse(fsSync.readFileSync(receipt, "utf8")).token; } catch {}
    try {
      const saved = JSON.parse(fsSync.readFileSync(journal, "utf8"));
      if (!saved?.token || !saved.storage || !saved.previous || !saved.lyrics) throw new Error("无效的恢复记录");
      if (completedToken !== saved.token) pending = saved;
      else { try { fsSync.rmSync(journal, { force: true }); } catch {} }
    } catch {
      // Preserve an unreadable transaction for recovery without blocking the player.
      try { fsSync.renameSync(journal, journal + "." + randomUUID() + ".invalid"); } catch {}
    }
  }
  const mainSender = event => Boolean(getWindow() && event.sender === getWindow().webContents &&
    event.senderFrame === event.sender.mainFrame);
  const fromMain = action => (event, ...args) => {
    if (!mainSender(event)) throw new Error("请从播放器主窗口操作");
    return action(...args);
  };
  const backupFilter = [{ name: "MedoMusic 换机备份", extensions: ["medobackup"] }];

  ipcMain.handle("transfer:playlist", fromMain(async (name, tracks) => {
    const safeName = String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "").slice(0, 120) || "歌单";
    const result = await dialog.showSaveDialog(getWindow(), { title: "导出歌单", defaultPath: safeName + ".m3u8",
      filters: [{ name: "UTF-8 播放列表", extensions: ["m3u8"] }] });
    if (result.canceled) return false;
    await writeAtomic(result.filePath, formatM3u(result.filePath, name, tracks));
    return true;
  }));
  ipcMain.handle("transfer:export", fromMain(async values => {
    const result = await dialog.showSaveDialog(getWindow(), { title: "导出换机备份",
      defaultPath: "MedoMusic-" + new Date().toISOString().slice(0, 10) + ".medobackup", filters: backupFilter });
    if (result.canceled) return false;
    const data = createBackup(values, await lyricSelections.snapshot());
    for (const list of data.library.playlists) {
      if (!list.cover?.startsWith("file:")) continue;
      try {
        const thumbnail = await nativeImage.createThumbnailFromPath(fileURLToPath(list.cover), { width: 320, height: 320 });
        if (!thumbnail.isEmpty()) list.cover = "data:image/jpeg;base64," + thumbnail.toJPEG(85).toString("base64");
      } catch { /* Keep the original reference if the cover is temporarily offline. */ }
    }
    validateBackup(data);
    await writeAtomic(result.filePath, JSON.stringify(data));
    return true;
  }));
  ipcMain.handle("transfer:open", fromMain(async () => {
    const result = await dialog.showOpenDialog(getWindow(), { title: "选择 MedoMusic 换机备份", properties: ["openFile"], filters: backupFilter });
    if (result.canceled) return null;
    const backup = validateBackup(JSON.parse(await fs.readFile(result.filePaths[0], "utf8")));
    const roots = listRoots(backup);
    selection = { token: randomUUID(), backup, roots, mappings: new Map() };
    return { token: selection.token, roots, tracks: backup.library.tracks.length,
      playlists: backup.library.playlists.length, favorites: backup.library.favorites.length };
  }));
  ipcMain.handle("transfer:folder", fromMain(async (token, root, options) => {
    const current = selection;
    if (!current || current.token !== token || !current.roots.includes(root)) throw new Error("请重新选择备份");
    if (options?.reset) {
      current.mappings.delete(root);
    } else {
      const result = await dialog.showOpenDialog(getWindow(), { title: "选择对应的新音乐目录", properties: ["openDirectory"] });
      if (result.canceled || selection !== current) return null;
      current.mappings.set(root, result.filePaths[0]);
    }
    const remap = createPathMapper(current.mappings);
    if (!options?.preview) return remap(root);
    return current.roots.map(original => ({ original, target: remap(original), chosen: current.mappings.has(original) }));
  }));
  ipcMain.on("transfer:cancel", (event, token) => {
    if (mainSender(event) && selection?.token === token) selection = null;
  });
  ipcMain.handle("transfer:restore", fromMain(async (token, previous) => {
    if (!selection || selection.token !== token || pending || preparing) throw new Error("请重新选择备份");
    preparing = true;
    try { return await prepareRestore(selection, previous); }
    finally { preparing = false; }
  }));
  async function prepareRestore(current, previous) {
    const target = restoreValues(current.backup, current.mappings);
    const playlists = JSON.parse(target.storage["medo.playlists"]);
    for (const list of playlists) {
      if (!list.cover?.startsWith("data:image/")) continue;
      // Large collections of custom covers must not consume the renderer's storage quota.
      const image = nativeImage.createFromDataURL(list.cover);
      if (image.isEmpty()) throw new Error("歌单封面无效");
      const bytes = image.toJPEG(85);
      const folder = path.join(directory, "playlist-covers");
      const file = path.join(folder, createHash("sha256").update(bytes).digest("hex") + ".jpg");
      await fs.mkdir(folder, { recursive: true });
      await writeAtomic(file, bytes);
      list.cover = pathToFileURL(file).href;
    }
    target.storage["medo.playlists"] = JSON.stringify(playlists);
    const original = Object.fromEntries(Object.keys(target.storage).map(key => [key, previous[key] ?? null]));
    const next = { token: current.token, ...target, previous: original, previousLyrics: await lyricSelections.snapshot() };
    // Keep both sets until the new renderer and the manual lyric store have committed.
    await writeAtomic(journal, JSON.stringify(next));
    pending = next;
    selection = null;
    return true;
  }
  ipcMain.on("transfer:pending", event => {
    event.returnValue = mainSender(event) && pending
      ? { token: pending.token, storage: pending.storage, previous: pending.previous } : null;
  });
  ipcMain.on("transfer:finish", async (event, token, applied) => {
    if (!mainSender(event) || !pending || token !== pending.token) { event.returnValue = false; return; }
    try {
      if (applied === true) {
        await lyricSelections.replaceAll(pending.lyrics);
      } else if (pending.previousLyrics && !isDeepStrictEqual(await lyricSelections.snapshot(), pending.previousLyrics)) {
        await lyricSelections.replaceAll(pending.previousLyrics);
      }
      event.sender.session?.flushStorageData();
      try {
        await fs.rm(journal, { force: true });
      } catch {
        // Keep a separate completion record when the journal itself is locked.
        await writeAtomic(receipt, JSON.stringify({ token }));
      }
      pending = null;
      event.returnValue = true;
    } catch { event.returnValue = false; }
  });
  return { restoringKey: key => Boolean(pending && Object.hasOwn(pending.storage, key)) };
}

module.exports = { registerLibraryTransfer };
