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
  const seen = new Set();
  for (const playlist of AppState.playlists) {
    if (seen.has(playlist.name.toLocaleLowerCase())) playlist.name = uniquePlaylistName(playlist.name, playlist);
    seen.add(playlist.name.toLocaleLowerCase());
  }
  const byId = new Map();
  for (const track of AppState.tracks) if (!track.transient) byId.set(track.id, track);
  for (const playlist of AppState.playlists) {
    if (!Array.isArray(playlist.trackIds)) continue;
    playlist.trackIds = [...new Set(playlist.trackIds)].filter(id => byId.has(id));
  }
  const names = new Map();
  for (const playlist of AppState.playlists) {
    for (const id of playlist.trackIds || []) {
      if (!names.has(id)) names.set(id, []);
      names.get(id).push(playlist.name);
    }
  }
  const legacyNames = new Set(AppState.playlists.filter(item => !Array.isArray(item.trackIds)).map(item => item.name));
  for (const track of AppState.tracks) {
    const memberships = names.get(track.id);
    if (!legacyNames.size) {
      if (memberships || !Array.isArray(track.playlists) || track.playlists.length) track.playlists = memberships || [];
    } else {
      track.playlists = [...new Set([...(track.playlists || []).filter(name => legacyNames.has(name)), ...(memberships || [])])];
    }
  }
}

function playlistTrackIds() {
  return new Set(AppState.playlists.flatMap(playlistMemberIds));
}

function playlistMemberIds(playlist) {
  if (!playlist) return [];
  if (Array.isArray(playlist.trackIds)) return playlist.trackIds;
  // Older profiles recorded membership on each track.
  return AppState.tracks.filter(track => !track.transient && track.playlists?.includes(playlist.name)).map(track => track.id);
}

async function showPlaylistContextMenu(playlistName, favoritesList, event) {
  const playlist = favoritesList ? null : AppState.playlists.find(item => item.name === playlistName);
  if (!favoritesList && !playlist) return;
  const byId = new Map(AppState.tracks.map(track => [track.id, track]));
  const members = (favoritesList ? favoriteTrackIds() : playlistMemberIds(playlist))
    .map(id => byId.get(id)).filter(Boolean);
  const result = await window.MedoMenus.playlist({
    favorites: favoritesList,
    canSave: canSavePlaylistTracks(members, false),
    playlists: AppState.playlists
      .map((playlist) => playlist.name)
      .filter((name) => favoritesList || name !== playlistName)
  }, event);
  if (!result || (playlist && !AppState.playlists.includes(playlist))) return;
  const currentIds = new Set(AppState.tracks.map(track => track.id));
  const validIds = members.map(track => track.id).filter(id => currentIds.has(id));
  if (!validIds.length && ["play", "play-next", "add-to-playlist", "create-playlist"].includes(result.action)) return;
  if (result.action === "export") {
    await exportPlaylistFile(favoritesList ? "喜欢" : playlist.name, validIds);
  } else if (result.action === "play") {
    replacePlaybackQueue([...validIds]);
    const firstIndex = AppState.tracks.findIndex((track) => track.id === validIds[0]);
    if (firstIndex >= 0) playTrack(firstIndex, true);
  } else if (result.action === "play-next") {
    const queueWasEmpty = !AppState.playbackQueueIds.some(id => currentIds.has(id));
    enqueueTracks(validIds, true);
    schedulePersist(["queue", "playback"]);
    if (queueWasEmpty) {
      const firstIndex = AppState.tracks.findIndex((track) => track.id === validIds[0]);
      if (firstIndex >= 0) playTrack(firstIndex, true);
    }
  } else if (result.action === "create-playlist") {
    await createPlaylistWithTracks(validIds);
  } else if (result.action === "add-to-playlist") {
    const target = AppState.playlists.find((playlist) => playlist.name === result.playlist);
    if (!target) return;
    if (!addTracksToPlaylist(target, validIds)) return;
    persist(["tracks", "playlists", "playback"]);
    renderPlaylists();
  } else if (result.action === "rename") {
    renamePlaylist(playlist.name);
  } else if (result.action === "delete") {
    deletePlaylist(playlist.name);
  }
}

async function choosePlaylist() {
  try {
    const result = await window.medo.choosePlaylist();
    if (result) importPlaylist(result);
  } catch {
    showActionFeedback("无法读取播放列表，请检查文件是否可访问");
  }
}

async function exportPlaylistFile(name, ids) {
  const byId = new Map(AppState.tracks.map(track => [track.id, track]));
  const files = ids.map(id => byId.get(id)).filter(track => track?.path)
    .map(({ path, title, artist, duration }) => ({ path, title, artist, duration }));
  try {
    if (await window.medo.exportPlaylist(name, files)) showActionFeedback("已导出 M3U8 歌单");
  } catch {
    showActionFeedback("导出歌单失败，请检查保存位置");
  }
}

function importedPlaylistAt(filePath) {
  const key = normalizedWindowsPath(filePath);
  return AppState.playlists.find(item => item.path && normalizedWindowsPath(item.path) === key);
}

function importPlaylist(result) {
  const existing = importedPlaylistAt(result.path);
  const name = uniquePlaylistName(existing?.name || result.name, existing);
  const trackIds = mergeTracks(result.tracks, false).map((track) => track.id);
  if (existing) {
    existing.name = name;
    existing.trackIds = trackIds;
  } else {
    AppState.playlists.push({ name, path: result.path, trackIds });
  }
  repairPlaylistMemberships();
  openPlaylistView(name);
  persist(["tracks", "playlists", "playback"]);
}

function openPlaylistView(name) {
  AppState.playlistOverviewReturn = AppState.currentView === "playlists" ? {
    playlist: AppState.playlists.find(item => item.name === name),
    search: document.querySelector("#search-input").value,
    scrollTop: document.querySelector("main").scrollTop
  } : null;
  AppState.currentPlaylist = name;
  AppState.currentCollection = null;
  AppState.currentView = "library";
  AppState.currentSort = "songs";
  AppState.selectedTrackIds.clear();
  AppState.multiSelectionMode = false;
  clearTimeout(AppState.searchTimer);
  AppState.query = "";
  document.querySelector("#search-input").value = "";
  document.querySelectorAll(".pivot").forEach((item) => {
    item.classList.toggle("active", item.dataset.sort === "songs");
  });
  setActiveNav(null);
  persistNavigation();
  render("navigate");
}

async function addSongsToCurrentPlaylist() {
  const playlist = AppState.playlists.find(item => item.name === AppState.currentPlaylist);
  if (!playlist) return;
  const newTracks = await window.medo.chooseFiles();
  if (!newTracks.length || !AppState.playlists.includes(playlist)) return;
  const previousIds = new Set(playlistMemberIds(playlist));
  const merged = mergeTracks(newTracks, false);
  if (!addTracksToPlaylist(playlist, merged.map(track => track.id))) return;
  const added = playlist.trackIds.filter(id => !previousIds.has(id)).length;
  showActionFeedback(`已添加 ${added} 首到“${playlist.name}”，重复跳过 ${newTracks.length - added} 首`);
  persist(["tracks", "playlists", "playback"]);
  render();
}

function confirmPlaylistAction(title, message, confirmLabel = "确认") {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "track-info-dialog playlist-name-dialog confirm-dialog";
    dialog.setAttribute("aria-labelledby", "playlist-confirm-title");
    dialog.setAttribute("aria-describedby", "playlist-confirm-message");
    dialog.innerHTML = `
      <form method="dialog">
        <header class="dialog-heading"><span class="glyph dialog-icon" aria-hidden="true">&#xE7BA;</span><h2 id="playlist-confirm-title"></h2></header>
        <p id="playlist-confirm-message"></p>
        <footer><button value="cancel" autofocus>取消</button><button class="primary" value="confirm">确认</button></footer>
      </form>`;
    dialog.querySelector("h2").textContent = title;
    dialog.querySelector("p").textContent = message;
    dialog.querySelector('button[value="confirm"]').textContent = confirmLabel;
    dialog.addEventListener("close", () => { removeAfterFade(dialog); resolve(dialog.returnValue === "confirm"); }, {once:true});
    showTransientDialog(dialog);
  });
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
    let value = null;
    dialog.querySelector('button[type="button"]').onclick = () => dialog.close();
    dialog.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      const duplicate = !allowExisting && AppState.playlists.some(p => p !== excluded && p.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      const error = !name ? "请输入歌单名称" : duplicate ? "已有同名歌单，请换一个名称" : "";
      dialog.querySelector("#playlist-name-error").textContent = error;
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

async function renamePlaylist(playlistName) {
  const playlist = AppState.playlists.find((item) => item.name === playlistName);
  if (!playlist) return;
  const nextName = await requestPlaylistName("重命名歌单", playlist.name, playlist);
  if (!AppState.playlists.includes(playlist)) return;
  if (!nextName || nextName === playlist.name) return;
  const previousName = playlist.name;
  playlist.name = nextName;
  AppState.tracks.forEach((track) => {
    if (!track.playlists?.includes(previousName)) return;
    track.playlists = track.playlists.map((name) => name === previousName ? nextName : name);
  });
  if (AppState.currentPlaylist === previousName) AppState.currentPlaylist = nextName;
  persist(["tracks", "playlists", "playback"]);
  render();
}

function renameCurrentPlaylist() {
  renamePlaylist(AppState.currentPlaylist);
}

async function deletePlaylist(playlistName) {
  const playlist = AppState.playlists.find((item) => item.name === playlistName);
  if (!playlist || !await confirmPlaylistAction("删除歌单", `删除“${playlist.name}”？本地歌曲文件不会删除。`)) return;
  if (!AppState.playlists.includes(playlist)) return;
  const deletedName = playlist.name;
  AppState.playlists = AppState.playlists.filter((item) => item !== playlist);
  AppState.tracks.forEach((track) => {
    track.playlists = (track.playlists || []).filter((name) => name !== deletedName);
  });
  if (AppState.currentPlaylist === deletedName) {
    AppState.currentPlaylist = null;
    AppState.currentView = "library";
    setActiveNav(document.querySelector('[data-view="library"]'));
  }
  persist(["tracks", "playlists", "playback"]);
  render();
}

function deleteCurrentPlaylist() {
  deletePlaylist(AppState.currentPlaylist);
}

function canSavePlaylistTracks(items, notify = true) {
  const allowed = !items.some(track => track?.transient);
  if (!allowed && notify) showActionFeedback("外部歌曲无法保存到歌单，请先导入音乐库");
  return allowed;
}

function addTracksToPlaylist(playlist, ids) {
  const byId = new Map(AppState.tracks.map(track => [track.id, track]));
  const items = ids.map(id => byId.get(id)).filter(Boolean);
  if (!AppState.playlists.includes(playlist) || !items.length || !canSavePlaylistTracks(items)) return false;
  playlist.trackIds = [...new Set([...playlistMemberIds(playlist), ...items.map(track => track.id)])];
  for (const track of items) track.playlists = [...new Set([...(track.playlists || []), playlist.name])];
  return true;
}

async function createPlaylistWithTracks(ids) {
  const trackIds = [...new Set(ids)];
  const byId = new Map(AppState.tracks.map(track => [track.id, track]));
  const items = trackIds.map(id => byId.get(id)).filter(Boolean);
  if (!items.length || !canSavePlaylistTracks(items)) return null;
  let initialName = "新播放列表";
  let suffix = 2;
  while (AppState.playlists.some(playlist => playlist.name === initialName)) initialName = `新播放列表 ${suffix++}`;
  const name = await requestPlaylistName("创建新播放列表", initialName);
  if (!name) return null;
  const currentById = new Map(AppState.tracks.map(track => [track.id, track]));
  const currentItems = trackIds.map(id => currentById.get(id));
  if (currentItems.some(track => !track) || !canSavePlaylistTracks(currentItems)) return null;
  const playlist = { name, path: null, trackIds: [] };
  AppState.playlists.push(playlist);
  addTracksToPlaylist(playlist, trackIds);
  persist(["tracks", "playlists", "playback"]);
  renderPlaylists();
  showActionFeedback(`已创建“${name}”，并添加 ${trackIds.length} 首歌曲`);
  return playlist;
}

function updatePlaylistSaveControls() {
  const byId = new Map(AppState.tracks.map(track => [track.id, track]));
  const queue = AppState.playbackQueueIds.map(id => byId.get(id)).filter(Boolean);
  const selected = [...AppState.selectedTrackIds].map(id => byId.get(id)).filter(Boolean);
  for (const [selector, items] of [["#detail-save-queue", queue], ["#queue-selected", selected]]) {
    const button = document.querySelector(selector);
    const allowed = canSavePlaylistTracks(items, false);
    button.disabled = !items.length || !allowed;
    button.title = allowed ? "" : "外部歌曲无法保存到歌单，请先导入音乐库";
  }
}

async function savePlaybackQueueAsPlaylist() {
  const date = new Date();
  const defaultName = `播放列表${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;

  const byId = new Map(AppState.tracks.map(track => [track.id, track]));
  const queueIds = AppState.playbackQueueIds.filter(id => byId.has(id));
  if (!canSavePlaylistTracks(queueIds.map(id => byId.get(id)))) return;
  if (!queueIds.length) {
    showActionFeedback("当前播放列表为空");
    return;
  }
  const name = await requestPlaylistName("保存为歌单", defaultName, null, true);
  if (!name) return;
  const stillSavable = () => queueIds.every(id => AppState.tracks.some(track => track.id === id && !track.transient));
  if (!stillSavable()) return;
  const existing = AppState.playlists.find(playlist => playlist.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (existing) {
    if (!await confirmPlaylistAction("替换歌单", `“${existing.name}”已存在，是否用当前队列替换？`)) return;
    if (!AppState.playlists.includes(existing) || !stillSavable()) return;
    existing.trackIds = [...queueIds];
    AppState.tracks.forEach(track => {
      track.playlists = (track.playlists || []).filter(value => value !== existing.name);
    });
    existing.name = name;
  } else AppState.playlists.push({ name, path: null, trackIds: [...queueIds] });
  showActionFeedback(`已保存 ${queueIds.length} 首到“${name}”`);
  AppState.tracks.forEach((track) => {
    if (!queueIds.includes(track.id)) return;
    track.playlists = [...new Set([...(track.playlists || []), name])];
  });
  persist(["tracks", "playlists", "playback"]);
  renderPlaylists();
}

async function migratePlaylistOrder() {
  if (profileReadOnly("medo.playlists")) return;
  let changed = false;
  for (const playlist of AppState.playlists.filter((item) => !Array.isArray(item.trackIds))) {
    const result = await window.medo.loadPlaylist(playlist.path);
    if (!result || !AppState.playlists.includes(playlist) || Array.isArray(playlist.trackIds)) continue;
    const legacyIds = playlistMemberIds(playlist);
    const { merged } = mergeTrackBatch(includedLibraryTracks(result.tracks));
    playlist.name = uniquePlaylistName(playlist.name || result.name, playlist);
    playlist.trackIds = [...new Set([...merged.map(track => track.id), ...legacyIds])];
    changed = true;
  }
  if (changed) {
    repairPlaylistMemberships();
    persist(["tracks", "playlists", "playback"]);
    render();
  }
}

function validTrackIds(values) {
  const requested = new Set(Array.isArray(values) ? values : []);
  if (AppState.tracks.some(track => track.transient && requested.has(track.id))) throw new Error("external-tracks-cannot-be-saved");
  const known = new Set(AppState.tracks.filter((track) => !track.transient).map((track) => track.id));
  return [...new Set((Array.isArray(values) ? values : []).filter((id) => known.has(id)))];
}

function createPlaylistFromExtension(name, trackIds = []) {
  const normalized = String(name || "").trim();
  if (!normalized || normalized.length > 100) throw new Error("invalid-playlist-name");
  if (AppState.playlists.some((playlist) => playlist.name.toLocaleLowerCase() === normalized.toLocaleLowerCase())) {
    throw new Error("playlist-already-exists");
  }
  const ids = validTrackIds(trackIds);
  AppState.playlists.push({ name: normalized, path: null, trackIds: ids });
  AppState.tracks.forEach((track) => {
    if (ids.includes(track.id)) track.playlists = [...new Set([...(track.playlists || []), normalized])];
  });
  persist(["tracks", "playlists", "playback"]);
  render();
  return AppState.playlists.at(-1);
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
  AppState.tracks.forEach((track) => {
    const names = new Set(track.playlists || []);
    names.delete(currentName);
    if (nextIds.includes(track.id)) names.add(nextName);
    track.playlists = [...names];
  });
  playlist.name = nextName;
  playlist.trackIds = nextIds;
  if (AppState.currentPlaylist === currentName) AppState.currentPlaylist = nextName;
  persist(["tracks", "playlists", "playback"]);
  render();
  return playlist;
}

function deletePlaylistFromExtension(name) {
  const playlist = AppState.playlists.find((item) => item.name === name);
  if (!playlist) throw new Error("playlist-not-found");
  AppState.playlists = AppState.playlists.filter((item) => item !== playlist);
  AppState.tracks.forEach((track) => {
    track.playlists = (track.playlists || []).filter((value) => value !== name);
  });
  if (AppState.currentPlaylist === name) AppState.currentPlaylist = null;
  persist(["tracks", "playlists", "playback"]);
  render();
  return { deleted: name };
}
