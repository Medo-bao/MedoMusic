// Entry points for shell opens, explicit imports and first-run discovery.
// The library owns track changes and the playlist module owns membership.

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
    const playlist = await window.medo.loadPlaylist(filePath).catch(() => null);
    if (playlist) importPlaylist(playlist);
    else showActionFeedback("无法打开播放列表，请检查文件是否可访问");
  }
  if (audioFiles.length) await openExternalAudioFiles(audioFiles);
}

async function chooseFolder(event) {
  const actions = document.querySelectorAll("#add-folder, #settings-add-folder, #empty-add");
  if ([...actions].some(button => button.hasAttribute("aria-busy"))) return;
  for (const button of actions) {
    button.setAttribute("disabled", "");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const result = await window.medo.chooseFolder();
    if (!result) return;
    reportFolderScan(result);
  } catch {
    showActionFeedback("无法读取所选音乐文件夹，请检查访问权限或连接状态");
  } finally {
    for (const button of actions) {
      button.removeAttribute("disabled");
      button.removeAttribute("aria-busy");
    }
  }
}

async function selectMusicFiles() {
  try {
    return await window.medo.chooseFiles();
  } catch {
    showActionFeedback("无法读取所选文件，请检查文件是否仍在原位置");
    return [];
  }
}

AppEvents.on("playback:no-tracks", () => showActionFeedback("还没有可播放的歌曲", chooseFiles, "添加音乐"));

async function chooseFiles() {
  const incoming = await selectMusicFiles();
  if (!incoming.length) return;
  const previousCount = AppState.tracks.filter((track) => !track.transient).length;
  mergeTracks(incoming);
  const added = AppState.tracks.filter((track) => !track.transient).length - previousCount;
  const skipped = incoming.length - added;
  showActionFeedback(!added ? "所选歌曲已在音乐库中" : `已导入 ${added} 首歌曲` + (skipped ? `，重复跳过 ${skipped} 首` : ""));
}

async function choosePlaylist() {
  try {
    const result = await window.medo.choosePlaylist();
    if (result) importPlaylist(result);
  } catch {
    showActionFeedback("无法读取播放列表，请检查文件是否可访问");
  }
}

function importPlaylist(result) {
  const tracks = mergeTracks(result.tracks, false);
  const playlist = saveImportedPlaylist(result, tracks.map(track => track.id));
  repairPlaylistMemberships();
  openPlaylistView(playlist.name);
  persist(["tracks", "playlists", "playback"]);
}

async function addSongsToCurrentPlaylist() {
  const playlist = AppState.playlists.find(item => item.name === AppState.currentPlaylist);
  if (!playlist) return;
  const newTracks = await selectMusicFiles();
  if (!newTracks.length || !AppState.playlists.includes(playlist)) return;
  const previousIds = new Set(playlistMemberIds(playlist));
  const merged = mergeTracks(newTracks, false);
  if (!addTracksToPlaylist(playlist, merged.map(track => track.id))) return;
  const added = playlist.trackIds.filter(id => !previousIds.has(id)).length;
  showActionFeedback(`已添加 ${added} 首到“${playlist.name}”，重复跳过 ${newTracks.length - added} 首`);
  persist(["tracks", "playlists", "playback"]);
  AppEvents.emit("catalog:changed");
}

// Discovery respects exclusions and preserves legacy members. Only a user
// explicitly opening the list can replace a previously imported order.
function mergeDiscoveredPlaylist(imported, existing) {
  const legacyIds = playlistMemberIds(existing);
  const { merged } = mergeTrackBatch(includedLibraryTracks(imported.tracks || []));
  saveImportedPlaylist(imported, [...merged.map(track => track.id), ...legacyIds], existing);
}

function mergeDiscoveredPlaylists(imports) {
  for (const imported of imports) {
    const existing = importedPlaylistAt(imported.path);
    if (!Array.isArray(existing?.trackIds)) mergeDiscoveredPlaylist(imported, existing);
  }
  repairPlaylistMemberships();
}

async function migratePlaylistOrder() {
  if (profileReadOnly("medo.playlists")) return;
  let changed = false;
  for (const playlist of AppState.playlists.filter((item) => !Array.isArray(item.trackIds))) {
    const result = playlist.path && await window.medo.loadPlaylist(playlist.path).catch(() => null);
    if (!result || !AppState.playlists.includes(playlist) || Array.isArray(playlist.trackIds)) continue;
    mergeDiscoveredPlaylist(result, playlist);
    changed = true;
  }
  if (changed) {
    repairPlaylistMemberships();
    persist(["tracks", "playlists", "playback"]);
    AppEvents.emit("catalog:changed");
  }
}

async function initializeDefaultLibrary() {
  if (profileReadOnly("medo.tracks")) return;
  if (SettingsStore.get("medo.initialScanComplete") === "true") {
    if (SettingsStore.get("medo.indexSchema") !== "2") {
      if (await rebuildMusicLibraryIndex()) SettingsStore.set("medo.indexSchema", "2");
    } else await scanManagedFoldersIncrementally();
    return;
  }
  try {
    const discovered = await discoverDefaultTracks();
    if (!discovered) return;
    mergeDiscoveredPlaylists(discovered.playlists || []);
    SettingsStore.set("medo.initialScanComplete", "true");
    SettingsStore.set("medo.indexSchema", "2");
    persist();
    AppEvents.emit("catalog:changed");
    syncMusicFolderWatchers();
    showScanWarnings(discovered.skippedDirectories?.length);
  } catch {
    // Leave the flag unset so a temporary first-run failure can retry next launch.
  }
}
