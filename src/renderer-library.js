// Renderer library. Loaded before renderer.js; shares its application state.

function removeRedundantMusicFolders() {
  const registered = AppState.musicFolders.map(folder => ({ folder, key: normalizedWindowsPath(folder) }));
  const retained = registered.filter(({ key }) => !registered.some(parent => key.startsWith(`${parent.key}\\`)));
  const foldersChanged = retained.length !== registered.length;
  if (foldersChanged) AppState.musicFolders = retained.map(({ folder }) => folder);
  const retainedKeys = new Set(retained.map(({ key }) => key));
  let tracksChanged = false;
  for (const track of AppState.tracks) {
    if (!track.sourceDirectory) continue;
    const source = normalizedWindowsPath(track.sourceDirectory);
    if (retainedKeys.has(source)) continue;
    // Also repair entries from older profiles that already lost the child folder.
    const parent = retained.find(({ key }) => source.startsWith(`${key}\\`));
    if (!parent) continue;
    track.sourceDirectory = parent.folder;
    tracksChanged = true;
  }
  if (foldersChanged || tracksChanged) persist(["folders", "tracks"]);
  if (foldersChanged) syncMusicFolderWatchers();
}

function syncMusicFolderWatchers() {
  window.medo.setWatchedMusicFolders(AppState.musicFolders);
}

async function scanManagedFoldersIncrementally() {
  let changed = false;
  for (const folder of [...AppState.musicFolders]) {
    const result = await scanCurrentFolder(folder);
    if (result) changed = applyFolderScan(result, false) || changed;
  }
  if (changed) { persist(); render(); }
}

function beginFolderScan(folder) {
  const key = normalizedWindowsPath(folder);
  if (!AppState.musicFolders.some(item => normalizedWindowsPath(item) === key)) return null;
  const ticket = ++AppState.nextFolderScanTicket;
  AppState.folderScanTickets.set(key, ticket);
  return { key, ticket };
}

function isCurrentFolderScan(scan) {
  return scan && AppState.folderScanTickets.get(scan.key) === scan.ticket &&
    AppState.musicFolders.some(item => normalizedWindowsPath(item) === scan.key);
}

const folderScanTasks = new Map();

function scanCurrentFolder(folder, changed = false) {
  const key = normalizedWindowsPath(folder);
  const running = folderScanTasks.get(key);
  if (running) {
    if (!isCurrentFolderScan(running.scan)) return running.promise.then(() => scanCurrentFolder(folder, changed));
    if (changed) running.again = true;
    return running.promise;
  }
  const scan = beginFolderScan(folder);
  if (!scan) return Promise.resolve(null);
  const task = { scan, again: false, promise: null };
  task.promise = (async () => {
    let result;
    do {
      task.again = false;
      result = await window.medo.scanFolder(folder).catch(() => null);
    } while (task.again && isCurrentFolderScan(scan));
    return isCurrentFolderScan(scan) ? result : null;
  })().finally(() => { if (folderScanTasks.get(key) === task) folderScanTasks.delete(key); });
  folderScanTasks.set(key, task);
  return task.promise;
}

function scheduleAutomaticFolderScan(folder) {
  const normalized = normalizedWindowsPath(folder);
  const managedFolder = AppState.musicFolders.find(item => normalizedWindowsPath(item) === normalized);
  if (!managedFolder) return;
  clearTimeout(AppState.automaticFolderScans.get(normalized));
  AppState.automaticFolderScans.set(normalized, setTimeout(async () => {
    AppState.automaticFolderScans.delete(normalized);
    const result = await scanCurrentFolder(managedFolder, true);
    if (result) applyFolderScan(result);
  }, 500));
}

function tracksReferToSameFile(left, right) {
  const leftPath = normalizedWindowsPath(left?.path);
  const rightPath = normalizedWindowsPath(right?.path);
  if (leftPath && rightPath) return leftPath === rightPath;
  return Boolean(left?.id && left.id === right?.id);
}

function managedFolderForFile(filePath) {
  const normalizedFile = normalizedWindowsPath(filePath);
  return AppState.musicFolders.find((folder) => {
    const normalizedFolder = normalizedWindowsPath(folder);
    return normalizedFile === normalizedFolder || normalizedFile.startsWith(`${normalizedFolder}\\`);
  }) || null;
}

async function openExternalFiles(filePaths) {
  const audioFiles = [];
  for (const filePath of filePaths) {
    if (!/\.(?:zpl|m3u8?)$/i.test(filePath)) {
      audioFiles.push(filePath);
      continue;
    }
    const existing = importedPlaylistAt(filePath);
    if (existing) {
      openPlaylistView(existing.name);
      continue;
    }
    const playlist = await window.medo.loadPlaylist(filePath);
    if (playlist) importPlaylist(playlist);
    else showActionFeedback("无法打开播放列表，请检查文件是否可访问");
  }
  if (audioFiles.length) await openExternalAudioFiles(audioFiles);
}

async function openExternalAudioFiles(filePaths) {
  const incomingTracks = await window.medo.getExternalTracks(filePaths);
  if (!incomingTracks?.length) return;

  // Temporary files from an earlier shell-open session never leak into the
  // next queue. Files under a managed folder are promoted into the library
  // immediately, even when that folder has not indexed them yet.
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  AppState.tracks = AppState.tracks.filter((track) => !track.transient);
  reconcileCurrentTrack(currentId);
  const queueIds = [];
  for (const incoming of incomingTracks) {
    let existing = AppState.tracks.find((track) => tracksReferToSameFile(track, incoming));
    const managedFolder = !AppState.excludedLibraryPaths.has(normalizedWindowsPath(incoming.path)) && managedFolderForFile(incoming.path);
    if (existing) {
      existing.transient = false;
      if (managedFolder) existing.sourceDirectory = managedFolder;
      queueIds.push(existing.id);
      continue;
    }
    incoming.addedAt ||= Date.now();
    if (managedFolder) {
      incoming.sourceDirectory = managedFolder;
      incoming.transient = false;
    } else {
      incoming.transient = true;
    }
    AppState.tracks.push(incoming);
    queueIds.push(incoming.id);
  }

  replacePlaybackQueue(queueIds);
  AppState.playMode = "sequence";
  AppState.shuffleQueueSignature = "";
  AppState.shuffleRemainingIds = [];
  AppState.shuffleHistoryIds = [];
  AppState.shuffleHistoryIndex = -1;
  updatePlayModeButton();
  persist();
  const firstIndex = AppState.tracks.findIndex((track) => track.id === queueIds[0]);
  if (firstIndex >= 0) await playTrack(firstIndex, true);
}

function createTrackIndex(items) {
  const byPath = new Map();
  const byId = new Map();
  const add = track => {
    if (track.path) byPath.set(normalizedWindowsPath(track.path), track);
    if (track.id) byId.set(track.id, track);
  };
  items.forEach(add);
  return { add, find: track => track.path ? byPath.get(normalizedWindowsPath(track.path)) : byId.get(track.id) };
}

function mergeTrackBatch(newTracks) {
  const index = createTrackIndex(AppState.tracks);
  const merged = [];
  const fileFields = ["modifiedAt", "fileSize"];
  let changed = false;
  for (const incoming of newTracks) {
    const existing = index.find(incoming);
    if (!existing) {
      incoming.addedAt ||= Date.now();
      incoming.transient = false;
      AppState.tracks.push(incoming);
      index.add(incoming);
      merged.push(incoming);
      changed = true;
      continue;
    }
    const update = (key, value) => {
      if (existing[key] !== value) { existing[key] = value; changed = true; }
    };
    const audioFileChanged = fileFields.some(key => incoming[key] !== undefined &&
      (Number(existing[key]) || 0) !== (Number(incoming[key]) || 0));
    update("path", incoming.path);
    update("url", incoming.url);
    for (const key of ["createdAt", ...fileFields]) {
      if (incoming[key] !== undefined) update(key, incoming[key]);
    }
    if (audioFileChanged) {
      AppState.metadataRequests.delete(existing.id);
      update("metadataLoaded", false);
      update("cover", null);
    }
    if (!existing.userEditedMetadata) {
      if (!existing.artist && incoming.artist) update("artist", incoming.artist);
      if (incoming.artist && existing.title.includes(" - ")) update("title", incoming.title);
    }
    const names = new Set(existing.playlists || []);
    for (const name of incoming.playlists || []) {
      if (!names.has(name)) { names.add(name); changed = true; }
    }
    if (names.size !== (existing.playlists || []).length) existing.playlists = [...names];
    if (!existing.sourceDirectory && incoming.sourceDirectory) update("sourceDirectory", incoming.sourceDirectory);
    if (existing.transient) update("transient", false);
    merged.push(existing);
  }
  return { merged, changed };
}

function includedLibraryTracks(items) {
  if (!AppState.excludedLibraryPaths.size) return items;
  return items.filter(track => !AppState.excludedLibraryPaths.has(normalizedWindowsPath(track.path)));
}

function mergeTracks(newTracks, commit = true) {
  // Explicit file and playlist imports restore previously excluded songs.
  let restored = false;
  for (const track of newTracks) {
    if (AppState.excludedLibraryPaths.delete(normalizedWindowsPath(track.path))) {
      const folder = managedFolderForFile(track.path);
      if (folder) track.sourceDirectory = folder;
      restored = true;
    }
  }
  const result = mergeTrackBatch(newTracks);
  if (commit && (result.changed || restored)) { persist(); render(); }
  return result.merged;
}

async function chooseFolder() {
  try {
    const result = await window.medo.chooseFolder();
    if (!result) return;
    applyFolderScan(result);
    showScanWarnings(result.skippedDirectories?.length);
  } catch {
    showActionFeedback("无法读取所选音乐文件夹，请检查访问权限或连接状态");
  }
}

async function chooseFiles() {
  const incoming = await window.medo.chooseFiles();
  if (!incoming.length) return;
  const previousCount = AppState.tracks.filter((track) => !track.transient).length;
  mergeTracks(incoming);
  const added = AppState.tracks.filter((track) => !track.transient).length - previousCount;
  showActionFeedback(`已导入 ${added} 首歌曲，重复跳过 ${incoming.length - added} 首`);
}

function reconcileCurrentTrack(currentId) {
  const validIds = new Set(AppState.tracks.map((track) => track.id));
  for (const id of AppState.metadataRequests.keys()) {
    if (!validIds.has(id)) AppState.metadataRequests.delete(id);
  }
  AppState.playbackQueueIds = AppState.playbackQueueIds.filter((id) => validIds.has(id));
  AppState.playNextIds = AppState.playNextIds.filter(id => validIds.has(id));
  AppState.currentIndex = AppState.tracks.findIndex((track) => track.id === currentId);
  if (currentId && AppState.currentIndex < 0) {
    clearCurrentPlayback();
    if (AppState.currentView === "player") closePlaybackDetail();
  }
}

function retainedScanTrackIds(skippedDirectories = []) {
  const retained = playlistTrackIds();
  if (!skippedDirectories.length) return retained;
  const prefixes = skippedDirectories.map(folder => normalizedWindowsPath(folder) + "\\");
  for (const track of AppState.tracks) {
    const file = normalizedWindowsPath(track.path);
    if (prefixes.some(prefix => file.startsWith(prefix))) retained.add(track.id);
  }
  return retained;
}

function showScanWarnings(skipped = 0, failed = 0) {
  const issues = [];
  if (failed) issues.push(`${failed} 个音乐文件夹未能读取`);
  if (skipped) issues.push(`已跳过 ${skipped} 个无法读取的子目录`);
  if (issues.length) showActionFeedback(issues.join("，") + "，已保留原有歌曲记录");
}

function applyFolderScan(result, commit = true) {
  if (!result?.folder || !Array.isArray(result.tracks)) return false;
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  const folderKey = normalizedWindowsPath(result.folder);
  const incoming = includedLibraryTracks(result.tracks);
  const incomingIndex = createTrackIndex(incoming);
  const retainedIds = retainedScanTrackIds(result.skippedDirectories);
  const oldLength = AppState.tracks.length;
  AppState.tracks = AppState.tracks.filter(track => normalizedWindowsPath(track.sourceDirectory) !== folderKey ||
    incomingIndex.find(track) || retainedIds.has(track.id) || track.playlists?.length);
  let changed = oldLength !== AppState.tracks.length;
  if (!AppState.musicFolders.some(folder => normalizedWindowsPath(folder) === folderKey)) {
    AppState.musicFolders.push(result.folder);
    AppState.libraryFolderRevision += 1;
    syncMusicFolderWatchers();
    changed = true;
  }
  changed = mergeTrackBatch(incoming).changed || changed;
  if (changed) {
    reconcileCurrentTrack(currentId);
    if (commit) { persist(); render(); }
  }
  return changed;
}

async function rescanFolder(folder) {
  const result = await scanCurrentFolder(folder, true);
  if (result) {
    applyFolderScan(result);
    showScanWarnings(result.skippedDirectories?.length);
  } else if (AppState.musicFolders.includes(folder)) {
    showScanWarnings(0, 1);
  }
}

async function refreshMusicLibrary() {
  const button = document.querySelector("#refresh-library");
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "正在刷新…";
  try {
    for (const folder of [...AppState.musicFolders]) {
      const result = await scanCurrentFolder(folder, true);
      if (result) applyFolderScan(result, false);
    }
    AppState.tracks.forEach((track) => {
      track.metadataLoaded = false;
      track.cover = null;
    });
    AppState.metadataRequests.clear();
    persist();
    render();
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

async function rebuildMusicLibraryIndex() {
  const button = document.querySelector("#refresh-library");
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "正在重建索引…";
  try {
    await window.medo.clearMetadataCache();
    const batches = [];
    let failedFolderCount = 0;
    for (const folder of [...AppState.musicFolders]) {
      const result = await scanCurrentFolder(folder, true);
      const scan = { key: normalizedWindowsPath(folder), ticket: AppState.folderScanTickets.get(normalizedWindowsPath(folder)) };
      if (!isCurrentFolderScan(scan)) continue;
      if (!result) {
        failedFolderCount += 1;
        continue;
      }
      batches.push({ scan, result });
    }
    const currentBatches = batches.filter(batch => isCurrentFolderScan(batch.scan));
    // Read edits and playlist membership after the last scan has finished.
    const currentTrackIndex = createTrackIndex(AppState.tracks);
    const manualOrder = new Map(AppState.tracks.map((track, index) => [track.id, index]));
    const rebuilt = currentBatches.flatMap(({ result }) => includedLibraryTracks(result.tracks).map(incoming => {
      const current = currentTrackIndex.find(incoming);
      return {
        ...incoming,
        id: current?.id || incoming.id,
        addedAt: current?.addedAt || Date.now(),
        playCount: current?.playCount || 0,
        playlists: current?.playlists || incoming.playlists || [],
        ...(current?.userEditedMetadata ? {
          title: current.title,
          artist: current.artist,
          album: current.album,
          userEditedMetadata: true
        } : {})
      };
    }));
    const scannedFolders = new Set(currentBatches.map(batch => batch.scan.key));
    const rebuiltIds = new Set(rebuilt.map(track => track.id));
    const skippedDirectories = currentBatches.flatMap(({ result }) => result.skippedDirectories || []);
    const retainedIds = retainedScanTrackIds(skippedDirectories);
    // Only a successful scan can replace a folder's existing records.
    const retainedTracks = AppState.tracks.filter((track) =>
      !scannedFolders.has(normalizedWindowsPath(track.sourceDirectory)) ||
      (!rebuiltIds.has(track.id) && retainedIds.has(track.id))
    ).map((track) => ({ ...track, metadataLoaded: false, cover: null }));
    const currentId = AppState.tracks[AppState.currentIndex]?.id;
    AppState.tracks = [...new Map([...retainedTracks, ...rebuilt].map((track) => [track.id, track])).values()];
    if (AppState.librarySort === "manual") AppState.tracks.sort((a, b) => (manualOrder.get(a.id) ?? Infinity) - (manualOrder.get(b.id) ?? Infinity));
    reconcileCurrentTrack(currentId);
    AppState.metadataRequests.clear();
    cancelPendingLyrics();
    const playingTrack = AppState.tracks[AppState.currentIndex];
    const currentLyrics = playingTrack && AppState.lyricsCache.get(playingTrack.id);
    AppState.lyricsCache.clear();
    // Keep the active timeline usable while refreshed tags and lyrics are read.
    if (currentLyrics?.lines?.length) AppState.lyricsCache.set(playingTrack.id, { ...currentLyrics, retryAt: 0 });
    persist();
    render();
    showScanWarnings(skippedDirectories.length, failedFolderCount);
    if (playingTrack) {
      await loadMetadata(playingTrack);
      if (AppState.tracks[AppState.currentIndex] === playingTrack) ensureLyrics(playingTrack);
    }
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

function removeFolder(folder) {
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  const folderKey = normalizedWindowsPath(folder);
  AppState.folderScanTickets.delete(folderKey);
  clearTimeout(AppState.automaticFolderScans.get(folderKey));
  AppState.automaticFolderScans.delete(folderKey);
  AppState.libraryFolderRevision += 1;
  AppState.musicFolders = AppState.musicFolders.filter(item => normalizedWindowsPath(item) !== folderKey);
  const retainedIds = playlistTrackIds();
  syncMusicFolderWatchers();
  AppState.tracks = AppState.tracks.filter((track) => {
    const fromFolder = normalizedWindowsPath(track.sourceDirectory) === folderKey;
    if (!fromFolder) return true;
    const otherFolder = managedFolderForFile(track.path);
    if (otherFolder) {
      track.sourceDirectory = otherFolder;
      return true;
    }
    if (retainedIds.has(track.id) || track.playlists?.length) {
      delete track.sourceDirectory;
      return true;
    }
    return false;
  });
  const validIds = new Set(AppState.tracks.map((track) => track.id));
  AppState.favorites = new Set([...AppState.favorites].filter((id) => validIds.has(id)));
  AppState.recent = AppState.recent.filter((id) => validIds.has(id));
  reconcileCurrentTrack(currentId);
  persist();
  render();
}

async function initializeDefaultLibrary() {
  if (profileReadOnly("medo.tracks")) return;
  if (SettingsStore.get("medo.initialScanComplete") === "true") {
    if (SettingsStore.get("medo.indexSchema") !== "2") {
      await rebuildMusicLibraryIndex();
      SettingsStore.set("medo.indexSchema", "2");
    }
    syncMusicFolderWatchers();
    await scanManagedFoldersIncrementally();
    return;
  }
  try {
    const revision = AppState.libraryFolderRevision;
    const discovered = await window.medo.discoverDefaultLibrary();
    if (!discovered || revision !== AppState.libraryFolderRevision) return;
    if (discovered.folder && !AppState.musicFolders.some((folder) => folder.toLowerCase() === discovered.folder.toLowerCase())) {
      AppState.musicFolders.push(discovered.folder);
    }
    mergeTrackBatch(includedLibraryTracks(discovered.tracks || []));
    for (const imported of discovered.playlists || []) {
      const existing = importedPlaylistAt(imported.path);
      if (existing && Array.isArray(existing.trackIds)) continue;
      const legacyIds = playlistMemberIds(existing);
      const { merged } = mergeTrackBatch(includedLibraryTracks(imported.tracks || []));
      const next = {
        name: uniquePlaylistName(existing?.name || imported.name, existing),
        path: imported.path,
        trackIds: [...new Set([...merged.map(track => track.id), ...legacyIds])]
      };
      if (existing) Object.assign(existing, next);
      else AppState.playlists.push(next);
    }
    repairPlaylistMemberships();
    SettingsStore.set("medo.initialScanComplete", "true");
    SettingsStore.set("medo.indexSchema", "2");
    persist();
    render();
    syncMusicFolderWatchers();
    showScanWarnings(discovered.skippedDirectories?.length);
  } catch {
    // Leave the flag unset so a temporary first-run failure can retry next launch.
  }
}
