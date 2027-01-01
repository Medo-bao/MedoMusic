// Route state has one owner. Entering the player preserves the underlying
// page; opening a normal page resets playlist and collection scope by default.
let viewBeforeSettings = null;
let playlistOverviewReturn = null;
const searchInput = document.querySelector("#search-input");
const searchClear = document.querySelector("#search-clear");
let searchTimer = null;

function closePageMenus() {
  window.MedoMenus.close();
  const picker = document.querySelector("#listening-month-picker");
  if (picker.matches(":popover-open")) picker.hidePopover();
}

function setActiveNav(activeButton) {
  document.querySelectorAll(".nav-item[data-view]").forEach(item => {
    item.classList.toggle("active", item === activeButton);
    if (item === activeButton) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

/** @param {string} view @param {{playlist?: string, sort?: string, collection?: MusicCollection}} [options] */
function setPage(view, { playlist = null, sort = AppState.currentSort, collection = null } = {}) {
  if (view !== "settings") viewBeforeSettings = null;
  AppState.currentView = view;
  AppState.currentPlaylist = playlist;
  AppState.currentCollection = collection;
  AppState.currentSort = sort;
  const button = playlist ? null : document.querySelector(`.nav-item[data-view="${CSS.escape(view)}"]`);
  setActiveNav(button);
  for (const pivot of document.querySelectorAll(".pivot")) {
    pivot.classList.toggle("active", pivot.dataset.sort === sort);
  }
}

function setPlayerView(open) {
  if (open) AppState.viewBeforePlayer = AppState.currentView;
  AppState.currentView = open ? "player" : AppState.viewBeforePlayer;
}

function setSearchQuery(text = searchInput.value) {
  clearTimeout(searchTimer);
  if (text !== searchInput.value) searchInput.value = text;
  AppState.query = text.trim().toLowerCase();
}

function enterSettings() {
  setSearchQuery();
  const route = pageRoute();
  if (route.view !== "settings") viewBeforeSettings = route;
  setPage("settings");
}

function leaveSettings() {
  const previous = viewBeforeSettings;
  if (previous && (!previous.playlist || AppState.playlists.some(item => item.name === previous.playlist))) {
    setPage(previous.view, previous);
  } else setPage("library");
}

function setPlaylistPage(name) {
  playlistOverviewReturn = AppState.currentView === "playlists" ? {
    playlist: AppState.playlists.find(item => item.name === name),
    search: document.querySelector("#search-input").value,
    scrollTop: document.querySelector("main").scrollTop
  } : null;
  AppEvents.emit("selection:clear");
  setSearchQuery("");
  setPage("library", { playlist: name, sort: "songs" });
}

function leavePlaylist() {
  const previous = playlistOverviewReturn?.playlist?.name === AppState.currentPlaylist ? playlistOverviewReturn : null;
  playlistOverviewReturn = null;
  if (previous) setSearchQuery(previous.search);
  setPage(previous ? "playlists" : "library");
  return previous;
}

function updatePlaylistRoute(previous, name = null) {
  if (viewBeforeSettings?.playlist === previous) viewBeforeSettings.playlist = name;
  if (AppState.currentPlaylist !== previous) return;
  AppState.currentPlaylist = name;
  if (!name) {
    playlistOverviewReturn = null;
    setActiveNav(document.querySelector('.nav-item[data-view="library"]'));
  }
}

function updateAlbumRoute(track) {
  const collection = AppState.currentCollection;
  if (collection?.type !== "albums" || collection.anchorId !== track.id) return;
  collection.name = track.album || "未知专辑";
  collection.albumArtist = albumArtistName(track);
}

function restoreNavigation(saved) {
  if (!saved || !["library", "recent", "favorites", "playlists", "now", "settings"].includes(saved.view)) return;
  const sort = ["songs", "albums", "artists"].includes(saved.sort) ? saved.sort : "songs";
  const playlist = AppState.playlists.some(item => item.name === saved.playlist) ? saved.playlist : null;
  const missing = saved.playlist && !playlist;
  const collection = !missing && saved.collection && ["albums", "artists"].includes(saved.collection.type) &&
    typeof saved.collection.name === "string" ? saved.collection : null;
  setPage(missing ? "library" : saved.view, { playlist, sort, collection });
  AppState.viewBeforePlayer = AppState.currentView;
}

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
function applySearch(focusFirst = false) {
  setSearchQuery();
  if (AppState.query && AppState.currentView === "settings") setPage("library");
  AppEvents.emit("catalog:changed", undefined, focusFirst && AppState.query ? 0 : undefined);
}
function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applySearch, 100);
}
searchInput.addEventListener("compositionstart", () => clearTimeout(searchTimer));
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
  applySearch(event.key !== "Escape");
  if (event.key === "Escape") return;
  if (!AppState.query) { searchInput.blur(); return; }
  const result = AppState.trackList.querySelector(".row-play, .collection-card, .playlist-overview-item");
  if (result) result.focus();
  else document.querySelector("#empty-state .clear-empty-search")?.focus();
});
