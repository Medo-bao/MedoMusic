const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { formatM3u, parseM3u } = require("../src/zpl");
const { writeAtomic } = require("../src/atomic-file");
const { createBackup, validateBackup, listRoots, restoreValues } = require("../src/library-transfer");
const { registerLibraryTransfer } = require("../src/transfer-ipc");
const { createLyricSelections } = require("../src/manual-lyrics");

(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "medo-transfer-"));
  try {
    const old = path.join(directory, "音乐"), target = path.join(directory, "新音乐 Albums");
    const paths = ["#第一首.wav", " 合唱 &amp; 原版.wav"].map(name => path.join(old, name));
    const tracks = paths.map(file => ({ id: file, path: file, title: path.basename(file), playlists: ["现场"] }));
    const list = path.join(old, "现场.m3u8");
    await fs.mkdir(old);
    const playlistText = formatM3u(list, "原始歌单", tracks.slice().reverse());
    await writeAtomic(list, playlistText);
    const parsed = await parseM3u(list, file => ({ path: file }), new Set([".wav"]));
    assert.equal(parsed.name, "原始歌单");
    assert.deepEqual(parsed.tracks.map(track => track.path), paths.slice().reverse());
    const rename = fs.rename;
    try {
      fs.rename = async (source, destination) => {
        if (destination === list) throw new Error("Playlist in use");
        return rename(source, destination);
      };
      await assert.rejects(writeAtomic(list, "replacement"), /Playlist in use/);
    } finally { fs.rename = rename; }
    assert.equal(await fs.readFile(list, "utf8"), playlistText);
    assert.deepEqual(await fs.readdir(old), [path.basename(list)]);
    const entries = { tracks, playlists: [{ name: "现场", path: null }], favorites: [paths[1]],
      excludedLibraryPaths: [path.join(old, "Removed.WAV").toLowerCase()],
      lyricOffsets: { [paths[1].toLowerCase()]: -300 }, soundPresets: { stage: { name: "现场", settings: {} } } };
    const storage = Object.fromEntries(Object.entries(entries).map(([key, value]) => ["medo." + key, JSON.stringify(value)]));
    const lyric = { text: "[00:00.00]原版\n[00:02.00]现场", source: "lrclib" };
    const backup = validateBackup(createBackup(storage, { [paths[1].toLowerCase()]: lyric }));
    assert.deepEqual(listRoots(backup), [old]);
    const restored = restoreValues(backup, new Map([[old, target]]));
    const expected = paths.map(file => path.join(target, path.basename(file)));
    assert.deepEqual(JSON.parse(restored.storage["medo.playlists"])[0].trackIds, expected);
    assert.deepEqual(JSON.parse(restored.storage["medo.favorites"]), [expected[1]]);
    assert.deepEqual(JSON.parse(restored.storage["medo.excludedLibraryPaths"]), [path.join(target, "removed.wav").toLowerCase()]);
    assert.equal(JSON.parse(restored.storage["medo.lyricOffsets"])[expected[1].toLowerCase()], -300);
    assert.deepEqual(restored.lyrics[expected[1].toLowerCase()], lyric);
    assert.deepEqual(JSON.parse(restored.storage["medo.soundPresets"]), entries.soundPresets);
    assert.throws(() => validateBackup({ ...backup, version: 999 }));
    assert.throws(() => validateBackup({ ...backup, library: { ...backup.library, playlists: [null] } }));
    const second = path.join(directory, "演出"), outside = path.join(second, path.basename(paths[1]));
    const extended = structuredClone(backup);
    extended.library.favorites = [process.platform === "win32" ? paths[1].toUpperCase() : paths[1]];
    extended.library.lyricOffsets[outside] = 700;
    extended.lyrics[outside] = lyric;
    assert.deepEqual(new Set(listRoots(extended)), new Set([old, second]));
    assert.deepEqual(JSON.parse(restoreValues(extended, new Map([[old, target]])).storage["medo.favorites"]), [expected[1]]);
    assert.throws(() => restoreValues(extended, new Map([[old, target], [second, target]])), /重名/);

    const journal = path.join(directory, "pending-library-restore.json");
    const selections = createLyricSelections(path.join(directory, "lyrics.json"));
    const sender = { mainFrame: {} };
    const connect = () => {
      const handlers = new Map();
      registerLibraryTransfer({ directory, lyricSelections: selections, getWindow: () => ({ webContents: sender }),
        ipcMain: { handle() {}, on: (name, handler) => handlers.set(name, handler) } });
      return async (channel, ...args) => {
        const event = { sender, senderFrame: sender.mainFrame };
        await handlers.get("transfer:" + channel)(event, ...args);
        return event.returnValue;
      };
    };
    await writeAtomic(journal, JSON.stringify({ token: "restore-a", ...restored, previous: {}, previousLyrics: {} }));
    const call = connect(), remove = fs.rm;
    try {
      fs.rm = async (file, options) => {
        if (file === journal) throw new Error("Journal in use");
        return remove(file, options);
      };
      assert.equal(await call("finish", "restore-a", true), true);
    } finally { fs.rm = remove; }
    await fs.access(journal);
    await selections.clear(expected[1]);
    assert.equal(await connect()("pending"), null);
    assert.deepEqual(await selections.snapshot(), {});
    console.log("Library transfer passed: ordered M3U8, portable data migration, legacy memberships and invalid backups");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
