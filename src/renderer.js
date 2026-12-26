// Core transport UI, navigation, sidebar/search controls, global event bindings, and startup orchestration.
const playButton = document.querySelector("#play-button");
const progress = document.querySelector("#progress");
const seekPreview = document.querySelector("#seek-preview");
const elapsedLabel = document.querySelector("#current-time");
const durationLabel = document.querySelector("#duration");
let seekPointerX = null;
const favoriteButton = document.querySelector("#favorite-button");
function updatePlayButtonState(playing) {
  document.body.classList.toggle("is-playing", playing);
  if (AppState.manualLyricDialog.open) updateLyricAudioToggle(playing);
  const action = playing ? "暂停" : "播放";
  if (playButton.title === action) return;
  playButton.title = action;
  playButton.setAttribute("aria-label", action);
}

let viewBeforeSettings = null;
let playbackTransitionId = 0;
let nativeWindowVisible = true;
let lastBackgroundUiUpdate = 0;
let lastMediaSessionUpdate = 0;
let volumeBubbleHideTimer = null;
let volumePointerActive = false;
let lastPlaybackStateSave = 0;

function toggleFavorite(id = AppState.tracks[AppState.currentIndex]?.id) {
  const track = AppState.tracks.find(item => item.id === id);
  if (track && (!track.transient || AppState.favorites.has(id))) setTrackFavorite(track, !AppState.favorites.has(id));
}

function syncFavoriteControl(button, track) {
  const active = Boolean(track && AppState.favorites.has(track.id));
  button.disabled = !track || Boolean(track.transient && !active);
  button.classList.toggle("active", active);
  button.setAttribute("aria-pressed", String(active));
  button.title = !track ? "请先选择歌曲" : button.disabled ? "添加到音乐库后可收藏" : active ? "取消收藏" : "收藏";
  button.setAttribute("aria-label", track ? `${button.title} · ${track.title}` : button.title);
  button.textContent = active ? "♥" : "♡";
}

function setTrackFavorite(track, active) {
  if (AppState.favorites.has(track.id) === active) return;
  if (active) AppState.favorites.add(track.id);
  else AppState.favorites.delete(track.id);
  schedulePersist("favorites");
  if (!active && (AppState.currentView === "favorites" || (AppState.currentView === "player" && AppState.viewBeforePlayer === "favorites"))) {
    AppState.selectedTrackIds.delete(track.id);
  }
  if (AppState.currentView === "favorites") {
    const buttons = [...AppState.trackList.querySelectorAll(".row-favorite")];
    const focused = buttons.indexOf(document.activeElement);
    render();
    if (focused >= 0) {
      const remaining = AppState.trackList.querySelectorAll(".row-favorite");
      (remaining[Math.min(focused, remaining.length - 1)] || document.querySelector(".playlist-favorites")).focus({ preventScroll: true });
    }
    return;
  }
  updateFavoriteButton();
  const count = document.querySelector(".playlist-favorites .playlist-count");
  if (count) count.textContent = AppState.favorites.size;
  const button = AppState.trackList.querySelector(`.track-row[data-track-id="${CSS.escape(track.id)}"] .row-favorite`);
  if (button) syncFavoriteControl(button, track);
}

function updateFavoriteButton() {
  syncFavoriteControl(favoriteButton, AppState.tracks[AppState.currentIndex]);
}

function updateMuteButton() {
  const button = document.querySelector("#volume-button");
  const muted = AppState.playbackMuted;
  button.innerHTML = muted ? "&#xE74F;" : "&#xE767;";
  button.title = muted ? "取消静音" : "静音";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(muted));
  button.classList.remove("active");
}

function updatePlayModeButton() {
  const button = document.querySelector("#play-mode-button");
  const modes = {
    "list-once": "列表播放（播放完暂停）",
    sequence: "列表循环",
    shuffle: "随机播放",
    "repeat-one": "单曲循环"
  };
  const current = modes[AppState.playMode] || modes.sequence;
  button.title = current;
  button.setAttribute("aria-label", `播放模式 · ${current}`);
  button.dataset.mode = modes[AppState.playMode] ? AppState.playMode : "sequence";
  button.classList.toggle("active", AppState.playMode !== "list-once");
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function updateRangeGradient(input, ratio) {
  const percent = Math.max(0, Math.min(100, ratio * 100));
  input.style.setProperty("--range-progress", `${percent}%`);
  input.style.setProperty("--range-mid", `${percent / 2}%`);
}

function updateSeekPreview() {
  if (progress.disabled || (seekPointerX === null && !progress.matches(":focus-visible"))) {
    seekPreview.hidden = true;
    return;
  }
  const bounds = progress.getBoundingClientRect();
  const travel = Math.max(1, bounds.width - 14);
  const ratio = seekPointerX === null ? Math.min(1, Math.max(0, AppState.audio.currentTime / AppState.audio.duration)) :
    Math.max(0, Math.min(1, (seekPointerX - bounds.left - 7) / travel));
  const preview = formatTime(ratio * AppState.audio.duration);
  if (seekPreview.textContent !== preview) seekPreview.textContent = preview;
  seekPreview.style.setProperty("--seek-pos", (7 + ratio * travel) + "px");
  seekPreview.hidden = false;
}

function updateProgressDisplay(position = AppState.audio.currentTime, duration = AppState.audio.duration) {
  const available = Number.isFinite(duration) && duration > 0 && !AppState.audio.error;
  const elapsed = available ? Math.min(duration, Math.max(0, position || 0)) : 0;
  const ratio = available ? elapsed / duration : 0;
  progress.disabled = !available;
  progress.value = ratio * 100;
  updateRangeGradient(progress, ratio);
  const current = formatTime(elapsed), end = formatTime(available ? duration : 0);
  if (AppState.manualLyricDialog.open) updateLyricAudioProgress(available, ratio, current, end);
  if (elapsedLabel.textContent !== current) elapsedLabel.textContent = current;
  if (durationLabel.textContent !== end) durationLabel.textContent = end;
  const description = current + " / " + end;
  if (progress.getAttribute("aria-valuetext") !== description) progress.setAttribute("aria-valuetext", description);
  if (!available) seekPreview.hidden = true;
  else if (seekPointerX !== null || document.activeElement === progress) updateSeekPreview();
}

function updateVolumeDisplay() {
  const percent = Math.round(Math.max(0, Math.min(1, AppState.desiredVolume)) * 100);
  const output = document.querySelector("#volume-percent");
  output.textContent = `${percent}%`;
  AppState.volume.setAttribute("aria-valuetext", output.textContent);
  output.style.setProperty("--volume-percent", percent);
  updateRangeGradient(AppState.volume, AppState.desiredVolume);
}

function showVolumeBubble(autoHide = false) {
  const control = document.querySelector(".volume-control");
  clearTimeout(volumeBubbleHideTimer);
  control.classList.add("adjusting");
  if (autoHide) {
    volumeBubbleHideTimer = setTimeout(() => control.classList.remove("adjusting"), 780);
  }
}

function hideVolumeBubble() {
  clearTimeout(volumeBubbleHideTimer);
  volumeBubbleHideTimer = setTimeout(() => document.querySelector(".volume-control").classList.remove("adjusting"), 90);
}

function setActiveNav(activeButton) {
  document.querySelectorAll(".nav-item[data-view]").forEach(item => {
    item.classList.toggle("active", item === activeButton);
    if (item === activeButton) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}
AppEvents.on("feedback:show", (message, undo, actionLabel) => showActionFeedback(message, undo, actionLabel));
AppEvents.on("nav:active", (activeButton) => setActiveNav(activeButton));

function enterSettings() {
  ensureSettingsPanelReady();
  if (AppState.currentView !== "settings" && !(AppState.currentView === "player" && AppState.viewBeforePlayer === "settings")) {
    viewBeforeSettings = {
      view: AppState.currentView,
      playlist: AppState.currentPlaylist,
      collection: AppState.currentCollection,
      navView: document.querySelector(".nav-item[data-view].active")?.dataset.view || null
    };
  }
  AppState.currentPlaylist = null;
  AppState.currentCollection = null;
  AppState.currentView = "settings";
  setActiveNav(document.querySelector('.nav-item[data-view="settings"]'));
}

function leaveSettings() {
  const previous = viewBeforeSettings;
  viewBeforeSettings = null;
  const canRestore = previous && (!previous.playlist || AppState.playlists.some(item => item.name === previous.playlist));
  AppState.currentView = canRestore ? previous.view : "library";
  AppState.currentPlaylist = canRestore ? previous.playlist : null;
  AppState.currentCollection = canRestore ? previous.collection : null;
  const navView = canRestore ? previous.navView : "library";
  setActiveNav(navView ? document.querySelector(`.nav-item[data-view="${navView}"]`) : null);
}

function goBack() {
  if (getPendingDetailClose() && AppState.currentView !== "player") return;
  let overviewReturn = null;
  if (AppState.currentView === "player") {
    closePlaybackDetail();
    return;
  } else if (AppState.selectedTrackIds.size || AppState.multiSelectionMode) {
    AppState.selectedTrackIds.clear();
    AppState.multiSelectionMode = false;
    render();
    animateContentChange();
    return;
  } else if (AppState.currentView === "settings") {
    leaveSettings();
  } else if (AppState.currentCollection) {
    closeCollection();
    return;
  } else if (AppState.currentPlaylist) {
    if (AppState.playlistOverviewReturn?.playlist?.name === AppState.currentPlaylist) overviewReturn = AppState.playlistOverviewReturn;
    AppState.playlistOverviewReturn = null;
    AppState.currentPlaylist = null;
    AppState.currentView = overviewReturn ? "playlists" : "library";
    if (overviewReturn) {
      clearTimeout(AppState.searchTimer);
      searchInput.value = overviewReturn.search;
      AppState.query = overviewReturn.search.trim().toLowerCase();
    }
    setActiveNav(overviewReturn ? null : document.querySelector('[data-view="library"]'));
  } else if (AppState.currentView !== "library") {
    AppState.currentView = "library";
    setActiveNav(document.querySelector('[data-view="library"]'));
  } else {
    return;
  }
  render("back", overviewReturn?.scrollTop);
  if (overviewReturn) {
    AppState.trackList.querySelector(`[data-playlist-name="${CSS.escape(overviewReturn.playlist.name)}"]`)?.focus({ preventScroll: true });
  }
}

async function choosePlaylistCover() {
  if (!AppState.currentPlaylist || AppState.currentCollection) return;
  const playlist = AppState.playlists.find((item) => item.name === AppState.currentPlaylist);
  if (!playlist) return;
  const cover = await window.medo.chooseCover();
  if (!cover || !AppState.playlists.includes(playlist)) return;
  playlist.cover = cover;
  persist("playlists");
  if (AppState.currentView === "playlists" || (AppState.currentView === "library" && AppState.currentPlaylist === playlist.name)) render();
}

document.querySelector("#add-folder").addEventListener("click", chooseFolder);
document.querySelector("#settings-add-folder").addEventListener("click", chooseFolder);
document.querySelector("#refresh-library").addEventListener("click", rebuildMusicLibraryIndex);
document.querySelector("#empty-add").addEventListener("click", chooseFolder);
document.querySelector("#add-files").addEventListener("click", chooseFiles);
document.querySelector("#header-playlist").addEventListener("click", choosePlaylist);
document.querySelector("#empty-zpl").addEventListener("click", choosePlaylist);
document.querySelector("#shuffle-all").addEventListener("click", () => startShuffledPlayback(true));
document.querySelector("#playlist-shuffle").addEventListener("click", () => startShuffledPlayback());
document.querySelector("#recent-play-count-sort").addEventListener("click", (event) => {
  AppState.recentSortByPlays = !AppState.recentSortByPlays;
  event.currentTarget.classList.toggle("active", AppState.recentSortByPlays);
  event.currentTarget.setAttribute("aria-pressed", String(AppState.recentSortByPlays));
  persist("settings");
  render(undefined, 0);
  animateContentChange();
});
document.querySelector("#detail-clear-queue").addEventListener("click", (event) => {
  animatePlayerToolButton(event.currentTarget);
  clearCurrentPlayback();
  replacePlaybackQueue([]);
  AppState.playbackFailedIds.clear();
  AppState.shuffleQueueSignature = "";
  AppState.shuffleRemainingIds = [];
  AppState.shuffleHistoryIds = [];
  AppState.shuffleHistoryIndex = -1;
  AppState.lastPreviousRestartAt = 0;
  AppState.lastPreviousRestartTrackId = null;
  persist(["queue", "playback"]);
  closePlaybackDetail();
});
const lyricRefreshButtons = document.querySelectorAll("#detail-refresh-lyrics, #lyric-quick-refresh");
async function handleLyricRefresh({ currentTarget }) {
  if (!AppState.tracks[AppState.currentIndex] || currentTarget.classList.contains("loading")) return;
  for (const button of lyricRefreshButtons) {
    button.classList.add("loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    await refreshCurrentLyricsFromNetwork();
  } finally {
    for (const button of lyricRefreshButtons) {
      button.classList.remove("loading");
      button.removeAttribute("aria-busy");
    }
  }
  animatePlayerToolButton(currentTarget);
}
for (const button of lyricRefreshButtons) button.addEventListener("click", handleLyricRefresh);
document.querySelector("#cancel-selection").addEventListener("click", () => {
  AppState.selectedTrackIds.clear();
  AppState.multiSelectionMode = false;
  render();
});
document.querySelector("#select-all").addEventListener("click", () => {
  visibleTracks().forEach((track) => AppState.selectedTrackIds.add(track.id));
  render();
});
document.querySelector("#play-selected").addEventListener("click", () => {
  const selected = visibleTracks().filter((track) => AppState.selectedTrackIds.has(track.id));
  if (!selected.length) return;
  replacePlaybackQueue(selected.map((track) => track.id));
  AppState.selectedTrackIds.clear();
  AppState.multiSelectionMode = false;
  playTrack(AppState.tracks.findIndex((track) => track.id === AppState.playbackQueueIds[0]), true);
  render();
});
function queueSelectedTracks(playNext) {
  const selected = visibleTracks().filter((track) => AppState.selectedTrackIds.has(track.id)).map((track) => track.id);
  const added = enqueueTracks(selected, playNext);
  showActionFeedback(added ? `已将 ${added} 首歌曲${playNext ? "安排为下一首播放" : "添加到正在播放"}` : "所选歌曲已是当前播放歌曲");
  AppState.selectedTrackIds.clear();
  AppState.multiSelectionMode = false;
  persist(["queue", "playback"]);
  render();
}
document.querySelector("#next-selected").addEventListener("click", () => queueSelectedTracks(true));
document.querySelector("#append-selected").addEventListener("click", () => queueSelectedTracks(false));
document.querySelector("#queue-selected").addEventListener("click", () => {
  const selected = visibleTracks().filter(track => AppState.selectedTrackIds.has(track.id));
  if (!selected.length || !canSavePlaylistTracks(selected) || document.querySelector(".playlist-picker-dialog[open]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "track-info-dialog playlist-picker-dialog";
  dialog.setAttribute("aria-labelledby", "playlist-picker-title");
  dialog.innerHTML = `
    <form method="dialog">
      <header class="dialog-heading"><span class="glyph dialog-icon" aria-hidden="true">&#xE8FD;</span>
        <div><h2 id="playlist-picker-title">添加到歌单</h2><p></p></div>
      </header>
      <div class="playlist-picker-options"></div>
      <footer><button value="cancel">取消</button></footer>
    </form>`;
  dialog.querySelector("header p").textContent = selected.length === 1 ? selected[0].title : `已选择 ${selected.length} 首歌曲`;
  const list = dialog.querySelector(".playlist-picker-options");
  const createButton = document.createElement("button");
  createButton.type = "button";
  createButton.className = "playlist-picker-create";
  createButton.textContent = "创建新播放列表";
  createButton.setAttribute("aria-label", "创建新播放列表");
  createButton.addEventListener("click", async () => {
    dialog.close();
    const playlist = await createPlaylistWithTracks(selected.map(track => track.id));
    if (!playlist) return;
    AppState.selectedTrackIds.clear();
    AppState.multiSelectionMode = false;
    render();
  });
  list.append(createButton);
  if (AppState.playlists.length) {
    const separator = document.createElement("div");
    separator.setAttribute("role", "separator");
    list.append(separator);
  }
  const byId = new Map(AppState.tracks.map(track => [track.id, track]));
  AppState.playlists.forEach(playlist => {
    const button = document.createElement("button");
    button.type = "button";
    const ids = playlistMemberIds(playlist);
    const cover = document.createElement("img");
    cover.alt = "";
    cover.loading = "lazy";
    cover.src = playlist.cover || byId.get(ids[0])?.cover || AppState.missingArt;
    const name = document.createElement("span");
    name.title = name.textContent = playlist.name;
    const count = document.createElement("small");
    count.textContent = `${ids.length} 首`;
    button.append(cover, name, count);
    button.addEventListener("click", () => {
      if (!AppState.playlists.includes(playlist)) return;
      const existingIds = new Set(playlistMemberIds(playlist));
      const addedCount = selected.filter(track => !existingIds.has(track.id)).length;
      if (!addTracksToPlaylist(playlist, selected.map(track => track.id))) return;
      showActionFeedback(addedCount ? `已添加 ${addedCount} 首到“${playlist.name}”` : "所选歌曲已在该歌单中");
      AppState.selectedTrackIds.clear();
      AppState.multiSelectionMode = false;
      persist();
      dialog.close();
      render();
    });
    list.append(button);
  });
  dialog.addEventListener("close", () => removeAfterFade(dialog), { once: true });
  showTransientDialog(dialog);
});
document.querySelector("#remove-selected").addEventListener("click", () => {
  const playlist = AppState.playlists.find(item => item.name === AppState.currentPlaylist);
  if (!playlist) return;
  const ids = new Set(visibleTracks().filter(track => AppState.selectedTrackIds.has(track.id)).map(track => track.id));
  const originalOrder = [...playlistMemberIds(playlist)];
  showActionFeedback(`已从列表中移除 ${ids.size} 首歌曲`, () => {
    if (!AppState.playlists.includes(playlist)) return;
    const existing = new Set(playlist.trackIds || []);
    const valid = new Set(AppState.tracks.map(track => track.id));
    playlist.trackIds = [...originalOrder.filter(id => valid.has(id) && (ids.has(id) || existing.has(id))),
      ...(playlist.trackIds || []).filter(id => !originalOrder.includes(id))];
    AppState.tracks.forEach(track => {
      if (ids.has(track.id)) track.playlists = [...new Set([...(track.playlists || []), playlist.name])];
    });
    persist();
    render();
    showActionFeedback("已恢复移除的歌曲");
  });
  playlist.trackIds = originalOrder.filter(id => !ids.has(id));
  AppState.tracks.forEach(track => {
    if (ids.has(track.id)) track.playlists = (track.playlists || []).filter(name => name !== playlist.name);
  });
  AppState.selectedTrackIds.clear();
  AppState.multiSelectionMode = false;
  persist();
  render();
});
document.querySelector("#playlist-play-all").addEventListener("click", () => {
  const first = visibleTracks()[0];
  if (first) playTrack(AppState.tracks.findIndex((track) => track.id === first.id));
});
document.querySelector("#playlist-add-songs").addEventListener("click", addSongsToCurrentPlaylist);
document.querySelector("#playlist-export").addEventListener("click", () => {
  const favoriteList = AppState.currentView === "favorites";
  const playlist = AppState.playlists.find(item => item.name === AppState.currentPlaylist);
  if (favoriteList || playlist) exportPlaylistFile(favoriteList ? "喜欢" : playlist.name,
    favoriteList ? favoriteTrackIds() : playlistMemberIds(playlist));
});
document.querySelector("#playlist-rename").addEventListener("click", renameCurrentPlaylist);
document.querySelector("#playlist-delete").addEventListener("click", deleteCurrentPlaylist);
document.querySelector("#detail-save-queue").addEventListener("click", savePlaybackQueueAsPlaylist);
document.querySelector("#playlist-art").addEventListener("click", choosePlaylistCover);
document.querySelector("#open-playback-detail").addEventListener("click", () => {
  if (AppState.currentView === "player") {
    closePlaybackDetail();
    return;
  }
  openPlaybackDetail();
});
document.querySelector("#back-button").addEventListener("click", goBack);
function syncSidebarState() {
  document.querySelector(".app-shell").classList.toggle("sidebar-collapsed", AppState.sidebarCollapsed);
  document.querySelector(".menu-button").setAttribute("aria-expanded", String(!AppState.sidebarCollapsed));
  document.querySelector(".side-search input").inert = AppState.sidebarCollapsed;
  document.querySelector("#search-clear").inert = AppState.sidebarCollapsed;
  document.querySelector("#search-open").tabIndex = AppState.sidebarCollapsed ? 0 : -1;
  document.querySelector(".playlist-list").inert = AppState.sidebarCollapsed;
  sidebarResizer.tabIndex = AppState.sidebarCollapsed ? -1 : 0;
  sidebarResizer.setAttribute("aria-valuenow", String(AppState.sidebarWidth));
}
document.querySelector(".menu-button").addEventListener("click", () => {
  pageMotion.toggleSidebar(() => {
    AppState.sidebarCollapsed = !AppState.sidebarCollapsed;
    syncSidebarState();
  });
  SettingsStore.set("medo.sidebarCollapsed", String(AppState.sidebarCollapsed));
});
const sidebarResizer = document.querySelector("#sidebar-resizer");
let sidebarDrag = null;
function setSidebarWidth(width) {
  pageMotion.stop();
  AppState.sidebarWidth = Math.round(Math.min(360, Math.max(190, width)));
  document.documentElement.style.setProperty("--sidebar-width", `${AppState.sidebarWidth}px`);
  sidebarResizer.setAttribute("aria-valuenow", String(AppState.sidebarWidth));
}
sidebarResizer.addEventListener("pointerdown", (event) => {
  if (AppState.sidebarCollapsed || sidebarDrag || event.button !== 0) return;
  sidebarDrag = { id: event.pointerId, x: event.clientX, width: AppState.sidebarWidth };
  sidebarResizer.setPointerCapture(event.pointerId);
  document.body.classList.add("resizing-sidebar");
});
sidebarResizer.addEventListener("pointermove", event => {
  if (event.pointerId === sidebarDrag?.id) setSidebarWidth(sidebarDrag.width + event.clientX - sidebarDrag.x);
});
function finishSidebarDrag(event) {
  if (event.pointerId !== sidebarDrag?.id) return;
  sidebarDrag = null;
  document.body.classList.remove("resizing-sidebar");
  SettingsStore.set("medo.sidebarWidth", String(AppState.sidebarWidth));
}
["pointerup", "pointercancel", "lostpointercapture"].forEach(type => sidebarResizer.addEventListener(type, finishSidebarDrag));
sidebarResizer.addEventListener("keydown", event => {
  const widths = { ArrowLeft: AppState.sidebarWidth - 10, ArrowRight: AppState.sidebarWidth + 10, Home: 190, End: 360 };
  if (AppState.sidebarCollapsed || !Object.hasOwn(widths, event.key)) return;
  event.preventDefault();
  setSidebarWidth(widths[event.key]);
  SettingsStore.set("medo.sidebarWidth", String(AppState.sidebarWidth));
});
document.querySelector("#window-minimize").addEventListener("click", window.medo.minimizeWindow);
document.querySelector("#window-maximize").addEventListener("click", window.medo.toggleMaximizeWindow);
window.medo.onWindowMaximized((maximized) => {
  const button = document.querySelector("#window-maximize");
  button.classList.toggle("is-maximized", maximized);
  button.title = maximized ? "还原" : "最大化";
  button.setAttribute("aria-label", button.title);
});
document.querySelector("#window-close").addEventListener("click", window.medo.closeWindow);
function closeCollection() {
  if (!AppState.currentCollection) return;
  const { name, albumArtist, format } = AppState.currentCollection;
  const key = collectionCardKey(name, albumArtist, format);
  AppState.currentCollection = null;
  render("back");
  AppState.trackList.querySelector(`[data-collection-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
document.querySelector("#collection-back").addEventListener("click", closeCollection);
playButton.addEventListener("click", togglePlayback);

document.querySelector(".controls").addEventListener("click", event => {
  if (event.detail) animatePlayerToolButton(event.target.closest("button"));
});
document.querySelector("#previous-button").addEventListener("click", () => nextTrack(-1));
document.querySelector("#next-button").addEventListener("click", () => nextTrack(1));
favoriteButton.addEventListener("click", () => toggleFavorite());

document.querySelector("#play-mode-button").addEventListener("click", () => {
  AppState.playMode = AppState.playMode === "list-once" ? "sequence" :
    AppState.playMode === "sequence" ? "shuffle" :
      AppState.playMode === "shuffle" ? "repeat-one" : "list-once";
  SettingsStore.set("medo.playMode", AppState.playMode);
  if (AppState.playMode === "shuffle") {
    AppState.shuffleQueueSignature = "";
    AppState.shuffleRemainingIds = [];
    AppState.shuffleHistoryIds = [];
    AppState.shuffleHistoryIndex = -1;
  }
  updatePlayModeButton();
});
document.querySelector("#playlists-overview").addEventListener("click", () => {
  if (AppState.currentView === "playlists" && !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
  AppState.selectedTrackIds.clear();
  AppState.multiSelectionMode = false;
  AppState.currentPlaylist = null;
  AppState.currentCollection = null;
  AppState.currentView = "playlists";
  setActiveNav(null);
  render("navigate");
});

const lyricTranslationButton = document.querySelector("#lyric-translation-toggle");
lyricTranslationButton.addEventListener("click", () => {
  const track = AppState.tracks[AppState.currentIndex];
  if (!track) return;
  animatePlayerToolButton(lyricTranslationButton);
  if (lyricTranslationButton.classList.contains("active")) {
    hiddenLyricTranslations.add(track.id);
    cancelLyricTranslation();
  } else {
    hiddenLyricTranslations.delete(track.id);
    ensureLyricTranslation(track);
  }
  renderLyrics(track);
});
document.querySelector("#desktop-lyrics-button").addEventListener("click", () => {
  animatePlayerToolButton(document.querySelector("#desktop-lyrics-button"));
  window.medo.toggleLyricsWindow();
  AppState.activeLyricIndex = null;
  updateLyricsAtTime();
});
document.querySelector("#volume-button").addEventListener("click", () => {
  const button = document.querySelector("#volume-button");
  animatePlayerToolButton(button);
  setOutputMuted(!AppState.playbackMuted);
  schedulePersist("playback");
});
window.medo.onLyricsWindowVisibility((visible) => {
  const button = document.querySelector("#desktop-lyrics-button");
  button.classList.toggle("active", visible);
  button.setAttribute("aria-pressed", String(visible));
  if (visible) {
    AppState.activeLyricIndex = null;
    updateLyricsAtTime();
  }
});
const searchInput = document.querySelector("#search-input");
const searchClear = document.querySelector("#search-clear");
function syncSearchControl(view = AppState.currentView) {
  const scope = AppState.currentPlaylist ? "此歌单" : AppState.currentCollection?.type === "albums" ? "此专辑" :
    AppState.currentCollection?.type === "artists" ? "此艺术家的歌曲" :
    ({ playlists: "歌单", favorites: "喜欢的歌曲", recent: showingPlayRanking(view) ? "全库播放榜" : "最近播放", now: "播放队列" })[view] || "音乐库";
  const label = "搜索" + scope;
  searchInput.placeholder = label;
  searchInput.setAttribute("aria-label", label);
  searchClear.hidden = !searchInput.value;
}
function focusSearch() {
  if (AppState.sidebarCollapsed) document.querySelector(".menu-button").click();
  searchInput.focus();
  searchInput.select();
}
document.querySelector("#search-open").addEventListener("click", focusSearch);
function clearSearch() {
  searchInput.value = "";
  applySearch();
  (AppState.sidebarCollapsed ? document.querySelector("#search-open") : searchInput).focus({ preventScroll: true });
}
searchClear.addEventListener("click", clearSearch);
function applySearch() {
  clearTimeout(AppState.searchTimer);
  AppState.query = searchInput.value.trim().toLowerCase();
  if (AppState.query && AppState.currentView === "settings") {
    viewBeforeSettings = null;
    AppState.currentView = "library";
    AppState.currentPlaylist = null;
    AppState.currentCollection = null;
    setActiveNav(document.querySelector('.nav-item[data-view="library"]'));
  }
  render();
}
function scheduleSearch() {
  clearTimeout(AppState.searchTimer);
  AppState.searchTimer = setTimeout(applySearch, 100);
}
searchInput.addEventListener("compositionstart", () => clearTimeout(AppState.searchTimer));
searchInput.addEventListener("compositionend", scheduleSearch);
searchInput.addEventListener("input", event => {
  searchClear.hidden = !searchInput.value;
  if (!event.isComposing) scheduleSearch();
});
searchInput.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229 || !["Escape", "Enter", "ArrowDown"].includes(event.key)) return;
  if (event.key === "ArrowDown" && (!searchInput.value.trim() || event.altKey || event.ctrlKey || event.shiftKey)) return;
  event.preventDefault();
  if (event.key === "Escape") searchInput.value = "";
  applySearch();
  if (event.key === "Escape") return;
  if (!AppState.query) { searchInput.blur(); return; }
  const result = AppState.trackList.querySelector(".row-play, .collection-card, .playlist-overview-item");
  if (result) result.focus();
  else document.querySelector("#empty-state .clear-empty-search")?.focus();
});


document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
  button.addEventListener("click", () => {
    if (AppState.currentView === button.dataset.view && AppState.currentView !== "settings" && !AppState.currentPlaylist && !AppState.currentCollection &&
        !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
    AppState.selectedTrackIds.clear();
    AppState.multiSelectionMode = false;
    if (button.dataset.view === "settings") {
      const leaving = AppState.currentView === "settings";
      if (leaving) leaveSettings();
      else enterSettings();
      render(leaving ? "back" : "navigate");
      return;
    }
    viewBeforeSettings = null;
    AppState.currentPlaylist = null;
    AppState.currentCollection = null;
    AppState.currentView = button.dataset.view;
    render("navigate");
    setActiveNav(button);
  });
});
const pivots = document.querySelector(".pivots");
function syncPivotIndicator() {
  const active = pivots.querySelector(".pivot.active");
  if (!active?.offsetWidth) return;
  pivots.style.setProperty("--pivot-x", `${active.offsetLeft}px`);
  pivots.style.setProperty("--pivot-scale", String(active.offsetWidth / 48));
}
new ResizeObserver(syncPivotIndicator).observe(pivots);
new MutationObserver(syncPivotIndicator).observe(pivots, { subtree: true, attributes: true, attributeFilter: ["class"] });
pivots.querySelectorAll(".pivot").forEach((button) => {
  button.addEventListener("click", () => {
    if (AppState.currentSort === button.dataset.sort && !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
    AppState.selectedTrackIds.clear();
    AppState.currentSort = button.dataset.sort;
    document.querySelectorAll(".pivot").forEach((item) => item.classList.toggle("active", item === button));
    render("navigate");
  });
});
document.querySelector("#library-sort").addEventListener("change", (event) => {
  AppState.librarySort = event.target.value;
  SettingsStore.set("medo.librarySort", AppState.librarySort);
  revealSurface(event.target.closest(".sort-choice")?.querySelector(".sort-value"), { from: "translateY(4px)" });
  render();
  animateContentChange();
});
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || document.querySelector("dialog[open], .glass-menu:popover-open")) return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (AppState.currentView === "player" && isCompactPlaybackDetail() && isDetailQueueDrawerOpen()) {
      closeDetailQueueDrawer();
    } else {
      goBack();
    }
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("input, textarea, select, button, summary, [contenteditable='true'], [role='slider']")) return;
  if (event.key === " " || event.code === "Space") {
    event.preventDefault();
    togglePlayback();
    return;
  }
  const volumeOffset = event.key === "ArrowUp" ? .05 : event.key === "ArrowDown" ? -.05 : 0;
  if (volumeOffset) {
    event.preventDefault();
    AppState.desiredVolume = Math.round(Math.max(0, Math.min(1, AppState.desiredVolume + volumeOffset)) * 100) / 100;
    AppState.volume.value = AppState.desiredVolume;
    ensureAudioProcessing();
    applyOutputVolume();
    updateVolumeDisplay();
    showVolumeBubble(true);
    schedulePersist("playback");
    return;
  }
  if (!AppState.audio.src || !Number.isFinite(AppState.audio.duration) || AppState.audio.duration <= 0) return;
  const seekOffset = event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
  if (!seekOffset) return;
  event.preventDefault();
  seekPlaybackTo(Math.max(0, Math.min(AppState.audio.duration, AppState.audio.currentTime + seekOffset)));
  updateProgressDisplay();
  updateLyricsAtTime();
  schedulePersist("playback");
});

AppState.audio.addEventListener("play", () => {
  const playing = AppState.pendingTrackPlayback?.shouldPlay ?? (!AppState.audio.paused && !AppState.playbackPausePending);
  updatePlayButtonState(playing);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  AppState.activeLyricIndex = null;
  updateLyricsAtTime();
});
AppState.audio.addEventListener("playing", () => {
  if (AppState.playbackFadeEnabled && !AppState.playbackPausePending) setPlaybackFadeTarget(1, .24);
  startListeningTime();
  const track = AppState.tracks[AppState.currentIndex];
  if (!AppState.audio.paused && track && AppState.pendingTrackHistoryId === track.id) {
    AppState.pendingTrackHistoryId = null;
    recordTrackPlayback(track);
  }
});
AppState.audio.addEventListener("seeked", startListeningTime);
AppState.audio.addEventListener("ratechange", accumulateListeningTime);
["pause", "waiting", "seeking", "ended", "emptied", "error", "abort"].forEach(eventName => {
  AppState.audio.addEventListener(eventName, stopListeningTime);
});
AppState.audio.addEventListener("pause", () => {
  if (!AppState.audio.paused) return;
  resetPlaybackFade(0);
  if (AppState.pendingTrackPlayback?.shouldPlay) return;
  updatePlayButtonState(false);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  AppState.activeLyricIndex = null;
  updateLyricsAtTime();
  schedulePersist("playback");
});
AppState.audio.addEventListener("timeupdate", () => {
  accumulateListeningTime();
  syncPlaybackVisuals();
  updateLyricsAtTime();

  if (performance.now() - lastPlaybackStateSave > 5000) {
    lastPlaybackStateSave = performance.now();
    persistPlaybackState();
  }
  if (!AppState.backgroundMode) updateProgressDisplay();
  if ("mediaSession" in navigator && AppState.audio.duration && performance.now() - lastMediaSessionUpdate > 1000) {
    lastMediaSessionUpdate = performance.now();
    try {
      navigator.mediaSession.setPositionState({
        duration: AppState.audio.duration,
        playbackRate: AppState.audio.playbackRate,
        position: Math.min(AppState.audio.currentTime, AppState.audio.duration)
      });
    } catch {}
  }
});
for (const name of ["loadedmetadata", "durationchange", "seeked"]) AppState.audio.addEventListener(name, () => updateProgressDisplay());
for (const name of ["emptied", "error"]) AppState.audio.addEventListener(name, () => updateProgressDisplay(0, 0));
AppState.audio.addEventListener("ended", () => {
  if (AppState.pendingTrackPlayback) return;
  if (AppState.playMode === "repeat-one") return playTrack(AppState.currentIndex, true);
  if (AppState.playMode === "list-once") {
    const queueIndex = AppState.playbackQueueIds.indexOf(AppState.tracks[AppState.currentIndex]?.id);
    if (queueIndex < 0 || queueIndex >= AppState.playbackQueueIds.length - 1) {
      AppState.audio.pause();
      seekPlaybackTo(AppState.audio.duration || 0);
      return;
    }
  }
  nextTrack();
});
AppState.audio.addEventListener("error", () => {
  if (!AppState.pendingTrackPlayback) recoverPlaybackFailure(AppState.tracks[AppState.currentIndex]);
});

progress.addEventListener("input", () => {
  if (progress.disabled) return;
  seekPlaybackTo((Number(progress.value) / 100) * AppState.audio.duration);
  updateProgressDisplay();
});
for (const name of ["pointerenter", "pointermove"]) progress.addEventListener(name, event => {
  seekPointerX = event.clientX;
  updateSeekPreview();
});
for (const name of ["pointerleave", "pointercancel"]) progress.addEventListener(name, () => {
  seekPointerX = null;
  updateSeekPreview();
});
progress.addEventListener("focus", updateSeekPreview);
progress.addEventListener("blur", () => { seekPreview.hidden = true; });
progress.addEventListener("keydown", event => {
  seekPointerX = null;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    seekPlaybackTo(Math.min(AppState.audio.duration, Math.max(0, AppState.audio.currentTime + (event.key === "ArrowLeft" ? -5 : 5))));
    updateProgressDisplay();
  }
  updateSeekPreview();
});
AppState.volume.addEventListener("input", () => {
  AppState.desiredVolume = Number(AppState.volume.value);
  ensureAudioProcessing();
  applyOutputVolume();
  updateVolumeDisplay();
  showVolumeBubble(!volumePointerActive);
  schedulePersist("playback");
});
AppState.volume.addEventListener("pointerdown", () => {
  volumePointerActive = true;
  showVolumeBubble();
});
["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
  AppState.volume.addEventListener(eventName, () => {
    volumePointerActive = false;
    hideVolumeBubble();
  });
});
AppState.volume.addEventListener("keydown", (event) => {
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
    showVolumeBubble();
  }
});
AppState.volume.addEventListener("keyup", hideVolumeBubble);
AppState.volume.addEventListener("blur", hideVolumeBubble);

window.addEventListener("beforeunload", persist);

function updateBackgroundMode() {
  AppState.backgroundMode = document.hidden || !nativeWindowVisible;
  document.body.classList.toggle("background-mode", AppState.backgroundMode);
  syncPlaybackVisuals();
  if (AppState.backgroundMode) {
    pageMotion.stop();
    pauseDetailMotionForBackground();
    suspendLyricPresentation();
    AppState.lyricFollowAnimation?.finish();
  }
  if (!AppState.backgroundMode) {
    lastBackgroundUiUpdate = 0;
    updateProgressDisplay();
    updateListeningTimeDisplay();
    scheduleListeningCalendarRollover();
    if (AppState.currentView === "player") {
      updateLyricsAtTime();
      renderPlaybackDetail();
    } else if (AppState.tracks[AppState.currentIndex]) {
      prepareLyricLayout(AppState.tracks[AppState.currentIndex]);
    }
  }
}
document.addEventListener("visibilitychange", updateBackgroundMode);
window.addEventListener("resize", () => {
  pageMotion.stop();
  handleDetailResize();
});
window.medo.onWindowVisibility((visible) => {
  nativeWindowVisible = visible;
  updateBackgroundMode();
});

if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", requestPlayback);
  navigator.mediaSession.setActionHandler("pause", pausePlayback);
  navigator.mediaSession.setActionHandler("previoustrack", () => nextTrack(-1));
  navigator.mediaSession.setActionHandler("nexttrack", () => nextTrack(1));
}

repairPlaylistMemberships();
restoreNavigation();
applyPlaybackFadeSetting(AppState.playbackFadeEnabled);
updateRangeGradient(progress, 0);
initSettingsStartup();
removeRedundantMusicFolders();
document.querySelector("#toggle-detail-track").classList.add("active");
syncDetailQueue();
updatePlayModeButton();
syncSidebarState();
document.documentElement.style.setProperty("--sidebar-width", `${AppState.sidebarWidth}px`);
render();
scheduleListeningCalendarRollover();
scheduleStartupMaintenance();
restorePlaybackState();
let externalFileTask = Promise.resolve();
window.medo.onOpenFiles((filePaths) => {
  externalFileTask = externalFileTask.then(() => openExternalFiles(filePaths))
    .catch(() => showActionFeedback("无法打开所选文件，请检查文件是否可访问"));
});
if (!profileReadOnly("medo.tracks")) {
  window.medo.onLibraryFolderChanged(scheduleAutomaticFolderScan);
  syncMusicFolderWatchers();
  setInterval(() => scanManagedFoldersIncrementally().catch(() => {}), 120000);
}

window.medo.onTrayCommand(({ command, value }) => {
  if (command === "volume-up" || command === "volume-down") {
    AppState.desiredVolume = Math.max(0, Math.min(1, AppState.desiredVolume + (command === "volume-up" ? 0.05 : -0.05)));
    AppState.volume.value = AppState.desiredVolume;
    ensureAudioProcessing();
    applyOutputVolume();
    updateVolumeDisplay();
    schedulePersist("playback");
  } else if (command === "toggle-mute") {
    setOutputMuted(!AppState.playbackMuted);
    schedulePersist("playback");
  } else if (command === "set-mode") {
    AppState.playMode = value;
    if (AppState.playMode === "shuffle") {
      AppState.shuffleQueueSignature = "";
      AppState.shuffleRemainingIds = [];
      AppState.shuffleHistoryIds = [];
      AppState.shuffleHistoryIndex = -1;
    }
    persist("settings");
    updatePlayModeButton();
  } else if (command === "desktop-lyric-size") {
    applyDesktopLyricSize(value);
  } else if (command === "previous") nextTrack(-1);
  else if (command === "next") nextTrack(1);
  else if (command === "toggle-play") togglePlayback();
  else if (command === "toggle-desktop-lyrics") {
    window.medo.toggleLyricsWindow();
    AppState.activeLyricIndex = null;
    updateLyricsAtTime();
  }
  else if (command === "refresh-lyrics") refreshCurrentLyricsFromNetwork();
  else if (command === "open-settings" || command === "open-desktop-lyric-settings") {
    AppState.selectedTrackIds.clear();
    AppState.multiSelectionMode = false;
    enterSettings();
    render("navigate");
    if (command === "open-desktop-lyric-settings") {
      requestAnimationFrame(() => {
        if (AppState.currentView !== "settings") return;
        const setting = document.querySelector(".desktop-lyric-size-setting");
        setting?.scrollIntoView({ behavior: "smooth", block: "center" });
        document.querySelector("#desktop-lyric-size")?.focus({ preventScroll: true });
      });
    }
  }
});
