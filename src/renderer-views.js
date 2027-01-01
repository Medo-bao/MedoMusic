// Library views, virtualized lists/collection walls, metadata loading, selection toolbar, and context menus.
const collectionMetadata = new WeakMap();
let metadataRenderTimer = null;
let draggedTrackId = null;
let metadataObserver = null;
const INITIAL_TRACK_RENDER_LIMIT = 48;
/** @type {(reuse?: boolean) => Map<Track, HTMLDivElement> | void} */
let disposeTrackWindow = () => {};
let draggedPlaylistName = null;
let playlistHeroFrame = null;

function scheduleMetadataRender() {
  if (metadataRenderTimer !== null) return;
  metadataRenderTimer = setTimeout(() => {
    metadataRenderTimer = null;
    render();
  }, 180);
}

function titleForView() {
  if (AppState.currentView === "playlists") return "播放列表";
  if (AppState.currentView === "favorites") return "喜欢";
  if (AppState.currentView === "settings") return "设置";
  if (AppState.currentPlaylist) return AppState.currentPlaylist;
  if (AppState.currentView === "recent") return showingPlayRanking() ? "全库播放榜" : "最近播放";
  if (AppState.currentView === "now") return "正在播放";
  return "我的音乐";
}

let underlayDirty = false;
AppEvents.on("catalog:dirty", () => {
  if (AppState.currentView === "player") underlayDirty = true;
});
AppEvents.on("catalog:changed", (navigation, scrollTop) => render(navigation, scrollTop));
AppEvents.on("detail:visibility", open => {
  applyViewShellState();
  if (open) document.querySelector("#back-button").disabled = false;
});
AppEvents.on("playlists:changed", () => renderPlaylists());
AppEvents.on("favorite:changed", track => {
  if (AppState.currentView === "favorites") return render();
  updateFavoriteButton();
  const count = document.querySelector(".playlist-favorites .playlist-count");
  if (count) count.textContent = String(AppState.favorites.size);
  const button = AppState.trackList.querySelector(`.track-row[data-track-id="${CSS.escape(track.id)}"] .row-favorite`);
  if (button) syncFavoriteControl(button, track);
});
AppEvents.on("metadata:changed", (track, { artistChanged, songChanged, albumChanged }) => {
  const orderByTags = AppState.currentView === "library" && ["az", "artist", "album"].includes(AppState.librarySort);
  const regroup = !AppState.currentPlaylist && ["library", "recent"].includes(AppState.currentView) && (
    (songChanged && (AppState.currentView === "recent" || orderByTags)) ||
    (artistChanged && AppState.currentSort === "artists") ||
    (albumChanged && AppState.currentSort === "albums"));
  if (regroup || (AppState.query && (songChanged || albumChanged))) {
    scheduleMetadataRender();
  }
  updateTrackPresentation(track);
  if (playlistHeroFrame === null && (AppState.currentCollection || AppState.currentPlaylist || AppState.currentView === "favorites")) {
    playlistHeroFrame = requestAnimationFrame(() => {
      playlistHeroFrame = null;
      if (AppState.currentCollection || AppState.currentPlaylist || AppState.currentView === "favorites") renderPlaylistHero(visibleTracks());
    });
  }
  if (AppState.tracks[AppState.currentIndex] === track) updateNowPlaying(track);
});

// Match only literal text and only build marks for labels in the rendered window.
let resultPattern = null;
function resultText(element, text, tooltip = false) {
  if (tooltip) element.title = text;
  element.textContent = text;
  if (!resultPattern || !text || typeof text !== "string") return;
  let offset = 0;
  for (const match of text.matchAll(resultPattern)) {
    if (!offset) element.replaceChildren();
    const mark = document.createElement("mark");
    mark.textContent = match[0];
    element.append(text.slice(offset, match.index), mark);
    offset = match.index + match[0].length;
  }
  if (offset && offset < text.length) element.append(text.slice(offset));
}

function updateRowLabels(row, track) {
  resultText(row.querySelector(".track-title"), track.title, true);
  resultText(row.querySelector(".row-artist"), track.artist || "未知艺术家", true);
  resultText(row.querySelector(".row-album-name"), track.album || "未知专辑", true);
  row.querySelector(".row-leading").setAttribute("aria-label", "选择歌曲 · " + track.title);
  row.querySelector(".row-play").setAttribute("aria-label", "播放 · " + track.title);
  row.querySelector(".row-queue").setAttribute("aria-label", "添加到播放列表 · " + track.title);
}

function updateTrackPresentation(track) {
  document.querySelectorAll(`[data-track-id="${CSS.escape(track.id)}"]`).forEach(element => {
    const cover = element.querySelector(".row-cover, .collection-cover, .playlist-overview-cover");
    if (cover) cover.src = track.cover || AppState.missingArt;
    if (element.classList.contains("track-row")) updateRowLabels(element, track);
  });
}

let sidebarPlaylistState = "";
function renderPlaylists() {
  if (draggedPlaylistName) return;
  const counts = AppState.playlists.map(playlist => playlistMemberIds(playlist).length);
  const state = JSON.stringify([AppState.currentView === "favorites", AppState.currentView === "playlists", AppState.currentPlaylist,
    AppState.favorites.size, AppState.playlists.map(({ name, path }, i) => [name, path, counts[i]])]);
  if (state === sidebarPlaylistState) return;
  sidebarPlaylistState = state;
  const container = document.querySelector("#playlist-list");
  const favoriteSlot = document.querySelector("#playlist-favorite-slot");
  const focused = document.activeElement;
  const focusedName = focused instanceof HTMLElement && container.contains(focused) ? focused.dataset.playlistName : null;
  const likedFocused = favoriteSlot.contains(focused);
  container.innerHTML = "";
  favoriteSlot.innerHTML = "";
  const overview = document.querySelector("#playlists-overview");
  overview.classList.toggle("active", AppState.currentView === "playlists");
  if (AppState.currentView === "playlists") overview.setAttribute("aria-current", "page");
  else overview.removeAttribute("aria-current");
  const liked = document.createElement("button");
  liked.className = `playlist-item playlist-favorites${AppState.currentView === "favorites" ? " active" : ""}`;
  if (AppState.currentView === "favorites") liked.setAttribute("aria-current", "page");
  liked.innerHTML = `<span class="playlist-heart">${AppState.currentView === "favorites" ? "♥" : "♡"}</span><span class="playlist-item-name">喜欢</span><span class="playlist-count"></span>`;
  liked.querySelector(".playlist-count").textContent = String(AppState.favorites.size);
  liked.addEventListener("click", () => {
    if (AppState.currentView === "favorites" && !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
    clearTrackSelection();
    setPage("favorites");
    render("navigate");
  });
  liked.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    showPlaylistContextMenu(null, true, event);
  });
  favoriteSlot.append(liked);
  AppState.playlists.forEach((playlist, index) => {
    const button = document.createElement("button");
    button.className = `playlist-item${AppState.currentPlaylist === playlist.name ? " active" : ""}`;
    if (AppState.currentPlaylist === playlist.name) button.setAttribute("aria-current", "page");
    button.dataset.playlistName = playlist.name;
    button.innerHTML = '<span class="playlist-item-name"></span><span class="playlist-count"></span>';
    button.querySelector(".playlist-item-name").textContent = playlist.name;
    button.querySelector(".playlist-count").textContent = counts[index];
    button.title = playlist.path ? `${playlist.name}\n${playlist.path}` : playlist.name;
    button.addEventListener("click", () => {
      if (AppState.currentPlaylist === playlist.name && !document.querySelector("#search-input").value && !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
      openPlaylistView(playlist.name);
    });
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      showPlaylistContextMenu(playlist.name, false, event);
    });
    attachPlaylistDrag(button, playlist.name);
    container.append(button);
  });
  if (likedFocused) liked.focus({ preventScroll: true });
  else if (focusedName) container.querySelector(`[data-playlist-name="${CSS.escape(focusedName)}"]`)?.focus({ preventScroll: true });
}

function attachPlaylistDrag(button, playlistName) {
  bindListDrag(button, {
    kind: "playlist", scroller: "#playlist-list", row: ".playlist-item[data-playlist-name]", speed: 1440,
    marker: () => "playlist-drag-over",
    begin() {
      draggedPlaylistName = playlistName;
      const preview = document.createElement("div");
      preview.className = "playlist-drag-preview";
      preview.innerHTML = '<span class="glyph">&#xE8FD;</span><strong></strong><span class="glyph drag-grip">&#xE700;</span>';
      preview.querySelector("strong").textContent = playlistName;
      return preview;
    },
    end(target) {
      draggedPlaylistName = null;
      if (target) movePlaylistBefore(playlistName, target.dataset.playlistName);
      renderPlaylists();
    }
  });
}

function renderFolders() {
  const container = document.querySelector("#folder-list");
  const summary = document.querySelector("#folder-summary");
  const counts = new Map();
  for (const track of AppState.tracks) {
    if (!track.sourceDirectory || track.transient) continue;
    const key = normalizedWindowsPath(track.sourceDirectory);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  // Keep active scan buttons, focus and the selected path intact when just the counts changed.
  const rows = container.children;
  const countLabel = folder => `${counts.get(normalizedWindowsPath(folder)) || 0} 首`;
  if (rows.length === AppState.musicFolders.length && rows.length &&
      AppState.musicFolders.every((folder, index) => rows[index].querySelector("small")?.title === folder)) {
    AppState.musicFolders.forEach((folder, index) => {
      rows[index].querySelector(".folder-row-title span").textContent = countLabel(folder);
    });
    return;
  }
  container.replaceChildren();
  summary.textContent = AppState.musicFolders.length
    ? `正在管理 ${AppState.musicFolders.length} 个音乐目录`
    : "尚未添加自动扫描目录";

  if (!AppState.musicFolders.length) {
    const empty = document.createElement("div");
    empty.className = "folder-empty";
    empty.textContent = "添加文件夹后，MedoMusic 会扫描其中的音频文件。";
    container.append(empty);
    return;
  }

  AppState.musicFolders.forEach((folder) => {
    const row = document.createElement("div");
    row.className = "folder-row";
    row.innerHTML = `
      <svg class="folder-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 7a2 2 0 0 1 2-2h5l2.5 2.5H20a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"/>
      </svg>
      <div><div class="folder-row-title"><strong></strong><span></span></div><small></small></div>
      <button class="folder-rescan" type="button">重新扫描</button>
      <button class="folder-remove" type="button">移除</button>
    `;
    const name = folder.split(/[\\/]/).filter(Boolean).pop() || folder;
    const title = row.querySelector("strong");
    title.textContent = title.title = name;
    row.querySelector(".folder-row-title span").textContent = countLabel(folder);
    const path = row.querySelector("small");
    path.textContent = path.title = folder;
    const scan = row.querySelector(".folder-rescan");
    scan.setAttribute("aria-label", "重新扫描 " + folder);
    scan.addEventListener("click", async () => {
      scan.disabled = true;
      scan.setAttribute("aria-busy", "true");
      scan.textContent = "扫描中…";
      try { await rescanFolder(folder); }
      finally {
        scan.disabled = false;
        scan.removeAttribute("aria-busy");
        scan.textContent = "重新扫描";
      }
    });
    const remove = row.querySelector(".folder-remove");
    remove.setAttribute("aria-label", "移除目录 " + folder);
    remove.addEventListener("click", async () => {
      if (!await confirmAction("移除音乐目录", `停止扫描“${folder}”？\n仅由此目录管理的歌曲将从音乐库和喜欢列表中移除，歌单中的歌曲和本地文件会保留。`, "移除目录")) return;
      if (!AppState.musicFolders.includes(folder)) return;
      removeFolder(folder);
      showActionFeedback(`已移除目录“${name}”`);
    });
    container.append(row);
  });
}

function formatCollectionDuration(tracksInView) {
  if (!tracksInView.length) return "0 分钟";
  const seconds = tracksInView.reduce((total, track) => total + (track.duration || 0), 0);
  if (!seconds) return "时长读取中";
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60), minutes = totalMinutes % 60;
  return [hours && hours + " 小时", minutes && minutes + " 分钟"].filter(Boolean).join(" ");
}

function renderPlaylistHero(tracksInView) {
  const hero = document.querySelector("#playlist-hero");
  const favoritesOpen = AppState.currentView === "favorites";
  const active = Boolean(AppState.currentPlaylist || AppState.currentCollection || favoritesOpen) && AppState.currentView !== "settings";
  hero.hidden = !active;
  if (!active) return;
  const playlist = AppState.playlists.find((item) => item.name === AppState.currentPlaylist);
  const firstCover = tracksInView[0]?.cover || null;
  const cover = AppState.currentCollection || favoritesOpen ? firstCover : (playlist?.cover || firstCover);
  const art = document.querySelector("#playlist-art");
  const image = document.querySelector("#playlist-cover");
  setHeroAtmosphere(cover);
  art.classList.toggle("has-cover", Boolean(cover));
  art.classList.toggle("favorite-art", favoritesOpen);
  art.querySelector(".playlist-placeholder").textContent = favoritesOpen ? "\uEB51" : "\uE8FD";
  if (cover) image.src = cover;
  else image.removeAttribute("src");
  art.disabled = Boolean(AppState.currentCollection || favoritesOpen);
  art.setAttribute("aria-disabled", String(art.disabled));
  art.setAttribute("aria-label", art.disabled ? "封面" : "更换封面");
  art.title = art.disabled ? "" : "更换封面";
  const name = document.querySelector("#playlist-name");
  name.textContent = name.title = favoritesOpen ? "喜欢" : (AppState.currentCollection?.name || AppState.currentPlaylist);
  document.querySelector(".playlist-kicker").textContent =
    AppState.currentCollection?.type === "artists" ? "艺术家" : AppState.currentCollection?.type === "albums" ? "专辑" : "播放列表";
  const album = AppState.currentCollection?.type === "albums" ? AppState.currentCollection : null;
  const meta = document.querySelector("#playlist-meta");
  meta.textContent = meta.title =
    [album?.albumArtist, album?.format, `${tracksInView.length} 首歌曲`, formatCollectionDuration(tracksInView)].filter(Boolean).join(" · ");
  const playAll = document.querySelector("#playlist-play-all");
  playAll.disabled = tracksInView.length === 0;
  playAll.lastElementChild.textContent = AppState.query ? "播放结果" : "全部播放";
  const shuffle = document.querySelector("#playlist-shuffle");
  shuffle.hidden = !(AppState.currentPlaylist || favoritesOpen || album);
  shuffle.disabled = tracksInView.length === 0;
  shuffle.title = AppState.query ? "随机播放搜索结果" : "随机播放";
  document.querySelector("#playlist-add-songs").hidden = Boolean(AppState.currentCollection || favoritesOpen);
  document.querySelector("#playlist-export").hidden = Boolean(AppState.currentCollection);
  document.querySelector("#playlist-rename").hidden = Boolean(AppState.currentCollection || favoritesOpen);
  document.querySelector("#playlist-delete").hidden = Boolean(AppState.currentCollection || favoritesOpen);
  document.querySelector("#collection-back").hidden = !AppState.currentCollection;
}

function renderCollectionCards(visible, savedScrollTop) {
  const baseGroups = new Map();
  visible.forEach((track) => {
    const name = AppState.currentSort === "artists"
      ? (track.artist || "未知艺术家")
      : (track.album || "未知专辑");
    const key = AppState.currentSort === "albums" ? JSON.stringify([name, albumArtistName(track).toLowerCase()]) : name;
    if (!baseGroups.has(key)) baseGroups.set(key, { name, tracks: [] });
    baseGroups.get(key).tracks.push(track);
  });
  const groups = [];
  for (const { name, tracks: groupTracks } of baseGroups.values()) {
    if (AppState.currentSort !== "albums" || groupTracks.length < 2 || !albumHasFormatEditions(groupTracks)) {
      groups.push({ name, tracks: groupTracks, format: null });
      continue;
    }
    const formatGroups = new Map();
    groupTracks.forEach((track) => {
      const format = String(track.format || "其他").toUpperCase();
      if (!formatGroups.has(format)) formatGroups.set(format, []);
      formatGroups.get(format).push(track);
    });
    formatGroups.forEach((formatTracks, format) => {
      groups.push({ name, tracks: formatTracks, format });
    });
  }
  if (AppState.currentSort === "albums" && AppState.currentView === "library" && AppState.librarySort !== "manual") {
    const compare = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" }).compare;
    // For date order the incoming songs are newest first, including within each edition.
    const newest = group => group.tracks[0].createdAt || group.tracks[0].addedAt || 0;
    groups.sort((a, b) => {
      if (AppState.librarySort === "added") return newest(b) - newest(a);
      const byName = compare(a.name, b.name);
      const byArtist = compare(albumArtistName(a.tracks[0]), albumArtistName(b.tracks[0]));
      return (AppState.librarySort === "artist" ? byArtist || byName : byName || byArtist) || compare(a.format || "", b.format || "");
    });
  }
  const unit = AppState.currentSort === "albums" ? " 张专辑" : " 位艺术家";
  document.querySelector("#track-count").textContent = groups.length + unit + " · " + visible.length + " 首";
  const compact = AppState.displayMode === "compact";
  AppState.trackList.classList.add(compact ? "collection-list" : "collection-grid", `collection-${AppState.currentSort}`);
  const isRecent = AppState.currentView === "recent";
  const createCard = group => {
    const { name, tracks: groupTracks, format } = group;
    const representative = groupTracks.find((track) => track.cover) || groupTracks[0];
    const card = document.createElement("button");
    card.className = "collection-card";
    card.dataset.trackId = representative.id;
    card.dataset.collectionKey = collectionCardKey(name, AppState.currentSort === "albums" ? albumArtistName(representative) : "", format);
    const subtitle = AppState.currentSort === "artists"
      ? compact ? `${new Set(groupTracks.map(track => track.album || "未知专辑")).size} 张专辑` : `${groupTracks.length} 首歌曲`
      : [albumArtistName(representative), format].filter(Boolean).join(" · ");
    card.innerHTML = `<img class="collection-cover" alt="" loading="lazy" decoding="async"><strong></strong><small></small>`;
    card.querySelector("img").src = representative.cover || AppState.missingArt;
    resultText(card.querySelector("strong"), name);
    resultText(card.querySelector("small"), isRecent
      ? `${subtitle} · ${groupTracks.reduce((total, track) => total + recentPlayCount(track), 0)} 次播放`
      : subtitle);
    if (compact) {
      const count = document.createElement("span");
      count.className = "collection-count";
      count.textContent = `${groupTracks.length} 首歌曲`;
      const arrow = document.createElement("span");
      arrow.className = "collection-open glyph";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "\uE76C";
      card.append(count, arrow);
    }
    card.title = name + " · " + subtitle;
    card.addEventListener("click", event => {
      const collection = { type: AppState.currentSort, name, format,
        ...(AppState.currentSort === "albums" ? { albumArtist: albumArtistName(representative), anchorId: representative.id } : {}) };
      setPage(AppState.currentView, { collection });
      render("navigate");
      if (!event.detail) document.querySelector("#playlist-play-all").focus({ preventScroll: true });
    });
    if (groupTracks.some(track => !track.metadataLoaded)) {
      collectionMetadata.set(card, { tracks: groupTracks, next: 0, visible: false, loading: false });
      metadataObserver.observe(card);
    }
    return card;
  };
  // A short wall is cheaper to lay out directly than to measure and window.
  if (groups.length <= 128) {
    AppState.trackList.append(...groups.map(createCard));
    bindCardNavigation();
    return;
  }
  windowCollectionCards(groups, createCard, savedScrollTop);
}

function gridTarget(event, index, count, columns, pageRows) {
  if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return null;
  const jump = Math.max(1, pageRows) * columns;
  const target = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - columns,
    ArrowDown: index + columns, PageUp: index - jump, PageDown: index + jump,
    Home: 0, End: count - 1, Tab: index + (event.shiftKey ? -1 : 1) }[event.key];
  if (target === undefined || (event.key === "Tab" && (target < 0 || target >= count))) return null;
  event.preventDefault();
  if (target < 0 && AppState.query && event.key === "ArrowUp") {
    focusSearch();
    return null;
  }
  return Math.min(count - 1, Math.max(0, target));
}

function bindCardNavigation() {
  const list = AppState.trackList;
  const navigate = event => {
    const card = event.target.closest(".collection-card, .playlist-overview-item");
    if (!card || event.key === "Tab") return;
    const style = getComputedStyle(list);
    const columns = style.gridTemplateColumns.split(" ").length;
    const stride = card.offsetHeight + parseFloat(style.rowGap);
    const index = Array.prototype.indexOf.call(list.children, card);
    const next = gridTarget(event, index, list.children.length, columns, Math.floor(list.closest("main").clientHeight / stride));
    if (next === null) return;
    const target = list.children[next];
    if (!(target instanceof HTMLElement)) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", behavior: "instant" });
  };
  list.addEventListener("keydown", navigate);
  disposeTrackWindow = () => list.removeEventListener("keydown", navigate);
}

// Keep native grid sizing (including UI zoom and compact mode). Absolute grid
// children use their real column as a containing block, even for a distant row.
function windowCollectionCards(groups, createCard, savedScrollTop) {
  const main = document.querySelector("main");
  const cards = new Map();
  let columns = 1, stride = 0, padding = 0, listTop = 0, frame = null;
  let first = -1, end = -1;
  AppState.trackList.classList.add("collection-window");
  function mount(index) {
    const card = createCard(groups[index]);
    card.dataset.index = index;
    card.style.gridColumn = "1 / 2";
    const next = Math.min(...[...cards.keys()].filter(key => key > index));
    AppState.trackList.insertBefore(card, cards.get(next) || null);
    cards.set(index, card);
    return card;
  }
  function show(scrollTop, force = false) {
    const row = Math.max(0, Math.floor((scrollTop - listTop - padding) / stride));
    const start = Math.max(0, row - 2) * columns;
    const stop = Math.min(groups.length, (row + Math.ceil(main.clientHeight / stride) + 3) * columns);
    if (start === first && end === stop && !force) return;
    first = start;
    end = stop;
    for (const [index, card] of cards) {
      if ((index >= first && index < end) || card === document.activeElement || card.matches(":active")) continue;
      metadataObserver.unobserve(card);
      card.remove();
      cards.delete(index);
    }
    for (let i = first; i < end; i++) if (!cards.has(i)) mount(i);
    for (const [index, card] of cards) {
      const column = index % columns + 1;
      card.style.gridColumn = `${column} / ${column + 1}`;
      card.style.top = (padding + Math.floor(index / columns) * stride) + "px";
    }
  }
  function measure(initial = false) {
    if (!AppState.trackList.getClientRects().length) return;
    const style = getComputedStyle(AppState.trackList);
    const width = style.gridTemplateColumns.split(" ").length;
    const gap = parseFloat(style.rowGap);
    const oldRow = stride ? Math.floor((main.scrollTop - listTop - padding) / stride) : 0;
    const anchor = oldRow * columns;
    const changed = columns !== width;
    columns = width;
    padding = parseFloat(style.paddingTop);
    stride = cards.values().next().value.offsetHeight + gap;
    listTop = AppState.trackList.getBoundingClientRect().top - main.getBoundingClientRect().top - main.clientTop + main.scrollTop;
    AppState.trackList.style.height = (Math.ceil(groups.length / columns) * stride - gap + padding + parseFloat(style.paddingBottom)) + "px";
    if (initial) main.scrollTop = savedScrollTop;
    else if (changed && oldRow > 0) main.scrollTop = listTop + padding + Math.floor(anchor / columns) * stride;
    show(main.scrollTop, true);
  }
  const scroll = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => { frame = null; show(main.scrollTop); });
  };
  function navigate(event) {
    const card = event.target.closest(".collection-card");
    if (!card) return;
    const next = gridTarget(event, Number(card.dataset.index), groups.length, columns, Math.floor(main.clientHeight / stride));
    if (next === null) return;
    const top = listTop + padding + Math.floor(next / columns) * stride;
    if (top < main.scrollTop) main.scrollTop = top;
    else if (top + stride > main.scrollTop + main.clientHeight) main.scrollTop = top + stride - main.clientHeight;
    show(main.scrollTop);
    cards.get(next)?.focus({ preventScroll: true });
  }
  mount(0);
  measure(true);
  const resize = new ResizeObserver(() => measure());
  resize.observe(main);
  resize.observe(AppState.trackList);
  main.addEventListener("scroll", scroll, { passive: true });
  AppState.trackList.addEventListener("keydown", navigate);
  disposeTrackWindow = () => {
    resize.disconnect();
    cancelAnimationFrame(frame);
    main.removeEventListener("scroll", scroll);
    AppState.trackList.removeEventListener("keydown", navigate);
  };
}

function applyViewShellState() {
  persistNavigation();
  updateMiniCoverState();
  const playbackDetailOpen = AppState.currentView === "player";
  const pageView = playbackDetailOpen ? AppState.viewBeforePlayer : AppState.currentView;
  const settingsOpen = pageView === "settings";
  syncSearchControl(pageView);
  const main = document.querySelector("main");
  const showingDetail = playbackDetailOpen || main.classList.contains("playback-detail-closing");
  document.querySelector("#playlist-overview-actions").hidden = pageView !== "playlists";
  main.inert = showingDetail;
  document.querySelector(".sidebar").inert = showingDetail;
  document.querySelector("#playback-detail").inert = !playbackDetailOpen;
  document.querySelectorAll(".player-right .detail-panel-toggle, #lyric-translation-toggle").forEach(button => {
    button.inert = !playbackDetailOpen;
  });
  main.classList.toggle("settings-open", settingsOpen);
  main.classList.toggle("playlist-open", Boolean(AppState.currentPlaylist || AppState.currentCollection || pageView === "favorites") && !settingsOpen);
  main.classList.toggle("playlists-open", pageView === "playlists");
  main.classList.toggle("now-open", pageView === "now");
  main.classList.toggle("playback-detail-open", showingDetail);
  document.body.classList.toggle("playback-detail-active", showingDetail);
  if (!showingDetail) {
    cancelDetailVisuals();
    clearLyricTrails();
  }
  document.body.classList.toggle("settings-view", settingsOpen);
  document.querySelector("#recent-listening-summary").hidden = pageView !== "recent" || Boolean(AppState.currentPlaylist || AppState.currentCollection);
  updateListeningTimeDisplay();
  syncPlaybackVisuals();
  if (!playbackDetailOpen) finishDetailAtmosphere();
  return { main, settingsOpen, playbackDetailOpen };
}

// A metadata refresh, queue change or play-count update can replace the
// focused button. Restore only on this page, never across navigation or dialogs.
function restoreResultFocus(button) {
  if (!button || document.activeElement !== document.body) return;
  const list = AppState.trackList;
  const row = button.closest(".track-row");
  let target;
  if (row) {
    const next = list.querySelector(`.track-row[data-track-id="${CSS.escape(row.dataset.trackId)}"]`) ||
      list.querySelector(`.track-row[data-index="${row.dataset.index}"]`) || list.querySelector(".track-row:last-child");
    target = next?.querySelector("." + button.classList[0] + ":enabled") || next?.querySelector(".row-play");
    if (!target && AppState.currentView === "favorites") target = document.querySelector(".playlist-favorites");
  } else if (button.dataset.collectionKey) {
    target = list.querySelector(`[data-collection-key="${CSS.escape(button.dataset.collectionKey)}"]`);
  } else if (button.dataset.playlistName) {
    target = list.querySelector(`[data-playlist-name="${CSS.escape(button.dataset.playlistName)}"]`);
  }
  target?.focus({ preventScroll: true });
}

const pageScrollPositions = new Map();
let renderedPageKey = null;
let renderedSearch = "";
function render(navigation, returnScrollTop) {
  const main = document.querySelector("main");
  if (AppState.currentView === "player") {
    underlayDirty = true;
    renderPage(main.scrollTop);
    return;
  }
  const route = pageRoute();
  const key = JSON.stringify(route);
  const changed = key !== renderedPageKey;
  if (navigation === "return-from-player" && !changed && !underlayDirty && renderedSearch === AppState.query) {
    applyViewShellState();
    document.querySelector("#back-button").disabled =
      AppState.currentView === "library" && !AppState.currentPlaylist && !AppState.currentCollection && !AppState.selectedTrackIds.size;
    return;
  }
  underlayDirty = false;
  // Snapshot the outgoing geometry before adding the departing title or
  // changing navigation styles. No extra layout between these reads.
  const outgoingTop = main.scrollTop;
  const viewportHeight = main.clientHeight;
  if (changed) closePageMenus();
  const moving = (navigation === "navigate" || navigation === "back") && changed && renderedPageKey !== null &&
    !AppState.backgroundMode && !main.classList.contains("playback-detail-open");
  const motion = moving ? pageMotion.prepare(JSON.parse(renderedPageKey), route, navigation === "back") : null;
  if (changed && !motion) pageMotion.stop();
  // Remember the full list and only the latest search for each page.
  if (renderedPageKey !== null) {
    const previous = pageScrollPositions.get(renderedPageKey);
    pageScrollPositions.set(renderedPageKey, renderedSearch
      ? { top: previous?.top, search: renderedSearch, resultsTop: outgoingTop }
      : { top: outgoingTop });
  }
  const saved = pageScrollPositions.get(key);
  const search = AppState.currentView === "settings" ? "" : AppState.query;
  const savedScrollTop = returnScrollTop ?? (search ? (saved?.search === search ? saved.resultsTop : 0) : saved?.top ?? 0);
  renderedPageKey = key;
  renderedSearch = search;
  const focused = !changed && AppState.trackList.contains(document.activeElement) ? document.activeElement : null;
  renderPage(savedScrollTop, Boolean(motion), viewportHeight);
  restoreResultFocus(focused);
  if (outgoingTop !== savedScrollTop || savedScrollTop) main.scrollTop = savedScrollTop;
  if (motion) pageMotion.enter(motion);
  else pageMotion.checkFlight();
}

function renderEmptyState(count) {
  AppState.emptyState.classList.toggle("hidden", count > 0);
  if (count > 0) return;
  const searching = Boolean(AppState.query);
  const states = {
    favorites: ["还没有喜欢的歌曲", "点击歌曲旁的爱心，将它收藏到这里。"],
    recent: showingPlayRanking()
      ? ["暂无上榜歌曲", "播放音乐库中的歌曲后，这里会按累计播放次数展示前 100 首。"]
      : ["还没有播放记录", "播放歌曲后，你可以在这里快速找到它。"],
    now: ["正在播放列表为空", "播放歌曲，或将歌曲添加到正在播放。"],
    playlists: ["还没有歌单", "创建歌单，或导入已有的播放列表。"]
  };
  const grouping = !AppState.currentPlaylist && !AppState.currentCollection &&
    (AppState.currentView === "library" || AppState.currentView === "recent");
  const subject = AppState.currentView === "playlists" ? "播放列表"
    : grouping && AppState.currentSort === "artists" ? "艺术家"
    : grouping && AppState.currentSort === "albums" ? "专辑" : "歌曲";
  const searchState = [`没有匹配的${subject}`, `试试其他关键词，或者清空搜索查看全部${subject}。`];
  const [title, detail] = searching ? searchState
    : AppState.currentPlaylist ? ["歌单尚未添加歌曲", "使用上方的添加歌曲按钮，充实这个歌单。"]
    : states[AppState.currentView] || ["这里还没有音乐", "添加电脑上的歌曲，或者导入已有的播放列表。"];
  AppState.emptyState.querySelector("h2").textContent = title;
  const icons = { favorites: "\uEB51", recent: "\uE823", now: "\uE768", playlists: "\uE8FD" };
  const icon = AppState.emptyState.querySelector(".empty-state-icon");
  icon.classList.toggle("favorite-art", !searching && AppState.currentView === "favorites");
  icon.textContent = searching ? "\uE721" : AppState.currentPlaylist ? "\uE8FD" : icons[AppState.currentView] || "\uE8D6";
  AppState.emptyState.querySelector("p").textContent = detail;
  const emptyLibrary = !searching && !AppState.currentPlaylist && !AppState.currentCollection && AppState.currentView === "library";
  AppState.emptyState.querySelector("#empty-files").hidden = !emptyLibrary;
  AppState.emptyState.querySelector("#empty-add").hidden = !emptyLibrary;
  AppState.emptyState.querySelector("#empty-zpl").hidden = !emptyLibrary && (searching || AppState.currentView !== "playlists");
  let clear = AppState.emptyState.querySelector(".clear-empty-search");
  if (!clear) {
    clear = document.createElement("button");
    clear.className = "secondary-button clear-empty-search";
    clear.textContent = "清空搜索";
    clear.addEventListener("click", clearSearch);
    AppState.emptyState.querySelector("div").append(clear);
  }
  clear.hidden = !searching;
}

function renderPageTools(visible, settingsOpen) {
  // Batch actions include off-screen rows, but never hidden search results.
  retainVisibleSelection(settingsOpen ? null : visible);
  syncSelectionToolbar();
  const showLibraryTools = (AppState.currentView === "library" || AppState.currentView === "recent") && !AppState.currentPlaylist && !AppState.currentCollection;
  const hasSelection = AppState.selectedTrackIds.size > 0;
  const shuffle = document.querySelector("#shuffle-all");
  shuffle.hidden = hasSelection || AppState.currentView !== "library" || !showLibraryTools || AppState.currentSort !== "songs";
  shuffle.disabled = visible.length === 0;
  shuffle.lastElementChild.textContent = AppState.query ? "随机播放结果" : "随机播放全部";
  const recentPlaySort = document.querySelector("#recent-play-count-sort");
  recentPlaySort.hidden = hasSelection || !showLibraryTools || AppState.currentView !== "recent" || AppState.currentSort !== "songs";
  recentPlaySort.querySelector(".sort-label").textContent = AppState.recentSortByPlays ? "全库播放榜" : "按播放次数排序";
  recentPlaySort.title = AppState.recentSortByPlays ? "显示全库播放次数前 100 首，点击返回最近播放" : "查看全库播放次数前 100 首，仅含播放过的歌曲";
  recentPlaySort.classList.toggle("active", AppState.recentSortByPlays);
  recentPlaySort.setAttribute("aria-pressed", String(AppState.recentSortByPlays));
  document.querySelector("#sort-control").hidden = hasSelection || AppState.currentView !== "library" || !showLibraryTools || AppState.currentSort === "artists";
  const librarySortSelect = document.querySelector("#library-sort");
  librarySortSelect.querySelector('[value="artist"]').textContent = AppState.currentSort === "albums" ? "专辑艺术家" : "歌手";
  librarySortSelect.value = AppState.librarySort;
  document.querySelector("#library-sort-value").textContent =
    librarySortSelect.selectedOptions[0]?.textContent || "创建时间";
  document.querySelector("#view-title").textContent = titleForView();
  renderPlaylists();
}

function observeVisibleMetadata(main, visible) {
  metadataObserver = new IntersectionObserver((entries, observer) => {
    if (observer !== metadataObserver) return;
    entries.forEach(async (entry) => {
      const group = collectionMetadata.get(entry.target);
      if (group) {
        group.visible = entry.isIntersecting;
        if (!group.visible || group.loading) return;
        group.loading = true;
        try {
          while (group.next < group.tracks.length && group.visible && entry.target.isConnected &&
              observer === metadataObserver) {
            const member = group.tracks[group.next++];
            if (!member.metadataLoaded) await loadMetadata(member, entry.target);
          }
          if (group.next === group.tracks.length) observer.unobserve(entry.target);
        } finally { group.loading = false; }
        return;
      }
      if (!entry.isIntersecting || !(entry.target instanceof HTMLElement) || !entry.target.isConnected) return;
      observer.unobserve(entry.target);
      // The virtual row index belongs to this filtered, sorted view.
      const track = visible[Number(entry.target.dataset.index)];
      if (track && track.id === entry.target.dataset.trackId) loadMetadata(track, entry.target);
    });
  }, { root: main, rootMargin: "240px 0px" });
}

function renderPlaylistOverview(overview) {
  AppState.trackList.className = "track-list playlist-overview-list";
  for (const playlist of overview) {
    const memberIds = playlistMemberIds(playlist);
    const firstTrack = playlist.cover ? null : trackById(memberIds.find(id => trackPositions().has(id)));
    const name = playlist.name;
    const button = document.createElement("button");
    button.className = "playlist-overview-item";
    button.dataset.playlistName = name;
    button.title = name;
    if (firstTrack) button.dataset.trackId = firstTrack.id;
    const empty = !playlist.cover && !memberIds.length;
    button.innerHTML = empty
      ? '<span class="playlist-overview-cover glyph" aria-hidden="true">&#xE8FD;</span><strong></strong><small></small>'
      : '<img class="playlist-overview-cover" alt="" loading="lazy" decoding="async"><strong></strong><small></small>';
    if (!empty) button.querySelector("img").src = playlist.cover || firstTrack?.cover || AppState.missingArt;
    resultText(button.querySelector("strong"), name);
    button.querySelector("small").textContent = `${memberIds.length} 首歌曲`;
    if (firstTrack && !firstTrack.metadataLoaded) {
      collectionMetadata.set(button, { tracks: [firstTrack], next: 0, visible: false, loading: false });
      metadataObserver.observe(button);
    }
    button.addEventListener("click", event => {
      openPlaylistView(name);
      if (!event.detail) {
        const play = document.querySelector("#playlist-play-all");
        (play.disabled ? document.querySelector("#playlist-add-songs") : play).focus({ preventScroll: true });
      }
    });
    AppState.trackList.append(button);
  }
  bindCardNavigation();
}

function createTrackRowTemplate() {
  const rowTemplate = document.createElement("div");
  rowTemplate.innerHTML = `
    <button type="button" class="row-leading" title="选择歌曲（Shift 连选，Ctrl 多选）"><span class="row-number" aria-hidden="true"></span><img class="row-cover" alt="" loading="lazy" decoding="async"><span class="selection-check glyph" aria-hidden="true">&#xE73E;</span></button>
    <div class="track-copy">
      <div class="track-title-line">
        <span class="now-playing-indicator" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="track-title"></span>
        <div class="row-actions">
          <button class="row-play glyph" title="播放">&#xE768;</button>
          <button class="row-queue glyph" title="添加到播放列表">&#xE710;</button>
        </div>
      </div>
    </div>
    <span class="row-artist"></span>
    <span class="row-album-name"></span>
    <span class="play-count" hidden></span>
    <button class="row-favorite"></button>
  `;
  return rowTemplate;
}

function createTrackDragPreview(track) {
  const dragPreview = document.createElement("div");
  dragPreview.className = "track-drag-preview";
  const previewCover = document.createElement("img");
  previewCover.src = track.cover || AppState.missingArt;
  previewCover.alt = "";
  const previewTitle = document.createElement("strong");
  previewTitle.textContent = track.title;
  const previewGrip = document.createElement("span");
  previewGrip.className = "glyph";
  previewGrip.innerHTML = "&#xE700;";
  dragPreview.append(previewCover, previewTitle, previewGrip);
  return dragPreview;
}

// Keep pending gestures local to the row. Movement before the hold threshold
// belongs to scrolling. Capture the pointer only when a drag actually starts.
/** @param {HTMLDivElement} row @param {Track} track */
function bindTrackReordering(row, track) {
  bindListDrag(row, {
    kind: "track", scroller: "main", row: ".track-row", speed: 6000, requireMove: true,
    canStart: event => !event.shiftKey && !event.ctrlKey && !event.metaKey && canReorderTracks() &&
      event.target instanceof Element && !event.target.closest("button, .row-leading"),
    begin() {
      draggedTrackId = track.id;
      navigator.vibrate?.(20);
      return createTrackDragPreview(track);
    },
    end(target) {
      draggedTrackId = null;
      if (target) reorderTrack(track.id, target.dataset.trackId);
    }
  });
}

/** @param {HTMLDivElement} rowTemplate @param {Track} track */
function createTrackRow(rowTemplate, track) {
  const row = /** @type {HTMLDivElement} */ (rowTemplate.cloneNode(true));
  row.dataset.trackId = track.id;
  updateRowLabels(row, track);
  const selectionButton = row.querySelector(".row-leading");
  row.querySelector(".row-cover").src = track.cover || AppState.missingArt;
  let suppressCheckboxPlaybackUntil = 0;
  row.addEventListener("click", event => selectSong(track.id, event));
  row.addEventListener("dblclick", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || AppState.multiSelectionMode || event.target.closest("button, .selection-check") || Date.now() < suppressCheckboxPlaybackUntil) return;
    deselectPlayedTrack(track.id);
    playTrack(trackIndexById(track.id));
  });
  selectionButton.addEventListener("click", (event) => {
    event.stopPropagation();
    suppressCheckboxPlaybackUntil = Date.now() + 500;
    selectSong(track.id, event, true);
  });
  bindTrackReordering(row, track);
  row.querySelector(".row-play").addEventListener("click", (event) => {
    event.stopPropagation();
    playTrack(trackIndexById(track.id));
  });
  row.querySelector(".row-queue").addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!canSavePlaylistTracks([track])) return;
    const result = await window.MedoMenus.chooseTarget(AppState.playlists.map((playlist) => playlist.name), event.currentTarget);
    if (result?.action === "create-playlist") {
      await createPlaylistWithTracks([track.id]);
      return;
    }
    const target = AppState.playlists.find((playlist) => playlist.name === result?.playlist);
    if (!target) return;
    const alreadyAdded = playlistMemberIds(target).includes(track.id);
    if (!addTracksToPlaylist(target, [track.id])) return;
    showActionFeedback(alreadyAdded ? "歌曲已在该歌单中" : `已添加到“${target.name}”`);
    persist(["tracks", "playlists"]);
    renderPlaylists();
  });
  row.querySelector(".row-favorite").addEventListener("click", (event) => {
    event.stopPropagation();
    toggleFavorite(track.id);
    if (event.detail) animatePlayerToolButton(event.currentTarget);
  });
  row.addEventListener("contextmenu", (event) => showTrackContextMenu(track.id, event));
  return row;
}

function syncTrackRow(row, track, index, stride, rowHeight) {
  const selected = AppState.selectedTrackIds.has(track.id);
  row.className = `track-row${track.id === AppState.tracks[AppState.currentIndex]?.id ? " active" : ""}${selected ? " selected" : ""}`;
  if (row.dataset.index !== String(index)) {
    row.dataset.index = String(index);
    row.querySelector(".row-number").textContent = String(index + 1);
  }
  row.querySelector(".row-leading").setAttribute("aria-pressed", String(selected));
  const queueButton = row.querySelector(".row-queue");
  queueButton.disabled = Boolean(track.transient);
  queueButton.title = track.transient ? "外部歌曲无法保存到歌单，请先导入音乐库" : "添加到播放列表";
  syncFavoriteControl(row.querySelector(".row-favorite"), track);
  const playCount = row.querySelector(".play-count");
  playCount.hidden = AppState.currentView !== "recent";
  playCount.textContent = playCount.hidden ? "" : `${recentPlayCount(track)} 次播放`;
  row.style.top = `${index * stride}px`;
  row.style.height = `${rowHeight}px`;
}

function bindTrackNavigation(main, rows, count, stride, renderNow) {
  const navigateResults = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.target.closest(".row-play")?.closest(".track-row");
    if (!row) return;
    const index = Number(row.dataset.index);
    const page = Math.max(1, Math.floor(main.clientHeight / stride) - 1);
    const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: count - 1,
      PageUp: index - page, PageDown: index + page }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (target < 0 && AppState.query && event.key === "ArrowUp") { focusSearch(); return; }
    const next = Math.min(count - 1, Math.max(0, target));
    if (!rows.has(next)) {
      main.scrollTop += AppState.trackList.getBoundingClientRect().top - main.getBoundingClientRect().top + next * stride;
      renderNow();
    }
    const nextRow = rows.get(next);
    nextRow?.querySelector(".row-play").focus({ preventScroll: true });
    nextRow?.scrollIntoView({ block: "nearest", behavior: "instant" });
  };
  AppState.trackList.addEventListener("keydown", navigateResults);
  return () => AppState.trackList.removeEventListener("keydown", navigateResults);
}

function mountTrackWindow(main, visible, previousRows, { savedScrollTop, entering, viewportHeight }) {
  const compactHeading = document.querySelector("#compact-track-heading");
  compactHeading.hidden = AppState.displayMode !== "compact" || !visible.length;
  compactHeading.classList.toggle("with-play-count", AppState.currentView === "recent");
  compactHeading.querySelector(".heading-play-count").hidden = AppState.currentView !== "recent";
  const rowTemplate = createTrackRowTemplate();
  const rowHeight = AppState.displayMode === "compact" ? 48 : 66;
  const stride = rowHeight + 2;
  const rows = new Map();
  let frame = null, windowStart = -1, windowEnd = -1;
  AppState.trackList.classList.add("virtual-track-list");
  AppState.trackList.style.height = `${Math.max(0, visible.length * stride - 2)}px`;
  if (savedScrollTop) main.scrollTop = savedScrollTop;
  const renderWindow = () => {
    frame = null;
    // At the top, the first row is known. Insert the first window before
    // measuring the destination so the header and rows share one layout.
    const fromTop = viewportHeight && !savedScrollTop;
    if (!fromTop && !AppState.trackList.getClientRects().length) return;
    const chunk = entering ? 3 : 8;
    const height = fromTop ? viewportHeight : main.clientHeight;
    viewportHeight = 0;
    const windowSize = Math.max(entering ? 12 : INITIAL_TRACK_RENDER_LIMIT, Math.ceil(height / stride) + chunk * 3);
    const offset = fromTop ? 0 : main.getBoundingClientRect().top + main.clientTop - AppState.trackList.getBoundingClientRect().top;
    const start = Math.max(0, Math.min(
      Math.floor((Math.floor(offset / stride) - chunk) / chunk) * chunk,
      Math.max(0, visible.length - windowSize)
    ));
    const end = Math.min(visible.length, start + windowSize);
    // A retained drag or focus row still needs a chance to leave the window.
    if (start === windowStart && end === windowEnd && rows.size === end - start) return;
    windowStart = start;
    windowEnd = end;
    for (const [index, row] of rows) {
      if (index >= start && index < end) continue;
      // Keep pointer capture and keyboard focus when their row leaves the viewport.
      if (row.dataset.trackId === draggedTrackId || row.contains(document.activeElement) || row.matches(":active")) continue;
      metadataObserver.unobserve(row);
      row.remove();
      rows.delete(index);
    }
    // Rows above and below the window may still own keyboard focus or a drag.
    let next = null;
    for (const [index, row] of rows) {
      if (index >= end && (!next || index < Number(next.dataset.index))) next = row;
    }
    for (let index = end - 1; index >= start; index--) {
      if (rows.has(index)) { next = rows.get(index); continue; }
      const track = visible[index];
      const existing = previousRows && previousRows.get(track);
      const row = existing || createTrackRow(rowTemplate, track);
      if (existing) {
        previousRows.delete(track);
        if (resultPattern || row.querySelector("mark")) updateRowLabels(row, track);
      }
      syncTrackRow(row, track, index, stride, rowHeight);
      if (!row.isConnected || row.nextElementSibling !== next) AppState.trackList.insertBefore(row, next);
      next = row;
      rows.set(index, row);
      // A completed read with no embedded cover is valid, including on the Favorites page.
      if (!track.metadataLoaded) metadataObserver.observe(row);
    }
  };
  const scheduleWindow = () => { if (frame === null) frame = requestAnimationFrame(renderWindow); };
  const stopNavigation = bindTrackNavigation(main, rows, visible.length, stride, () => {
    if (frame !== null) cancelAnimationFrame(frame);
    renderWindow();
  });
  main.addEventListener("scroll", scheduleWindow, { passive: true });
  const resizeObserver = new ResizeObserver(scheduleWindow);
  resizeObserver.observe(main);
  resizeObserver.observe(AppState.trackList);
  renderWindow();
  if (previousRows) {
    for (const row of previousRows.values()) row.remove();
    previousRows.clear();
  }
  disposeTrackWindow = reuse => {
    stopNavigation();
    main.removeEventListener("scroll", scheduleWindow);
    resizeObserver.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    if (!reuse) return;
    const pool = new Map();
    for (const [index, row] of rows) pool.set(visible[index], row);
    rows.clear();
    return pool;
  };
}

function renderPage(savedScrollTop, entering = false, viewportHeight = 0) {
  const { main, settingsOpen, playbackDetailOpen } = applyViewShellState();
  updateFavoriteButton();
  if (playbackDetailOpen) {
    document.querySelector("#back-button").disabled = false;
    renderPlaybackDetail();
    return;
  }
  // Reuse the small on-screen window when switching song lists. The same
  // track object keeps its image and handlers, never a stale index or count.
  const reuseRows = entering && !AppState.currentPlaylist && !AppState.currentCollection && AppState.currentSort === "songs" &&
    (AppState.currentView === "recent" || AppState.currentView === "library") && !draggedTrackId;
  const previousRows = disposeTrackWindow(reuseRows);
  disposeTrackWindow = () => {};
  metadataObserver?.disconnect();
  metadataObserver = null;
  resultPattern = AppState.query ? new RegExp(AppState.query.split(/\s+/).filter(Boolean)
    .sort((a, b) => b.length - a.length).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "giu") : null;
  const overview = AppState.currentView === "playlists" ? AppState.playlists.filter(item => item.name.toLowerCase().includes(AppState.query)) : null;
  const visible = settingsOpen || overview ? [] : visibleTracks();
  renderPageTools(visible, settingsOpen);
  if (settingsOpen) {
    renderFolders();
    renderPlaylistHero([]);
    scheduleSettingsIndex();
    return;
  }

  if (overview) document.querySelector("#playlist-overview-count").textContent = `${overview.length} 个播放列表`;
  renderPlaylistHero(visible);
  observeVisibleMetadata(main, visible);
  document.querySelector("#track-count").textContent = overview ? `${overview.length} 个播放列表` : `${visible.length} 首歌曲`;
  renderEmptyState(overview ? overview.length : visible.length);
  if (!previousRows) {
    AppState.trackList.replaceChildren();
    AppState.trackList.className = "track-list";
    AppState.trackList.style.removeProperty("height");
  }
  document.querySelector("#compact-track-heading").hidden = true;
  if (overview) return renderPlaylistOverview(overview);
  if (!AppState.currentPlaylist && !AppState.currentCollection && (AppState.currentView === "library" || AppState.currentView === "recent") &&
      (AppState.currentSort === "artists" || AppState.currentSort === "albums")) {
    renderCollectionCards(visible, savedScrollTop);
    return;
  }
  mountTrackWindow(main, visible, previousRows, { savedScrollTop, entering, viewportHeight });
}
