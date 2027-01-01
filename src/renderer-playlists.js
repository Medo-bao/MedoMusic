// Renderer playlists. Loaded before renderer.js; shares its application state.

function uniquePlaylistName(name, excluded = null) {
  const used = new Set(AppState.playlists.filter(item => item !== excluded).map(item => item.name.toLocaleLowerCase()));
  let candidate = name;
  let suffix = 2;
  while (used.has(candidate.toLocaleLowerCase())) candidate = `${name} (${suffix++})`;
  return candidate;
}

function repairPlaylistMemberships() {
  if (profileReadOnly("medo.playlists")) return;
  // Existing imports may already share a name. Keep the first and repair
  // subsequent names before rebuilding memberships from their track IDs.
  const seen = new Set(), legacyNames = new Set(), names = new Map();
  let playlistsChanged = false;
  for (const playlist of AppState.playlists) {
    if (seen.has(playlist.name.toLocaleLowerCase())) {
      playlist.name = uniquePlaylistName(playlist.name, playlist);
      playlistsChanged = true;
    }
    seen.add(playlist.name.toLocaleLowerCase());
    if (!Array.isArray(playlist.trackIds)) {
      legacyNames.add(playlist.name);
      continue;
    }
    const ids = [...new Set(playlist.trackIds)].filter(isLibraryTrackId);
    if (ids.length !== playlist.trackIds.length) {
      playlist.trackIds = ids;
      playlistsChanged = true;
    }
    for (const id of ids) {
      if (!names.has(id)) names.set(id, []);
      names.get(id).push(playlist.name);
    }
  }
  let tracksChanged = false;
  for (const track of AppState.tracks) {
    const current = track.playlists || [];
    let memberships = names.get(track.id) || [];
    if (legacyNames.size && current.length) {
      memberships = [...new Set([...current.filter(name => legacyNames.has(name)), ...memberships])];
    }
    if (TrackChanges.setPlaylists(track, memberships)) tracksChanged = true;
  }
  if (playlistsChanged) schedulePersist("playlists");
  if (tracksChanged) schedulePersist("metadata");
}

async function showPlaylistContextMenu(playlistName, favoritesList, event) {
  const playlist = favoritesList ? null : AppState.playlists.find(item => item.name === playlistName);
  if (!favoritesList && !playlist) return;
  const members = (favoritesList ? favoriteTrackIds() : playlistMemberIds(playlist))
    .map(trackById).filter(Boolean);
  const result = await window.MedoMenus.playlist({
    favorites: favoritesList,
    canSave: canSavePlaylistTracks(members, false),
    playlists: AppState.playlists
      .map((playlist) => playlist.name)
      .filter((name) => favoritesList || name !== playlistName)
  }, event);
  if (!result || (playlist && !AppState.playlists.includes(playlist))) return;
  const currentIds = trackPositions();
  const validIds = members.map(track => track.id).filter(id => currentIds.has(id));
  if (!validIds.length && ["play", "play-next", "add-to-playlist", "create-playlist"].includes(result.action)) return;
  if (result.action === "export") {
    await exportPlaylistFile(favoritesList ? "喜欢" : playlist.name, validIds);
  } else if (result.action === "play") {
    replacePlaybackQueue([...validIds]);
    const firstIndex = trackIndexById(validIds[0]);
    if (firstIndex >= 0) playTrack(firstIndex, true);
  } else if (result.action === "play-next") {
    const queueWasEmpty = !AppState.playbackQueueIds.some(id => currentIds.has(id));
    enqueueTracks(validIds, true);
    schedulePersist(["queue", "playback"]);
    if (queueWasEmpty) {
      const firstIndex = trackIndexById(validIds[0]);
      if (firstIndex >= 0) playTrack(firstIndex, true);
    }
  } else if (result.action === "create-playlist") {
    await createPlaylistWithTracks(validIds);
  } else if (result.action === "add-to-playlist") {
    const target = AppState.playlists.find((playlist) => playlist.name === result.playlist);
    if (!target) return;
    if (!addTracksToPlaylist(target, validIds)) return;
    persist(["tracks", "playlists", "playback"]);
    AppEvents.emit("playlists:changed");
  } else if (result.action === "rename") {
    renamePlaylist(playlist.name);
  } else if (result.action === "delete") {
    deletePlaylist(playlist.name);
  }
}

async function exportPlaylistFile(name, ids) {
  const files = ids.map(trackById).filter(track => track?.path)
    .map(({ path, title, artist, duration }) => ({ path, title, artist, duration }));
  try {
    if (await window.medo.exportPlaylist(name, files)) showActionFeedback("已导出 M3U8 歌单");
  } catch {
    showActionFeedback("导出歌单失败，请检查保存位置");
  }
}

function movePlaylistBefore(name, before) {
  const list = AppState.playlists;
  const source = list.findIndex(item => item.name === name);
  const target = list.findIndex(item => item.name === before);
  if (source < 0 || target < 0 || source === target) return;
  const [moved] = list.splice(source, 1);
  list.splice(source < target ? target - 1 : target, 0, moved);
  persist("playlists");
}

function reorderPlaylistTracks(name, reorder) {
  const playlist = AppState.playlists.find(item => item.name === name);
  if (!playlist) return;
  playlist.trackIds = reorder(playlistMemberIds(playlist));
  persist("playlists");
}

function removeTrackFromPlaylists(trackId) {
  AppState.playlists.forEach((playlist) => {
    if (Array.isArray(playlist.trackIds)) playlist.trackIds = playlist.trackIds.filter((id) => id !== trackId);
  });
}

function importedPlaylistAt(filePath) {
  const key = normalizedWindowsPath(filePath);
  return AppState.playlists.find(item => item.path && normalizedWindowsPath(item.path) === key);
}

function saveImportedPlaylist(result, ids, existing = importedPlaylistAt(result.path)) {
  const name = uniquePlaylistName(existing?.name || result.name, existing);
  const trackIds = [...new Set(ids)];
  if (existing) {
    existing.name = name;
    existing.trackIds = trackIds;
    return existing;
  }
  const playlist = { name, path: result.path, trackIds };
  AppState.playlists.push(playlist);
  return playlist;
}

function openPlaylistView(name) {
  setPlaylistPage(name);
  AppEvents.emit("catalog:changed", "navigate");
}

function requestPlaylistName(title, initialName, excluded = null, allowExisting = false) {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "track-info-dialog playlist-name-dialog";
    dialog.setAttribute("aria-labelledby", "playlist-name-title");
    dialog.innerHTML = `
      <form>
        <header class="dialog-heading"><span class="glyph dialog-icon" aria-hidden="true">&#xE8FD;</span><h2 id="playlist-name-title"></h2></header>
        <label>歌单名称<input maxlength="100" aria-describedby="playlist-name-error" required></label>
        <p id="playlist-name-error" role="alert"></p>
        <footer><button type="button">取消</button><button class="primary" type="submit">保存</button></footer>
      </form>`;
    dialog.querySelector("h2").textContent = title;
    const input = dialog.querySelector("input");
    input.value = initialName;
    const message = dialog.querySelector("#playlist-name-error");
    input.addEventListener("input", () => {
      if (!message.textContent) return;
      message.textContent = "";
      input.removeAttribute("aria-invalid");
    });
    let value = null;
    dialog.querySelector('button[type="button"]').onclick = () => dialog.close();
    dialog.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      const duplicate = !allowExisting && AppState.playlists.some(p => p !== excluded && p.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      const error = !name ? "请输入歌单名称" : duplicate ? "已有同名歌单，请换一个名称" : "";
      message.textContent = error;
      input.setAttribute("aria-invalid", String(Boolean(error)));
      if (error) { input.focus(); return; }
      value = name;
      dialog.close();
    };
    dialog.addEventListener("close", () => { removeAfterFade(dialog); resolve(value); }, {once:true});
    showTransientDialog(dialog);
    input.focus(); input.select();
  });
}

// Keep the ordered ID list and the per-track membership mirror in sync for
// UI commands, queue saves and extension requests. Imports repair in batches.
function savePlaylistMembers(playlist, name, trackIds) {
  if (!playlist) {
    playlist = { name, path: null, trackIds };
    AppState.playlists.push(playlist);
    for (const id of trackIds) {
      const track = trackById(id);
      if (track) TrackChanges.addPlaylist(track, name);
    }
    return playlist;
  }
  const previous = playlist.name;
  // Renaming a legacy playlist must leave trackIds absent until order migration.
  const members = Array.isArray(trackIds) ? new Set(trackIds) : null;
  for (const track of AppState.tracks) {
    const included = track.playlists?.includes(previous);
    const wanted = members ? members.has(track.id) : included;
    if (!wanted) TrackChanges.removePlaylist(track, previous);
    else if (name === previous || !included) TrackChanges.addPlaylist(track, name);
    else TrackChanges.setPlaylists(track, track.playlists.map(item => item === previous ? name : item));
  }
  playlist.name = name;
  if (members) playlist.trackIds = trackIds;
  if (previous !== name) updatePlaylistRoute(previous, name);
  return playlist;
}

function removePlaylist(playlist) {
  AppState.playlists = AppState.playlists.filter(item => item !== playlist);
  for (const track of AppState.tracks) TrackChanges.removePlaylist(track, playlist.name);
  updatePlaylistRoute(playlist.name);
  persist(["tracks", "playlists", "playback"]);
  AppEvents.emit("catalog:changed");
}

async function renamePlaylist(playlistName) {
  const playlist = AppState.playlists.find((item) => item.name === playlistName);
  if (!playlist) return;
  const nextName = await requestPlaylistName("重命名歌单", playlist.name, playlist);
  if (!AppState.playlists.includes(playlist)) return;
  if (!nextName || nextName === playlist.name) return;
  savePlaylistMembers(playlist, nextName, playlist.trackIds);
  persist(["tracks", "playlists", "playback"]);
  AppEvents.emit("catalog:changed");
}

function renameCurrentPlaylist() {
  renamePlaylist(AppState.currentPlaylist);
}

async function deletePlaylist(playlistName) {
  const playlist = AppState.playlists.find((item) => item.name === playlistName);
  if (!playlist || !await confirmAction("删除歌单", `删除“${playlist.name}”？本地歌曲文件不会删除。`)) return;
  if (!AppState.playlists.includes(playlist)) return;
  removePlaylist(playlist);
}

function deleteCurrentPlaylist() {
  deletePlaylist(AppState.currentPlaylist);
}

function removePlaylistMembers(playlist, ids) {
  if (!ids.size) return;
  const original = playlistMemberIds(playlist);
  const remaining = original.filter(id => !ids.has(id));
  if (remaining.length === original.length) return;
  const removed = original.filter(id => ids.has(id));
  playlist.trackIds = remaining;
  for (const id of removed) {
    const track = trackById(id);
    if (track) TrackChanges.removePlaylist(track, playlist.name);
  }
  persist(["tracks", "playlists"]);
  AppEvents.emit("catalog:changed");
  showActionFeedback(`已从列表中移除 ${original.length - remaining.length} 首歌曲`, () => {
    if (!AppState.playlists.includes(playlist) || playlist.trackIds !== remaining) {
      showActionFeedback("歌单已更新，无法撤销这次移除");
      return;
    }
    playlist.trackIds = original.filter(isLibraryTrackId);
    for (const id of removed) {
      const track = trackById(id);
      if (track && !track.transient) TrackChanges.addPlaylist(track, playlist.name);
    }
    persist(["tracks", "playlists"]);
    AppEvents.emit("catalog:changed");
    showActionFeedback("已恢复移除的歌曲");
  });
}

function canSavePlaylistTracks(items, notify = true) {
  const allowed = !items.some(track => track?.transient);
  if (!allowed && notify) showActionFeedback("外部歌曲无法保存到歌单，请先导入音乐库");
  return allowed;
}

function addTracksToPlaylist(playlist, ids) {
  const items = ids.map(trackById).filter(Boolean);
  if (!AppState.playlists.includes(playlist) || !items.length || !canSavePlaylistTracks(items)) return false;
  playlist.trackIds = [...new Set([...playlistMemberIds(playlist), ...items.map(track => track.id)])];
  for (const track of items) TrackChanges.addPlaylist(track, playlist.name);
  return true;
}

async function createPlaylistWithTracks(ids) {
  const trackIds = [...new Set(ids)];
  // An empty list is allowed when creating from the playlist overview.
  const resolveMembers = () => {
    if (!trackIds.length) return [];
    const items = trackIds.map(trackById);
    return items.every(Boolean) && canSavePlaylistTracks(items) ? items : null;
  };
  if (!resolveMembers()) return null;
  const name = await requestPlaylistName("创建新播放列表", uniquePlaylistName("新播放列表"));
  if (!name) return null;
  if (!resolveMembers()) return null;
  const playlist = savePlaylistMembers(null, name, trackIds);
  persist(trackIds.length ? ["tracks", "playlists", "playback"] : "playlists");
  AppEvents.emit("playlists:changed");
  showActionFeedback(trackIds.length ? `已创建“${name}”，并添加 ${trackIds.length} 首歌曲` : `已创建“${name}”`);
  return playlist;
}

function updatePlaylistSaveControls() {
  const queue = AppState.playbackQueueIds.map(trackById).filter(Boolean);
  const selected = [...AppState.selectedTrackIds].map(trackById).filter(Boolean);
  for (const [selector, items] of /** @type {const} */ ([["#detail-save-queue", queue], ["#queue-selected", selected]])) {
    const button = document.querySelector(selector);
    const allowed = canSavePlaylistTracks(items, false);
    button.disabled = !items.length || !allowed;
    button.title = allowed ? "" : "外部歌曲无法保存到歌单，请先导入音乐库";
  }
}

async function savePlaybackQueueAsPlaylist() {
  const date = new Date();
  const defaultName = `播放列表${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;

  const queueIds = AppState.playbackQueueIds.filter(id => trackPositions().has(id));
  if (!canSavePlaylistTracks(queueIds.map(trackById))) return;
  if (!queueIds.length) {
    showActionFeedback("当前播放列表为空");
    return;
  }
  const name = await requestPlaylistName("保存为歌单", defaultName, null, true);
  if (!name) return;
  const stillSavable = () => queueIds.every(isLibraryTrackId);
  if (!stillSavable()) return;
  const existing = AppState.playlists.find(playlist => playlist.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (existing) {
    if (!await confirmAction("替换歌单", `“${existing.name}”已存在，是否用当前队列替换？`)) return;
    if (!AppState.playlists.includes(existing) || !stillSavable()) return;
  }
  savePlaylistMembers(existing, name, queueIds);
  showActionFeedback(`已保存 ${queueIds.length} 首到“${name}”`);
  persist(["tracks", "playlists", "playback"]);
  AppEvents.emit("playlists:changed");
}

function validTrackIds(values) {
  const requested = new Set(Array.isArray(values) ? values : []);
  const ids = [...requested];
  if (ids.some(id => trackById(id)?.transient)) throw new Error("external-tracks-cannot-be-saved");
  return ids.filter(isLibraryTrackId);
}

function createPlaylistFromExtension(name, trackIds = []) {
  const normalized = String(name || "").trim();
  if (!normalized || normalized.length > 100) throw new Error("invalid-playlist-name");
  if (AppState.playlists.some((playlist) => playlist.name.toLocaleLowerCase() === normalized.toLocaleLowerCase())) {
    throw new Error("playlist-already-exists");
  }
  const ids = validTrackIds(trackIds);
  const playlist = savePlaylistMembers(null, normalized, ids);
  persist(["tracks", "playlists", "playback"]);
  AppEvents.emit("catalog:changed");
  return playlist;
}

function updatePlaylistFromExtension(currentName, changes = {}) {
  const playlist = AppState.playlists.find((item) => item.name === currentName);
  if (!playlist) throw new Error("playlist-not-found");
  const nextName = changes.newName === undefined ? currentName : String(changes.newName || "").trim();
  if (!nextName || nextName.length > 100) throw new Error("invalid-playlist-name");
  if (nextName !== currentName && AppState.playlists.some((item) => item !== playlist && item.name.toLocaleLowerCase() === nextName.toLocaleLowerCase())) {
    throw new Error("playlist-already-exists");
  }
  const nextIds = changes.trackIds === undefined ? [...playlistMemberIds(playlist)] : validTrackIds(changes.trackIds);
  savePlaylistMembers(playlist, nextName, nextIds);
  persist(["tracks", "playlists", "playback"]);
  AppEvents.emit("catalog:changed");
  return playlist;
}

function deletePlaylistFromExtension(name) {
  const playlist = AppState.playlists.find((item) => item.name === name);
  if (!playlist) throw new Error("playlist-not-found");
  removePlaylist(playlist);
  return { deleted: name };
}
