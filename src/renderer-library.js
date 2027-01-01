// Renderer library. Loaded before renderer.js; shares its application state.

const folderScanTickets = new Map();
const automaticFolderScans = new Map();
let nextFolderScanTicket = 0;
let libraryFolderRevision = 0;
// Reconciliation marks favorites, history, the queue and playback dirty only
// when a reference actually changes. An index refresh must not overwrite them.
const libraryScanSections = ["tracks", "folders"];

function retireFolderScan(key) {
  folderScanTickets.delete(key);
  clearTimeout(automaticFolderScans.get(key));
  automaticFolderScans.delete(key);
}

// A recursive watch owns all of its descendants, including folders added
// earlier this session. Reassign tracks before saving or showing the new list.
function removeRedundantMusicFolders(commit = true) {
  const unique = new Map();
  for (const folder of AppState.musicFolders) {
    const key = normalizedWindowsPath(folder);
    if (key && !unique.has(key)) unique.set(key, { folder, key });
  }
  const registered = [...unique.values()];
  const retained = registered.filter(({ key }) => !registered.some(parent => key.startsWith(parent.key + "\\")));
  const foldersChanged = retained.length !== AppState.musicFolders.length;
  if (foldersChanged) AppState.musicFolders = retained.map(({ folder }) => folder);
  const retainedKeys = new Set(retained.map(({ key }) => key));
  for (const { key } of registered) if (!retainedKeys.has(key)) retireFolderScan(key);
  let tracksChanged = false;
  for (const track of AppState.tracks) {
    if (!track.sourceDirectory) continue;
    const source = normalizedWindowsPath(track.sourceDirectory);
    if (retainedKeys.has(source)) continue;
    // Also repair entries from older profiles that already lost the child folder.
    const parent = retained.find(({ key }) => source.startsWith(`${key}\\`));
    if (!parent) continue;
    TrackChanges.setSource(track, parent.folder);
    tracksChanged = true;
  }
  if (commit && (foldersChanged || tracksChanged)) persist(libraryScanSections);
}

function syncMusicFolderWatchers() {
  window.medo.setWatchedMusicFolders(AppState.musicFolders);
}

async function scanManagedFoldersIncrementally() {
  // A disconnected volume may have returned since fs.watch last failed.
  syncMusicFolderWatchers();
  let changed = false;
  for (const folder of [...AppState.musicFolders]) {
    const batch = await scanCurrentFolder(folder);
    if (batch?.result) changed = applyFolderScan(batch.result, false, batch.scan) || changed;
  }
  if (changed) { persist(libraryScanSections); AppEvents.emit("catalog:changed"); }
}

function beginFolderScan(folder) {
  const key = normalizedWindowsPath(folder);
  if (!AppState.musicFolders.some(item => normalizedWindowsPath(item) === key)) return null;
  const ticket = ++nextFolderScanTicket;
  folderScanTickets.set(key, ticket);
  return { key, ticket };
}

function isCurrentFolderScan(scan) {
  return scan && folderScanTickets.get(scan.key) === scan.ticket &&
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
    if (!isCurrentFolderScan(scan)) return null;
    const valid = normalizedWindowsPath(result?.folder) === key && Array.isArray(result?.tracks);
    return { scan, result: valid ? result : null };
  })().finally(() => { if (folderScanTasks.get(key) === task) folderScanTasks.delete(key); });
  folderScanTasks.set(key, task);
  return task.promise;
}

function scheduleAutomaticFolderScan(folder) {
  const normalized = normalizedWindowsPath(folder);
  const managedFolder = AppState.musicFolders.find(item => normalizedWindowsPath(item) === normalized);
  if (!managedFolder) return;
  clearTimeout(automaticFolderScans.get(normalized));
  automaticFolderScans.set(normalized, setTimeout(async () => {
    automaticFolderScans.delete(normalized);
    const batch = await scanCurrentFolder(managedFolder, true);
    if (batch?.result) applyFolderScan(batch.result, true, batch.scan);
  }, 500));
}

function managedFolderForFile(filePath) {
  const normalizedFile = normalizedWindowsPath(filePath);
  return AppState.musicFolders.find((folder) => {
    const normalizedFolder = normalizedWindowsPath(folder);
    return normalizedFile === normalizedFolder || normalizedFile.startsWith(`${normalizedFolder}\\`);
  }) || null;
}

async function openExternalAudioFiles(filePaths) {
  const incomingTracks = await window.medo.getExternalTracks(filePaths).catch(() => []);
  if (!incomingTracks?.length) return showActionFeedback("无法打开所选音频，请检查文件是否仍在原位置");

  // Temporary files from an earlier shell-open session never leak into the
  // next queue. Files under a managed folder are promoted into the library
  // immediately, even when that folder has not indexed them yet.
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  AppState.tracks = AppState.tracks.filter((track) => !track.transient);
  reconcileCurrentTrack(currentId);
  const additions = [];
  const index = createTrackIndex(AppState.tracks);
  const queueIds = new Set();
  let libraryChanged = false;
  for (const incoming of incomingTracks) {
    const existing = index.find(incoming);
    const managedFolder = !AppState.excludedLibraryPaths.has(normalizedWindowsPath(incoming.path)) && managedFolderForFile(incoming.path);
    if (existing) {
      if (managedFolder && existing.sourceDirectory !== managedFolder) {
        TrackChanges.setSource(existing, managedFolder);
        libraryChanged = true;
      }
      queueIds.add(existing.id);
      continue;
    }
    const track = TrackChanges.create(incoming, !managedFolder);
    if (managedFolder) {
      TrackChanges.setSource(track, managedFolder);
      libraryChanged = true;
    }
    additions.push(track);
    index.add(track);
    queueIds.add(track.id);
  }

  if (additions.length) AppState.tracks = AppState.tracks.concat(additions);
  replacePlaybackQueue([...queueIds]);
  selectPlaybackMode("sequence", false);
  persist(libraryChanged ? "tracks" : "queue");
  if (libraryChanged && (AppState.currentView === "library" || AppState.currentView === "settings")) AppEvents.emit("catalog:changed");
  const firstIndex = trackIndexById(AppState.playbackQueueIds[0]);
  if (firstIndex >= 0) await playTrack(firstIndex, true);
}

/** @param {readonly Track[]} items */
function createTrackIndex(items) {
  /** @type {Map<string, Track>} */
  const byPath = new Map();
  /** @type {Map<string, Track>} */
  const byId = new Map();
  const add = track => {
    if (track.path) byPath.set(normalizedWindowsPath(track.path), track);
    if (track.id) byId.set(track.id, track);
  };
  items.forEach(add);
  return { add, find: track => track.path ? byPath.get(normalizedWindowsPath(track.path)) : byId.get(track.id) };
}

/** @param {readonly Track[]} newTracks */
function mergeTrackBatch(newTracks) {
  const index = createTrackIndex(AppState.tracks);
  const merged = [], additions = [];
  let changed = false;
  let promoted = false;
  for (const incoming of newTracks) {
    const existing = index.find(incoming);
    if (!existing) {
      const track = TrackChanges.create(incoming);
      additions.push(track);
      index.add(track);
      merged.push(track);
      changed = true;
      continue;
    }
    promoted ||= Boolean(existing.transient);
    const result = TrackChanges.merge(existing, incoming);
    if (result.fileChanged) cancelMetadataRead(existing.id);
    if (result.changed) changed = true;
    merged.push(existing);
  }
  if (additions.length) AppState.tracks = AppState.tracks.concat(additions);
  // A temporary track becomes eligible for saved queues and resume without
  // its ID or the in-memory order changing.
  if (promoted) schedulePersist(["queue", "playback"]);
  return { merged, changed };
}

function includedLibraryTracks(items) {
  if (!AppState.excludedLibraryPaths.size) return items;
  return items.filter(track => !AppState.excludedLibraryPaths.has(normalizedWindowsPath(track.path)));
}

function mergeTracks(newTracks, commit = true) {
  // Explicit file and playlist imports restore previously excluded songs.
  let restored = false;
  const incoming = !AppState.excludedLibraryPaths.size ? newTracks : newTracks.map(track => {
    if (!AppState.excludedLibraryPaths.delete(normalizedWindowsPath(track.path))) return track;
    restored = true;
    const folder = managedFolderForFile(track.path);
    return folder ? { ...track, sourceDirectory: folder } : track;
  });
  const result = mergeTrackBatch(incoming);
  if (commit && (result.changed || restored)) { persist("tracks"); AppEvents.emit("catalog:changed"); }
  return result.merged;
}

function reconcileCurrentTrack(currentId) {
  const indexes = trackPositions();
  retainCatalogReferences();
  AppEvents.emit("catalog:reindexed", indexes);
  retainQueueMembers();
  reconcilePlayback(currentId, indexes);
}

function removeLibraryTrack(trackId) {
  // A folder refresh can replace the item while confirmation is open.
  const currentTrack = trackById(trackId);
  if (!currentTrack) return;
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  if (currentTrack.path && (currentTrack.sourceDirectory || managedFolderForFile(currentTrack.path))) {
    AppState.excludedLibraryPaths.add(normalizedWindowsPath(currentTrack.path));
  }
  AppState.tracks = AppState.tracks.filter((item) => item.id !== trackId);
  removeTrackFromPlaylists(trackId);
  reconcileCurrentTrack(currentId);
  persist(["tracks", "playlists", "playback"]);
  AppEvents.emit("catalog:changed");
}

function setLibrarySort(value) {
  AppState.librarySort = value;
  SettingsStore.set("medo.librarySort", value);
}

function reorderLibraryTracks(visible, ordered) {
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  const previousSort = AppState.librarySort;
  const previous = AppState.tracks;
  const nextSort = AppState.currentCollection ? AppState.librarySort : "manual";
  const base = !AppState.currentCollection && AppState.librarySort !== "manual" && visible.size < AppState.tracks.length
    ? sortLibraryTracks([...AppState.tracks]) : AppState.tracks;
  let slot = 0;
  AppState.tracks = base.map(track => visible.has(track.id) ? visible.get(ordered[slot++]) : track);
  setLibrarySort(nextSort);
  if (visible.size < AppState.tracks.length) {
    const reordered = AppState.tracks;
    showActionFeedback("已调整筛选结果的顺序", () => {
      if (AppState.tracks !== reordered || AppState.tracks.length !== previous.length || AppState.librarySort !== nextSort) {
        showActionFeedback("音乐库已更新，无法撤销这次排序");
        return;
      }
      const playingId = AppState.tracks[AppState.currentIndex]?.id;
      AppState.tracks = previous;
      setLibrarySort(previousSort);
      reconcileCurrentTrack(playingId);
      persist("tracks");
      AppEvents.emit("catalog:changed");
      showActionFeedback("已恢复原来的顺序");
    });
  }
  reconcileCurrentTrack(currentId);
  persist("tracks");
  AppEvents.emit("catalog:changed");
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

function applyFolderScan(result, commit = true, scan = null) {
  if (!result?.folder || !Array.isArray(result.tracks) || (scan && !isCurrentFolderScan(scan))) return false;
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  const folderKey = normalizedWindowsPath(result.folder);
  const managed = managedFolderForFile(result.folder);
  // A child selected under a watched root only refreshes that subtree. Its
  // tracks still belong to the parent, even when the scan reports a child path.
  const owner = managed || result.folder;
  const ownerKey = normalizedWindowsPath(owner);
  const nested = ownerKey !== folderKey;
  if (!scan && managed) retireFolderScan(ownerKey);
  if (!managed) {
    AppState.musicFolders.push(result.folder);
    removeRedundantMusicFolders(false);
    libraryFolderRevision += 1;
    syncMusicFolderWatchers();
  }
  const included = includedLibraryTracks(result.tracks);
  const incoming = result.folder === owner ? included : included.map(track => ({ ...track, sourceDirectory: owner }));
  const incomingIndex = createTrackIndex(incoming);
  const retainedIds = retainedScanTrackIds(result.skippedDirectories);
  const oldLength = AppState.tracks.length;
  const retained = AppState.tracks.filter(track => {
    const source = normalizedWindowsPath(track.sourceDirectory);
    const inScope = source === folderKey || (nested && source === ownerKey &&
      normalizedWindowsPath(track.path).startsWith(folderKey + "\\"));
    return !inScope || incomingIndex.find(track) || retainedIds.has(track.id) || track.playlists?.length;
  });
  const removed = oldLength !== retained.length;
  if (removed) AppState.tracks = retained;
  const changed = mergeTrackBatch(incoming).changed || removed || !managed;
  if (changed) {
    reconcileCurrentTrack(currentId);
    if (commit) { persist(libraryScanSections); AppEvents.emit("catalog:changed"); }
  }
  return changed;
}

function reportFolderScan(result, scan = null) {
  const changed = applyFolderScan(result, true, scan);
  if (result.skippedDirectories?.length) showScanWarnings(result.skippedDirectories.length);
  else showActionFeedback(`扫描到 ${result.tracks.length} 首歌曲，` + (changed ? "音乐库已更新" : "内容没有变化"));
}

async function rescanFolder(folder) {
  const batch = await scanCurrentFolder(folder, true);
  if (!batch || !isCurrentFolderScan(batch.scan)) return;
  syncMusicFolderWatchers();
  if (batch.result) reportFolderScan(batch.result, batch.scan);
  else showScanWarnings(0, 1);
}

async function rebuildMusicLibraryIndex(event) {
  const button = document.querySelector("#refresh-library");
  if (button.disabled) return false;
  const originalText = button.textContent;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = "正在刷新…";
  try {
    const folders = [...AppState.musicFolders];
    const revision = libraryFolderRevision;
    syncMusicFolderWatchers();
    const batches = [];
    let failedFolderCount = 0;
    for (const [index, folder] of folders.entries()) {
      if (folders.length > 1) button.textContent = `刷新中 ${index + 1}/${folders.length}`;
      const batch = await scanCurrentFolder(folder, true);
      if (!batch || !isCurrentFolderScan(batch.scan)) continue;
      if (batch.result) batches.push(batch);
      else failedFolderCount += 1;
    }
    // Keep the offline folder's existing artwork. Clear the shared disk cache only after a complete scan.
    const complete = revision === libraryFolderRevision && batches.length === folders.length &&
      batches.every(({ scan, result }) => isCurrentFolderScan(scan) && !result.skippedDirectories?.length);
    if (complete) await window.medo.clearMetadataCache();
    const currentBatches = batches.filter(batch => isCurrentFolderScan(batch.scan));
    if (folders.length && !currentBatches.length) {
      showScanWarnings(0, failedFolderCount);
      return false;
    }
    // Read edits and playlist membership after the last scan has finished.
    const currentTrackIndex = createTrackIndex(AppState.tracks);
    const manualOrder = trackPositions();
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
    ).map(track => complete ? { ...track, metadataLoaded: false, cover: null } : track);
    const currentId = AppState.tracks[AppState.currentIndex]?.id;
    const nextTracks = [...new Map([...retainedTracks, ...rebuilt].map((track) => [track.id, track])).values()];
    if (AppState.librarySort === "manual") nextTracks.sort((a, b) => (manualOrder.get(a.id) ?? Infinity) - (manualOrder.get(b.id) ?? Infinity));
    AppState.tracks = nextTracks;
    reconcileCurrentTrack(currentId);
    clearMetadataRequests();
    const playingTrack = AppState.tracks[AppState.currentIndex];
    resetLibraryLyrics(playingTrack);
    // A full rebuild can turn external files into permanent library records.
    persist(["tracks", "queue", "playback"]);
    AppEvents.emit("catalog:changed");
    if (skippedDirectories.length || failedFolderCount) showScanWarnings(skippedDirectories.length, failedFolderCount);
    else if (event) showActionFeedback(`音乐库已刷新，共 ${AppState.tracks.filter(track => !track.transient).length} 首歌曲`);
    if (playingTrack) {
      await loadMetadata(playingTrack);
      if (AppState.tracks[AppState.currentIndex] === playingTrack) ensureLyrics(playingTrack);
    }
    return complete && currentBatches.length === folders.length;
  } catch {
    showActionFeedback("刷新音乐库失败，请检查目录和磁盘状态后重试");
    return false;
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    button.textContent = originalText;
  }
}

function removeFolder(folder) {
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  const folderKey = normalizedWindowsPath(folder);
  retireFolderScan(folderKey);
  libraryFolderRevision += 1;
  AppState.musicFolders = AppState.musicFolders.filter(item => normalizedWindowsPath(item) !== folderKey);
  const retainedIds = playlistTrackIds();
  syncMusicFolderWatchers();
  AppState.tracks = AppState.tracks.filter((track) => {
    const fromFolder = normalizedWindowsPath(track.sourceDirectory) === folderKey;
    if (!fromFolder) return true;
    const otherFolder = managedFolderForFile(track.path);
    if (otherFolder) {
      TrackChanges.setSource(track, otherFolder);
      return true;
    }
    if (retainedIds.has(track.id) || track.playlists?.length) {
      TrackChanges.setSource(track, null);
      return true;
    }
    return false;
  });
  reconcileCurrentTrack(currentId);
  persist(["tracks", "folders", "playback"]);
  AppEvents.emit("catalog:changed");
}

// Fence the initial asynchronous scan against folders changed by the user.
async function discoverDefaultTracks() {
  const revision = libraryFolderRevision;
  const discovered = await window.medo.discoverDefaultLibrary();
  if (!discovered || revision !== libraryFolderRevision) return null;
  if (discovered.folder && !AppState.musicFolders.some(folder => normalizedWindowsPath(folder) === normalizedWindowsPath(discovered.folder))) {
    AppState.musicFolders.push(discovered.folder);
    libraryFolderRevision += 1;
  }
  mergeTrackBatch(includedLibraryTracks(discovered.tracks || []));
  removeRedundantMusicFolders(false);
  return discovered;
}
