// Application startup, page actions, global shortcuts and window state.
let nativeWindowVisible = true;

AppEvents.on("playback:empty", () => {
  if (AppState.currentView === "player") closePlaybackDetail();
});
AppEvents.on("playback:selected", track => {
  try {
    updateNowPlaying(track);
  } catch {
    // Visual metadata, artwork and lyrics are isolated from audio playback.
  }
  if (AppState.currentView === "now") {
    render();
  } else {
    document.querySelectorAll(".track-row").forEach((row) => {
      const active = row.dataset.trackId === track.id;
      row.classList.toggle("active", active);
      if (active) revealSurface(row.querySelector(".row-cover"), { from: "scale(.9)", duration: 230 });
    });
  }
});
AppEvents.on("playback:cleared", () => {
  stopCoverFlight();
  applyCoverTheme(AppState.missingArt);
  updateMiniCoverState();
  document.querySelectorAll(".track-row.active").forEach((row) => row.classList.remove("active"));
  updateProgressDisplay(0, 0);
  document.querySelector("#now-title").textContent = "未选择歌曲";
  document.querySelector("#now-album").textContent = "MedoMusic";
  document.querySelector("#now-title").removeAttribute("title");
  document.querySelector("#now-album").removeAttribute("title");
  document.querySelector("#mini-cover").src = AppState.missingArt;
  updateFavoriteButton();
});

function goBack() {
  if (getPendingDetailClose() && AppState.currentView !== "player") return;
  let overviewReturn = null;
  if (AppState.currentView === "player") {
    closePlaybackDetail();
    return;
  } else if (AppState.selectedTrackIds.size || AppState.multiSelectionMode) {
    clearTrackSelection();
    render();
    animateContentChange();
    return;
  } else if (AppState.currentView === "settings") {
    leaveSettings();
  } else if (AppState.currentCollection) {
    closeCollection();
    return;
  } else if (AppState.currentPlaylist) {
    overviewReturn = leavePlaylist();
  } else if (AppState.currentView !== "library") {
    setPage("library");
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
document.querySelector("#empty-files").addEventListener("click", chooseFiles);
document.querySelector("#empty-add").addEventListener("click", chooseFolder);
document.querySelector("#add-files").addEventListener("click", chooseFiles);
document.querySelector("#header-playlist").addEventListener("click", choosePlaylist);
document.querySelector("#empty-zpl").addEventListener("click", choosePlaylist);
document.querySelector("#shuffle-all").addEventListener("click", () => startShuffledPlayback(true));
document.querySelector("#playlist-shuffle").addEventListener("click", () => startShuffledPlayback());
document.querySelector("#recent-play-count-sort").addEventListener("click", function () {
  AppState.recentSortByPlays = !AppState.recentSortByPlays;
  this.classList.toggle("active", AppState.recentSortByPlays);
  this.setAttribute("aria-pressed", String(AppState.recentSortByPlays));
  persist("settings");
  render(undefined, 0);
  animateContentChange();
});
document.querySelector("#detail-clear-queue").addEventListener("click", (event) => {
  animatePlayerToolButton(event.currentTarget);
  clearPlaybackQueue();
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
  clearTrackSelection();
  render();
});
document.querySelector("#play-selected").addEventListener("click", () => {
  const selected = visibleTracks().filter((track) => AppState.selectedTrackIds.has(track.id));
  if (!selected.length) return;
  replacePlaybackQueue(selected.map((track) => track.id));
  clearTrackSelection();
  playTrack(trackIndexById(AppState.playbackQueueIds[0]), true);
  render();
});
function queueSelectedTracks(playNext) {
  const selected = visibleTracks().filter((track) => AppState.selectedTrackIds.has(track.id)).map((track) => track.id);
  const added = enqueueTracks(selected, playNext);
  showActionFeedback(added ? `已将 ${added} 首歌曲${playNext ? "安排为下一首播放" : "添加到正在播放"}` : "所选歌曲已是当前播放歌曲");
  clearTrackSelection();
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
    clearTrackSelection();
    render();
  });
  list.append(createButton);
  if (AppState.playlists.length) {
    const separator = document.createElement("div");
    separator.setAttribute("role", "separator");
    list.append(separator);
  }
  AppState.playlists.forEach(playlist => {
    const button = document.createElement("button");
    button.type = "button";
    const ids = playlistMemberIds(playlist);
    const cover = document.createElement("img");
    cover.alt = "";
    cover.loading = "lazy";
    cover.src = playlist.cover || trackById(ids[0])?.cover || AppState.missingArt;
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
      clearTrackSelection();
      persist(["tracks", "playlists"]);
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
  clearTrackSelection();
  removePlaylistMembers(playlist, ids);
});
document.querySelector("#playlist-play-all").addEventListener("click", () => {
  const first = visibleTracks()[0];
  if (first) playTrack(trackIndexById(first.id));
});
document.querySelector("#playlist-create").addEventListener("click", async event => {
  const playlist = await createPlaylistWithTracks([]);
  if (!playlist || AppState.currentView !== "playlists") return;
  openPlaylistView(playlist.name);
  if (!event.detail) document.querySelector("#playlist-add-songs").focus({ preventScroll: true });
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
  if (AppState.sidebarCollapsed || sidebarDrag || !event.isPrimary || event.button !== 0) return;
  sidebarDrag = { id: event.pointerId, x: event.clientX, width: AppState.sidebarWidth };
  sidebarResizer.setPointerCapture(event.pointerId);
  document.body.classList.add("resizing-sidebar");
  watchPointerEnd(sidebarResizer, event.pointerId, () => {
    sidebarDrag = null;
    document.body.classList.remove("resizing-sidebar");
    SettingsStore.set("medo.sidebarWidth", String(AppState.sidebarWidth));
  });
});
sidebarResizer.addEventListener("pointermove", event => {
  if (event.pointerId === sidebarDrag?.id) setSidebarWidth(sidebarDrag.width + event.clientX - sidebarDrag.x);
});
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
  setPage(AppState.currentView);
  render("back");
  AppState.trackList.querySelector(`[data-collection-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
document.querySelector("#collection-back").addEventListener("click", closeCollection);
document.querySelector(".controls").addEventListener("click", event => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest("button");
  if (event.detail && button !== playButton) animatePlayerToolButton(button);
});
document.querySelector("#playlists-overview").addEventListener("click", () => {
  if (AppState.currentView === "playlists" && !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
  clearTrackSelection();
  setPage("playlists");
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
});
document.querySelector("#volume-button").addEventListener("click", () => {
  const button = document.querySelector("#volume-button");
  animatePlayerToolButton(button);
  setOutputMuted(!AppState.playbackMuted);
  showVolumeBubble(true);
  schedulePersist("playback");
});
document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
  button.addEventListener("click", () => {
    if (AppState.currentView === button.dataset.view && AppState.currentView !== "settings" && !AppState.currentPlaylist && !AppState.currentCollection &&
        !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
    clearTrackSelection();
    if (button.dataset.view === "settings") {
      const leaving = AppState.currentView === "settings";
      if (leaving) leaveSettings();
      else enterSettings();
      render(leaving ? "back" : "navigate");
      return;
    }
    setPage(button.dataset.view);
    render("navigate");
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
    clearTrackSelection();
    setPage(AppState.currentView, { sort: button.dataset.sort });
    render("navigate");
  });
});
document.querySelector("#library-sort").addEventListener("change", function () {
  setLibrarySort(this.value);
  revealSurface(this.closest(".sort-choice")?.querySelector(".sort-value"), { from: "translateY(4px)" });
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
    if (!event.repeat) togglePlayback();
    return;
  }
  const volumeOffset = event.key === "ArrowUp" ? .05 : event.key === "ArrowDown" ? -.05 : 0;
  if (volumeOffset) {
    event.preventDefault();
    setPlayerVolume(AppState.desiredVolume + volumeOffset);
    return;
  }
  if (!AppState.audio.src || !Number.isFinite(AppState.audio.duration) || AppState.audio.duration <= 0) return;
  const seekOffset = event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
  if (!seekOffset) return;
  event.preventDefault();
  seekPlaybackTo(AppState.audio.currentTime + seekOffset);
});

bindPlaybackEvents();
AppState.audio.addEventListener("timeupdate", () => {
  syncPlaybackVisuals();
  updateLyricsAtTime();
});
AppEvents.on("playback:scrubbed", () => {
  updateProgressDisplay();
  updateLyricsAtTime();
  if (AppState.manualLyricDialog.open) followManualLyricPlayback();
});

window.addEventListener("beforeunload", persist);

function updateBackgroundMode() {
  const background = document.hidden || !nativeWindowVisible;
  if (background === AppState.backgroundMode && document.body.classList.contains("background-mode") === background) return;
  AppState.backgroundMode = background;
  document.body.classList.toggle("background-mode", AppState.backgroundMode);
  syncPlaybackVisuals();
  if (AppState.backgroundMode) {
    pageMotion.stop();
    pauseDetailMotionForBackground();
    suspendLyricPresentation();
    AppState.lyricFollowAnimation?.finish();
  }
  if (!AppState.backgroundMode) {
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
  navigator.mediaSession.setActionHandler("seekto", ({ seekTime }) => {
    if (AppState.audio.src && !AppState.pendingTrackPlayback) seekPlaybackTo(seekTime);
  });
}

repairPlaylistMemberships();
retainCatalogReferences();
retainQueueMembers();
restoreNavigation(loadJson("medo.navigation", null));
applyPlaybackFadeSetting(AppState.playbackFadeEnabled);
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
    setPlayerVolume(AppState.desiredVolume + (command === "volume-up" ? .05 : -.05));
  } else if (command === "toggle-mute") {
    setOutputMuted(!AppState.playbackMuted);
    schedulePersist("playback");
  } else if (command === "set-mode") {
    selectPlaybackMode(value);
  } else if (command === "desktop-lyric-size") {
    applyDesktopLyricSize(value);
  } else if (command === "previous") nextTrack(-1);
  else if (command === "next") nextTrack(1);
  else if (command === "toggle-play") togglePlayback();
  else if (command === "toggle-desktop-lyrics") {
    window.medo.toggleLyricsWindow();
  }
  else if (command === "refresh-lyrics") refreshCurrentLyricsFromNetwork();
  else if (command === "open-settings" || command === "open-desktop-lyric-settings") {
    clearTrackSelection();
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
