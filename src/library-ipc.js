const path = require("node:path");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { parseZpl, parseM3u } = require("./zpl");
const { pruneCoverCache } = require("./cover-cache");
const { createMediaFileResponse } = require("./media-file-response");

const AUDIO_EXTENSIONS = new Set([
  ".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".wma"
]);
const PLAYLIST_EXTENSIONS = new Set([".zpl", ".m3u8", ".m3u"]);
const SHELL_EXTENSIONS = new Set([...AUDIO_EXTENSIONS, ...PLAYLIST_EXTENSIONS]);
const METADATA_COVER_VERSION = 9;
const METADATA_CACHE_LIMIT = 1200;
const WORKLET_SCRIPTS = new Set([
  "sound-worklet-entry.mjs",
  "sound-core.js",
  "sound-effects.js",
  "sound-worklet.js"
]);

function pathsFromArguments(args, extensions, workingDirectory = process.cwd()) {
  return [...new Set(args
    .map((value) => String(value || "").replace(/^"|"$/g, ""))
    .filter((value) => !value.startsWith("--") && extensions.has(path.extname(value).toLowerCase()))
    .map((value) => path.resolve(workingDirectory, value)))];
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

async function toTrackWithFileTimes(filePath, requireFile = false) {
  const track = toTrack(filePath);
  try {
    const stat = await fs.stat(filePath);
    if (requireFile && !stat.isFile()) return null;
    track.createdAt = stat.birthtimeMs || stat.ctimeMs || stat.mtimeMs;
    track.modifiedAt = stat.mtimeMs;
    track.fileSize = stat.size;
  } catch {
    if (requireFile) return null;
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

async function readPlaylistFile(playlistPath) {
  const playlist = path.extname(playlistPath).toLowerCase() === ".zpl"
    ? await parseZpl(playlistPath, toTrack)
    : await parseM3u(playlistPath, toTrack, AUDIO_EXTENSIONS);
  playlist.tracks = await mapFileBatch(playlist.tracks, async (track) => ({
    ...await toTrackWithFileTimes(track.path),
    playlists: track.playlists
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
  const tracks = await mapFileBatch(audioFiles, async (filePath) => ({
    ...await toTrackWithFileTimes(filePath),
    sourceDirectory: folder
  }));
  const playlists = [];
  for (const file of playlistFiles) {
    try { playlists.push(await readPlaylistFile(file)); }
    catch { /* One unreadable playlist must not discard the rest of the library. */ }
  }
  return { folder, tracks, playlists, skippedDirectories };
}

function registerLibraryIpc({ app, ipcMain, dialog, nativeImage, session, shell, getMainWindow }) {
  let metadataCache = null;
  let metadataCacheLoad = null;
  const pendingCoverPaths = new Set();
  let metadataCacheWriteTimer = null;
  let metadataCacheDirty = false;
  let metadataCoverReferences = new Set();
  const musicFolderWatchers = new Map();

  function coverCacheDirectory() {
    return path.join(app.getPath("userData"), "cover-cache");
  }

  function coverCachePath(filePath, stat) {
    const key = crypto.createHash("sha1")
      .update(`${path.resolve(filePath)}\0${stat.mtimeMs}\0${stat.size}\0${METADATA_COVER_VERSION}`)
      .digest("hex");
    return path.join(coverCacheDirectory(), `${key}.jpg`);
  }

  function closeWatchers() {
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
            const mainWindow = getMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send("music:library-folder-changed", folder);
            }
          }, 1200);
        });
        entry.watcher.on("error", () => {
          if (musicFolderWatchers.get(key) !== entry) return;
          clearTimeout(entry.timer);
          entry.watcher.close();
          musicFolderWatchers.delete(key);
        });
        musicFolderWatchers.set(key, entry);
      } catch {}
    }
  }

  function scheduleMetadataCacheWrite(changed = false) {
    if (changed) metadataCacheDirty = true;
    clearTimeout(metadataCacheWriteTimer);
    metadataCacheWriteTimer = setTimeout(async () => {
      const prune = metadataCacheDirty;
      metadataCacheDirty = false;
      const entries = Object.fromEntries(metadataCache);
      try {
        await fs.writeFile(
          path.join(app.getPath("userData"), "metadata-cache.json"),
          JSON.stringify(entries),
          "utf8"
        );
        if (prune) {
          // Rebuild once per cleanup. Reads finishing during the sweep add their covers below.
          metadataCoverReferences = new Set(Array.from(metadataCache.values(), entry => entry.coverPath).filter(Boolean));
          await pruneCoverCache(coverCacheDirectory(), (filePath) =>
            pendingCoverPaths.has(filePath) || metadataCoverReferences.has(filePath));
        }
      } catch {
        // Cache failures must never interrupt playback or library loading.
      }
    }, metadataCacheDirty ? 800 : 30000);
  }

  async function getMetadataCache() {
    if (metadataCache) return metadataCache;
    metadataCacheLoad ||= (async () => {
      try {
        const serialized = await fs.readFile(path.join(app.getPath("userData"), "metadata-cache.json"), "utf8");
        const saved = serialized.length <= 20 * 1024 * 1024 ? JSON.parse(serialized) : null;
        const entries = saved && typeof saved === "object" && !Array.isArray(saved) ? Object.entries(saved) : [];
        metadataCache ||= new Map(entries.filter(([, entry]) => entry?.value && typeof entry.value === "object")
          .slice(-METADATA_CACHE_LIMIT));
      } catch { metadataCache ||= new Map(); }
      scheduleMetadataCacheWrite(true);
      return metadataCache;
    })();
    return metadataCacheLoad;
  }

  session.defaultSession.protocol.handle("medo-media", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === "local" && url.pathname.startsWith("/worklet/")) {
        const fileName = url.pathname.slice("/worklet/".length);
        if (!WORKLET_SCRIPTS.has(fileName)) return new Response("Worklet script not found", { status: 404 });
        const source = await fs.readFile(path.join(__dirname, fileName), "utf8");
        return new Response(source, {
          status: 200,
          headers: {
            "Content-Type": "text/javascript; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin"
          }
        });
      }
      const filePath = url.searchParams.get("path");
      if (!filePath) return new Response("Missing media path", { status: 400 });
      return await createMediaFileResponse(filePath, request.headers.get("range"));
    } catch {
      return new Response("Media file unavailable", { status: 404 });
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

  ipcMain.handle("track:properties", async (_event, filePath) => {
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
      const cached = cache.get(filePath);
      const validCachedMetadata = cached?.mtimeMs === stat.mtimeMs && cached?.size === stat.size &&
        cached.coverVersion === METADATA_COVER_VERSION && cached.value && Object.hasOwn(cached.value, "albumArtist");
      if (validCachedMetadata) {
        try {
          if (cached.coverPath) await fs.access(cached.coverPath);
          cache.delete(filePath);
          cache.set(filePath, cached);
          if (cache === metadataCache) scheduleMetadataCacheWrite();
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
      if (writtenCoverPath) pendingCoverPaths.delete(writtenCoverPath);
      if (cache === metadataCache) {
        const coverPath = cover ? writtenCoverPath : null;
        if (coverPath) metadataCoverReferences.add(coverPath);
        cache.delete(filePath);
        cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, coverVersion: METADATA_COVER_VERSION, coverPath, value });
        if (cache.size > METADATA_CACHE_LIMIT) cache.delete(cache.keys().next().value);
        scheduleMetadataCacheWrite(true);
      }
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
    const tracks = await mapFileBatch(validPaths, file => toTrackWithFileTimes(file, true));
    return tracks.filter(Boolean);
  });

  ipcMain.handle("music:clear-metadata-cache", async () => {
    metadataCache = new Map();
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

  return {
    preloadMetadataCache: () => getMetadataCache().catch(() => {}),
    closeWatchers
  };
}

module.exports = {
  AUDIO_EXTENSIONS,
  PLAYLIST_EXTENSIONS,
  SHELL_EXTENSIONS,
  pathsFromArguments,
  toTrack,
  registerLibraryIpc
};
