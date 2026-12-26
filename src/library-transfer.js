const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { isUsableLyricText } = require("./lyrics-matching");

const format = "MedoMusic.LibraryBackup";
const preferenceKeys = ["wordLyricsEnabled", "wordLyricsPreferenceSet", "lyricTranslationEnabled", "detailLyricSize",
  "inactiveLyricColor", "inactiveLyricMode", "desktopLyricSize", "desktopLyricPrimaryColor", "desktopLyricSecondaryColor",
  "sound", "soundCustom", "soundPresets", "deletedSoundPresets", "playbackFadeEnabled", "manualFavoriteOrder",
  "recentSortByPlays"];
const structuredPreferences = new Set(["sound", "soundCustom", "soundPresets", "deletedSoundPresets"]);

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringList(value) {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function localPath(value) {
  return typeof value === "string" && path.isAbsolute(value) && !/[\0\r\n]/.test(value);
}

function pathKey(value) {
  return path.resolve(value).toLowerCase();
}

function within(folder, file) {
  const relative = path.relative(folder, file);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function listRoots(backup) {
  const roots = new Map(backup.library.musicFolders.map(folder => [pathKey(folder), folder]));
  const parents = new Map();
  const files = [...backup.library.tracks.map(track => track.path), ...Object.keys(backup.library.lyricOffsets),
    ...Object.keys(backup.lyrics), ...backup.library.excludedLibraryPaths];
  for (const list of backup.library.playlists) {
    if (localPath(list.path)) files.push(list.path);
    if (list.cover?.startsWith("file:")) {
      try { files.push(fileURLToPath(list.cover)); } catch {}
    }
  }
  for (const file of files) {
    const parent = path.dirname(file), key = pathKey(parent);
    if (!parents.has(key)) parents.set(key, parent);
  }
  // Sibling folders may move to different disks. Only merge beneath an actual listed folder.
  for (const [key, parent] of [...parents].sort(([a], [b]) => a.length - b.length)) {
    let folder = key;
    while (!roots.has(folder)) {
      const above = path.dirname(folder);
      if (above === folder) { roots.set(key, parent); break; }
      folder = above;
    }
  }
  return [...roots.values()];
}

function createBackup(values, lyrics) {
  const read = (key, fallback) => values["medo." + key] == null ? fallback : JSON.parse(values["medo." + key]);
  const tracks = read("tracks", []).filter(track => !track.transient);
  const library = {
    tracks: tracks.map(({ cover, url, metadataLoaded, transient, ...track }) => track),
    playlists: read("playlists", []).map(list => ({ ...list, trackIds: list.trackIds ??
      tracks.filter(track => track.playlists?.includes(list.name)).map(track => track.id) })),
    musicFolders: read("musicFolders", []), excludedLibraryPaths: read("excludedLibraryPaths", []),
    favorites: read("favorites", []), recent: read("recent", []), playStats: read("playStats", {}),
    listeningStats: read("listeningStats", { dailyMs: {} }), lyricOffsets: read("lyricOffsets", {}),
    playbackQueue: read("playbackQueue", []), playNextIds: read("playNextIds", []),
    playbackState: read("playbackState", {})
  };
  const preferences = {};
  for (const key of preferenceKeys) {
    const value = values["medo." + key];
    if (value != null) preferences[key] = structuredPreferences.has(key) ? JSON.parse(value) : value;
  }
  return { format, version: 1, createdAt: new Date().toISOString(), library, preferences, lyrics };
}

function validateBackup(data) {
  if (data?.format !== format || data.version !== 1) throw new Error("无法识别备份格式或版本");
  const lib = data.library;
  const numbers = value => record(value) && Object.values(value).every(Number.isFinite);
  const counts = value => numbers(value) && Object.values(value).every(n => n >= 0);
  const valid = record(lib) && Array.isArray(lib.tracks) && lib.tracks.every(track => record(track) &&
    typeof track.id === "string" && localPath(track.path) && typeof track.title === "string" &&
    (track.playCount == null || Number.isFinite(track.playCount) && track.playCount >= 0) &&
    (track.sourceDirectory == null || localPath(track.sourceDirectory)) &&
    (track.playlists == null || stringList(track.playlists)) &&
    ["artist", "album", "albumArtist", "format"].every(k => track[k] == null || typeof track[k] === "string") &&
    ["discNumber", "trackNumber"].every(k => track[k] == null || Number.isInteger(track[k]) && track[k] > 0)) &&
    Array.isArray(lib.playlists) && lib.playlists.every(list => record(list) && typeof list.name === "string" &&
      list.name.trim() && stringList(list.trackIds) && (list.path == null || typeof list.path === "string") &&
      (list.cover == null || typeof list.cover === "string")) &&
    ["musicFolders", "excludedLibraryPaths", "favorites", "recent", "playbackQueue", "playNextIds"].every(k => stringList(lib[k])) &&
    lib.musicFolders.every(localPath) && lib.excludedLibraryPaths.every(localPath) && counts(lib.playStats) &&
    counts(lib.listeningStats?.dailyMs) && numbers(lib.lyricOffsets) &&
    Object.entries(lib.lyricOffsets).every(([file, value]) => localPath(file) && Number.isInteger(value) && Math.abs(value) <= 60000) &&
    record(data.preferences) && preferenceKeys.every(k => {
      const v = data.preferences[k];
      if (v == null) return true;
      if (k === "deletedSoundPresets") return stringList(v);
      if (k === "soundPresets") return record(v) && Object.values(v).every(item =>
        record(item) && record(item.settings) && (item.name == null || typeof item.name === "string"));
      return structuredPreferences.has(k) ? record(v) : typeof v === "string";
    }) && record(data.lyrics) && Object.entries(data.lyrics).every(([file, lyric]) =>
      localPath(file) && record(lyric) && typeof lyric.text === "string" && isUsableLyricText(lyric.text));
  if (!valid) throw new Error("备份内容不完整或无效");
  return data;
}

function createPathMapper(mappings) {
  const roots = [...mappings].sort((a,b) => b[0].length - a[0].length);
  return file => {
    if (!localPath(file)) return file;
    const mapping = roots.find(([before]) => within(before, file));
    return mapping ? path.join(mapping[1], path.relative(mapping[0], file)) : file;
  };
}

function restoreValues(backup, mappings) {
  const { library, preferences } = backup;
  const remap = createPathMapper(mappings);
  const idKey = id => localPath(id) ? pathKey(id) : id;
  const ids = new Map(), used = new Set();
  const tracks = library.tracks.map(track => {
    const file = remap(track.path);
    if (used.has(pathKey(file)) || ids.has(idKey(track.id))) throw new Error("目录映射后有歌曲重名，请检查新目录");
    used.add(pathKey(file));
    ids.set(idKey(track.id), file);
    return { id: file, path: file, url: pathToFileURL(file).href, title: track.title, artist: track.artist || null,
      album: track.album || null, albumArtist: track.albumArtist || null,
      discNumber: track.discNumber || null, trackNumber: track.trackNumber || null,
      format: track.format || path.extname(file).slice(1).toUpperCase(),
      sourceDirectory: remap(track.sourceDirectory), playlists: [], metadataLoaded: false, cover: null,
      userEditedMetadata: track.userEditedMetadata === true, playCount: Number(track.playCount) || 0,
      duration: Number(track.duration) || 0, addedAt: Number(track.addedAt) || 0, createdAt: Number(track.createdAt) || 0,
      modifiedAt: Number(track.modifiedAt) || 0, fileSize: Number(track.fileSize) || 0 };
  });
  const mapIds = values => [...new Set(values.map(id => ids.get(idKey(id))).filter(Boolean))];
  const playlists = library.playlists.map(list => {
    let cover = null;
    if (typeof list.cover === "string" && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(list.cover)) cover = list.cover;
    else if (typeof list.cover === "string" && list.cover.startsWith("file:")) {
      try { cover = pathToFileURL(remap(fileURLToPath(list.cover))).href; } catch {}
    }
    return { name: list.name, path: remap(list.path), cover, trackIds: mapIds(list.trackIds) };
  });
  const mapPaths = entries => {
    const mapped = new Map();
    for (const [file, value] of Object.entries(entries)) {
      const destination = pathKey(remap(file));
      if (mapped.has(destination)) throw new Error("目录映射后有歌词记录重名，请检查新目录");
      mapped.set(destination, value);
    }
    return Object.fromEntries(mapped);
  };
  const fields = { tracks, playlists, musicFolders: [...new Set(library.musicFolders.map(remap))],
    excludedLibraryPaths: [...new Set(library.excludedLibraryPaths.map(file => pathKey(remap(file))))],
    favorites: mapIds(library.favorites), recent: mapIds(library.recent),
    playbackQueue: mapIds(library.playbackQueue), playNextIds: mapIds(library.playNextIds), playStats: library.playStats,
    listeningStats: library.listeningStats, lyricOffsets: mapPaths(library.lyricOffsets) };
  const storage = Object.fromEntries(Object.entries(fields).map(([key, value]) => ["medo." + key, JSON.stringify(value)]));
  for (const key of preferenceKeys) {
    const value = preferences[key];
    storage["medo." + key] = value == null ? null : structuredPreferences.has(key) ? JSON.stringify(value) : value;
  }
  const playback = library.playbackState || {};
  storage["medo.playbackState"] = JSON.stringify({ trackId: ids.get(idKey(playback.trackId)) || null,
    currentTime: Math.max(0, Number(playback.currentTime) || 0), volume: playback.volume, muted: playback.muted === true, playing: false });
  Object.assign(storage, { "medo.initialScanComplete": "true", "medo.indexSchema": "2", "medo.navigation": null });
  return { storage, lyrics: mapPaths(backup.lyrics) };
}

module.exports = { createBackup, validateBackup, listRoots, createPathMapper, restoreValues };
