// Library views, virtualized lists/collection walls, metadata loading, selection toolbar, and context menus.
const collectionMetadata = new WeakMap();
let metadataRenderTimer = null;
let draggedTrackId = null;
let suppressRowClickUntil = 0;
let activeMetadataReads = 0;
const metadataWaiters = [];
let metadataObserver = null;
const INITIAL_TRACK_RENDER_LIMIT = 48;
let disposeTrackWindow = () => {};
let selectionActionsHideTimer = null;
let selectionActionsShowFrame = null;
let draggedPlaylistName = null;
let suppressPlaylistClickUntil = 0;
const favoriteMetadataPrimed = new Set();

function setBoundedCache(cache, key, value, limit = 160) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}

function normalizedSongIdentity(track) {
  // Chinese has no locale-specific case mapping. Fold the joined key once.
  return [String(track?.title || "").trim(), String(track?.artist || "").trim(),
    String(track?.album || "").trim()].join("\u001f").toLowerCase();
}

function tracksWithSameSongIdentity(track) {
  const identity = normalizedSongIdentity(track);
  return AppState.tracks.filter((candidate) =>
    !candidate.transient && normalizedSongIdentity(candidate) === identity
  );
}

function mergedPlayCount(track) {
  if (!track || track.transient) return 0;
  const identity = normalizedSongIdentity(track);
  if (AppState.playStats[identity] > 0) return AppState.playStats[identity];
  const initial = tracksWithSameSongIdentity(track)
    .reduce((total, candidate) => total + (Number(candidate.playCount) || 0), 0);
  if (initial > 0) AppState.playStats[identity] = initial;
  return initial;
}

function showingPlayRanking(view = AppState.currentView) {
  return view === "recent" && AppState.currentSort === "songs" && AppState.recentSortByPlays &&
    !AppState.currentPlaylist && !AppState.currentCollection;
}

function normalizeRecentVersions() {
  const ranked = showingPlayRanking();
  if (!ranked && !AppState.recent.length) return [];
  // Seed insertion order from history for ties. The ranking also admits songs
  // outside history, without writing its results back to the recent list.
  const wanted = new Set(AppState.recent);
  const byId = new Map();
  for (const track of AppState.tracks) {
    if (!track.transient && wanted.has(track.id)) byId.set(track.id, normalizedSongIdentity(track));
  }
  const groups = new Map();
  for (const id of AppState.recent) {
    const key = byId.get(id);
    if (key) groups.set(key, null);
    if (!ranked && groups.size === 100) break;
  }
  for (const track of AppState.tracks) {
    if (track.transient) continue;
    const identity = byId.get(track.id) ?? normalizedSongIdentity(track);
    let group = groups.get(identity);
    if (!group) {
      if (!ranked && group === undefined) continue;
      group = { identity, preferred: track, count: 0 };
      groups.set(identity, group);
    }
    group.count += Number(track.playCount) || 0;
    if (String(track.format).toUpperCase() === "FLAC" &&
        String(group.preferred.format).toUpperCase() !== "FLAC") group.preferred = track;
  }
  const songs = [];
  for (const group of groups.values()) {
    // The stored count is already shared by all versions. Sum per-file
    // counts only for older libraries that do not yet have a shared count.
    const saved = AppState.playStats[group.identity];
    if (saved > 0) group.count = saved;
    if (!ranked || group.count > 0) songs.push(group);
  }
  if (ranked) songs.sort((a, b) => b.count - a.count);
  const result = songs.slice(0, 100).map(({ identity, preferred, count }) => {
    if (count > 0) AppState.playStats[identity] = count;
    return preferred;
  });
  if (!ranked) AppState.recent = result.map(track => track.id);
  return result;
}

document.addEventListener("error", event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.src.startsWith("medo-media://local/cover?")) return;
  const affected = AppState.tracks.filter(track => track.cover === image.src);
  image.src = AppState.missingArt;
  for (const track of affected) {
    track.cover = null;
    track.metadataLoaded = false;
    loadMetadata(track).catch(() => {});
  }
}, true);

function scheduleMetadataRender() {
  if (metadataRenderTimer !== null) return;
  metadataRenderTimer = setTimeout(() => {
    metadataRenderTimer = null;
    render();
  }, 180);
}

function acquireMetadataSlot() {
  if (activeMetadataReads < 3) {
    activeMetadataReads += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => metadataWaiters.push(resolve));
}

function releaseMetadataSlot() {
  const next = metadataWaiters.shift();
  if (next) next();
  else activeMetadataReads -= 1;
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

function albumArtistName(track) {
  return (track.albumArtist || track.artist || "未知艺术家").trim() || "未知艺术家";
}

function albumHasFormatEditions(albumTracks) {
  const titles = new Map();
  for (const track of albumTracks) {
    const format = String(track.format || "").toUpperCase();
    if (format !== "MP3" && format !== "FLAC") continue;
    const title = String(track.title || "").trim().toLowerCase();
    if (titles.has(title) && titles.get(title) !== format) return true;
    titles.set(title, format);
  }
  return false;
}

function sortLibraryTracks(items) {
  if (AppState.librarySort === "manual") return items;
  const comparators = {
    added: (a, b) => (b.createdAt || b.addedAt || 0) - (a.createdAt || a.addedAt || 0),
    az: (a, b) => a.title.localeCompare(b.title, "zh-CN"),
    artist: (a, b) => (a.artist || "").localeCompare(b.artist || "", "zh-CN"),
    album: (a, b) => (a.album || "").localeCompare(b.album || "", "zh-CN")
  };
  return items.sort(comparators[AppState.librarySort] || comparators.added);
}

// Keep the original library order until the user explicitly arranges favorites.
function favoriteTrackIds() {
  return AppState.manualFavoriteOrder ? [...AppState.favorites] : AppState.tracks.filter(track => AppState.favorites.has(track.id)).map(track => track.id);
}

function visibleTracks() {
  const terms = AppState.query.split(/\s+/);
  const selectedPlaylist = AppState.playlists.find((playlist) => playlist.name === AppState.currentPlaylist);
  const orderedIds = AppState.currentPlaylist ? playlistMemberIds(selectedPlaylist)
    : AppState.currentView === "now" ? AppState.playbackQueueIds : AppState.currentView === "favorites" ? favoriteTrackIds() : null;
  let result;
  if (orderedIds) {
    const byId = new Map(AppState.tracks.map(track => [track.id, track]));
    result = orderedIds.map(id => byId.get(id)).filter(Boolean);
  } else {
    result = AppState.currentView === "recent" ? normalizeRecentVersions() : AppState.tracks;
  }

  result = result.filter((track) => {
    if (track.transient && !AppState.currentPlaylist && AppState.currentView !== "now") return false;
    if (AppState.currentCollection) {
      const value = AppState.currentCollection.type === "artists" ? (track.artist || "未知艺术家") : (track.album || "未知专辑");
      if (value !== AppState.currentCollection.name) return false;
      if (AppState.currentCollection.type === "albums" && AppState.currentCollection.albumArtist &&
          albumArtistName(track).toLowerCase() !== AppState.currentCollection.albumArtist.toLowerCase()) return false;
      if (AppState.currentCollection.format && String(track.format || "").toUpperCase() !== AppState.currentCollection.format) return false;
    }
    if (!AppState.query) return true;
    const fields = [track.title, track.artist, track.albumArtist, track.album];
    if (!AppState.currentPlaylist && !AppState.currentCollection) fields.push(...(track.playlists || []));
    const text = fields.join(" ").toLowerCase();
    if (text.includes(AppState.query)) return true;
    // Match words across metadata in any order, keeping numeric prefixes intact
    // so a search for "Track 12" does not also return "Track 312".
    return terms.length > 1 && terms.every(term => {
      if (!/^\d/.test(term)) return text.includes(term);
      for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1)) {
        if (!at || !/\d/.test(text[at - 1])) return true;
      }
      return false;
    });
  });

  // A playlist is an explicitly ordered sequence. Never apply library sorting
  // to it, otherwise the order stored in Groove's ZPL file is lost.
  if (AppState.currentCollection?.type === "albums" && !AppState.currentPlaylist) {
    result.sort((a, b) => (a.discNumber || 1) - (b.discNumber || 1) ||
      (a.trackNumber || Number.MAX_SAFE_INTEGER) - (b.trackNumber || Number.MAX_SAFE_INTEGER));
  } else if (!AppState.currentPlaylist && !AppState.currentCollection && AppState.currentView === "library" &&
      (AppState.currentSort !== "albums" || AppState.librarySort === "added")) {
    sortLibraryTracks(result);
  }
  return result;
}

async function loadMetadata(track) {
  if (track.metadataLoaded || AppState.metadataRequests.has(track.id)) {
    return AppState.metadataRequests.get(track.id);
  }
  const request = (async () => {
    await acquireMetadataSlot();
    let metadata;
    try {
      if (AppState.metadataRequests.get(track.id) !== request) return null;
      metadata = await window.medo.readMetadata(track.path);
    } catch {
      metadata = null;
    } finally {
      releaseMetadataSlot();
    }
    if (AppState.metadataRequests.get(track.id) !== request) return null;
    AppState.metadataRequests.delete(track.id);
    if (!metadata) return null;
    const previousArtist = track.artist;
    const previousAlbum = track.album;
    const previousTitle = track.title;
    const previousAlbumArtist = albumArtistName(track);
    const orderChanged = (track.discNumber || null) !== (metadata.discNumber || null) ||
      (track.trackNumber || null) !== (metadata.trackNumber || null);
    track.metadataLoaded = true;
    if (!track.userEditedMetadata) {
      track.title = metadata.title || track.title;
      track.artist = metadata.artist || track.artist || "未知艺术家";
      track.album = metadata.album || track.album;
    }
    track.albumArtist = metadata.albumArtist || null;
    track.discNumber = metadata.discNumber || null;
    track.trackNumber = metadata.trackNumber || null;
    if (AppState.currentCollection?.anchorId === track.id && AppState.currentCollection.type === "albums") {
      AppState.currentCollection.name = track.album || "未知专辑";
      AppState.currentCollection.albumArtist = albumArtistName(track);
    }
    track.cover = metadata.cover || null;
    track.duration = metadata.duration || null;
    track.bitrate = metadata.bitrate || null;
    track.sampleRate = metadata.sampleRate || null;
    track.bitsPerSample = metadata.bitsPerSample || null;
    schedulePersist("tracks");
    const collectionIdentityChanged =
      (showingPlayRanking() && (previousTitle !== track.title || previousArtist !== track.artist || previousAlbum !== track.album)) ||
      (AppState.currentSort === "artists" && previousArtist !== track.artist) ||
      (AppState.currentSort === "albums" && (previousTitle !== track.title || previousAlbum !== track.album || previousAlbumArtist !== albumArtistName(track) ||
        (orderChanged && AppState.currentCollection?.type === "albums")));
    if (!AppState.currentPlaylist && ["library", "recent"].includes(AppState.currentView) && collectionIdentityChanged) {
      scheduleMetadataRender();
    } else {
      updateTrackPresentation(track);
    }
    if (AppState.currentCollection || (AppState.currentPlaylist && track.playlists?.includes(AppState.currentPlaylist)) ||
        (AppState.currentView === "favorites" && AppState.favorites.has(track.id))) {
      renderPlaylistHero(visibleTracks());
    }
    if (AppState.tracks[AppState.currentIndex] === track) updateNowPlaying(track);
    return metadata;
  })();
  AppState.metadataRequests.set(track.id, request);
  return request;
}

function updateRowLabels(row, track) {
  const title = row.querySelector(".track-title"), artist = row.querySelector(".row-artist"), album = row.querySelector(".row-album-name");
  title.textContent = title.title = track.title;
  artist.textContent = artist.title = track.artist || "未知艺术家";
  album.textContent = album.title = track.album || "未知专辑";
  row.querySelector(".row-leading").setAttribute("aria-label", "选择歌曲 · " + track.title);
  row.querySelector(".row-play").setAttribute("aria-label", "播放 · " + track.title);
  row.querySelector(".row-queue").setAttribute("aria-label", "添加到播放列表 · " + track.title);
}

function updateTrackPresentation(track) {
  document.querySelectorAll(".track-row").forEach((row) => {
    if (row.dataset.trackId !== track.id) return;
    const cover = row.querySelector(".row-cover");
    if (cover) cover.src = track.cover || AppState.missingArt;
    updateRowLabels(row, track);
  });
  document.querySelectorAll(".collection-card").forEach((card) => {
    if (card.dataset.trackId === track.id) card.querySelector(".collection-cover").src = track.cover || AppState.missingArt;
  });
  document.querySelectorAll(".playlist-overview-item").forEach((card) => {
    if (card.dataset.trackId === track.id) card.querySelector(".playlist-overview-cover").src = track.cover || AppState.missingArt;
  });
}

function observeMetadataRow(row, track) {
  if (track.metadataLoaded) return;
  metadataObserver.observe(row);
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
  const focusedName = container.contains(focused) ? focused.dataset.playlistName : null;
  const likedFocused = favoriteSlot.contains(focused);
  container.innerHTML = "";
  favoriteSlot.innerHTML = "";
  document.querySelector("#playlists-overview").classList.toggle("active", AppState.currentView === "playlists");
  const liked = document.createElement("button");
  liked.className = `playlist-item playlist-favorites${AppState.currentView === "favorites" ? " active" : ""}`;
  if (AppState.currentView === "favorites") liked.setAttribute("aria-current", "page");
  liked.innerHTML = `<span class="playlist-heart">${AppState.currentView === "favorites" ? "♥" : "♡"}</span><span class="playlist-item-name">喜欢</span><span class="playlist-count"></span>`;
  liked.querySelector(".playlist-count").textContent = AppState.favorites.size;
  liked.addEventListener("click", () => {
    if (AppState.currentView === "favorites" && !AppState.selectedTrackIds.size && !AppState.multiSelectionMode) return;
    AppState.selectedTrackIds.clear();
    AppState.currentPlaylist = null;
    AppState.currentCollection = null;
    AppState.currentView = "favorites";
    setActiveNav(null);
    render("navigate");
    visibleTracks().slice(0, 80).forEach((track) => {
      if (favoriteMetadataPrimed.has(track.id)) return;
      favoriteMetadataPrimed.add(track.id);
      if (!track.cover) track.metadataLoaded = false;
      loadMetadata(track).catch(() => {});
    });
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
      if (Date.now() < suppressPlaylistClickUntil) return;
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

function followListDrag(source, preview, x, y, { scroller, row, speed, marker = () => "drag-over" }) {
  const surface = document.querySelector(scroller);
  let highlighted = null;
  let highlightClass;
  let frame = null;
  let previousTime = 0;
  let subpixel = 0;
  let moved = false;
  const positionPreview = () => { preview.style.translate = `${x + 14}px ${y + 12}px`; };
  const targetAt = (clientX, clientY) => {
    const target = document.elementFromPoint(clientX, clientY)?.closest(row);
    return target && target !== source && surface.contains(target) ? target : null;
  };
  const paint = time => {
    frame = null;
    if (!source.isConnected) {
      highlighted?.classList.remove(highlightClass);
      preview.remove();
      return;
    }
    const bounds = surface.getBoundingClientRect();
    const edge = Math.min(112, Math.max(44, bounds.height * .2), bounds.height / 2);
    const depth = edge ? Math.min(1, Math.max(0, (bounds.top + edge - y) / edge, (y - bounds.bottom + edge) / edge)) : 0;
    const velocity = depth ? (y < bounds.top + edge ? -1 : 1) * speed * (.08 + .92 * depth ** 2) : 0;
    const canScroll = velocity < 0 ? surface.scrollTop > 0 : velocity > 0 && surface.scrollTop < surface.scrollHeight - surface.clientHeight - .5;
    if (canScroll) {
      const elapsed = previousTime ? Math.min(40, time - previousTime) : 1000 / 60;
      const distance = velocity * elapsed / 1000 + subpixel;
      const pixels = Math.trunc(distance);
      subpixel = distance - pixels;
      if (pixels) surface.scrollTop += pixels;
      frame = requestAnimationFrame(paint);
    } else {
      subpixel = 0;
    }
    previousTime = canScroll ? time : 0;
    const target = targetAt(x, y);
    if (target !== highlighted) {
      highlighted?.classList.remove(highlightClass);
      if (target) {
        highlightClass = marker(target);
        target.classList.add(highlightClass);
      }
      highlighted = target;
    }
    positionPreview();
  };
  positionPreview();
  document.body.append(preview);
  return {
    move(event) {
      moved = true;
      x = event.clientX;
      y = event.clientY;
      if (frame === null) frame = requestAnimationFrame(paint);
    },
    finish(event) {
      if (frame !== null) cancelAnimationFrame(frame);
      highlighted?.classList.remove(highlightClass);
      preview.remove();
      return moved && event.type === "pointerup" ? targetAt(event.clientX, event.clientY) : null;
    }
  };
}

function attachPlaylistDrag(button, playlistName) {
  let longPressTimer = null;
  let pointerId = null;
  let motion = null;
  let pointerX = 0;
  let pointerY = 0;
  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || pointerId !== null) return;
    pointerId = event.pointerId;
    pointerX = event.clientX;
    pointerY = event.clientY;
    longPressTimer = setTimeout(() => {
      if (!button.isConnected || pointerId === null || !button.matches(":active")) return;
      draggedPlaylistName = playlistName;
      button.setPointerCapture(pointerId);
      button.classList.add("playlist-dragging");
      document.body.classList.add("playlist-drag-active");
      const preview = document.createElement("div");
      preview.className = "playlist-drag-preview";
      preview.innerHTML = '<span class="glyph">&#xE8FD;</span><strong></strong><span class="glyph drag-grip">&#xE700;</span>';
      preview.querySelector("strong").textContent = playlistName;
      motion = followListDrag(button, preview, pointerX, pointerY, {
        scroller: "#playlist-list", row: ".playlist-item[data-playlist-name]", marker: () => "playlist-drag-over", speed: 1440
      });
    }, 320);
  });
  button.addEventListener("pointerleave", event => {
    if (event.pointerId !== pointerId || draggedPlaylistName === playlistName) return;
    clearTimeout(longPressTimer);
    pointerId = null;
  });
  button.addEventListener("pointermove", (event) => {
    if (draggedPlaylistName !== playlistName || event.pointerId !== pointerId) return;
    event.preventDefault();
    motion?.move(event);
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
    button.addEventListener(eventName, (event) => {
      if (event.pointerId !== pointerId) return;
      clearTimeout(longPressTimer);
      const wasDragging = draggedPlaylistName === playlistName;
      if (wasDragging) {
        const targetName = motion?.finish(event)?.dataset.playlistName;
        suppressPlaylistClickUntil = Date.now() + 350;
        if (eventName === "pointerup" && targetName && targetName !== playlistName) {
          const sourceIndex = AppState.playlists.findIndex((playlist) => playlist.name === playlistName);
          if (sourceIndex >= 0) {
            const [moved] = AppState.playlists.splice(sourceIndex, 1);
            const targetIndex = AppState.playlists.findIndex((playlist) => playlist.name === targetName);
            AppState.playlists.splice(Math.max(0, targetIndex), 0, moved);
            persist("playlists");
          }
        }
      }
      draggedPlaylistName = null;
      motion = null;
      document.body.classList.remove("playlist-drag-active");
      button.classList.remove("playlist-dragging");
      pointerId = null;
      if (wasDragging) renderPlaylists();
    });
  });
}

function renderFolders() {
  const container = document.querySelector("#folder-list");
  const summary = document.querySelector("#folder-summary");
  container.innerHTML = "";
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
      <span class="glyph folder-icon">&#xE8B7;</span>
      <div><strong></strong><small></small></div>
      <button class="folder-rescan" title="重新扫描">重新扫描</button>
      <button class="folder-remove" title="移除目录">移除</button>
    `;
    row.querySelector("strong").textContent = folder.split(/[\\/]/).filter(Boolean).pop() || folder;
    row.querySelector("small").textContent = folder;
    row.querySelector(".folder-rescan").addEventListener("click", () => rescanFolder(folder));
    row.querySelector(".folder-remove").addEventListener("click", () => removeFolder(folder));
    container.append(row);
  });
}

function syncSelectionState() {
  if (!AppState.selectedTrackIds.size) AppState.multiSelectionMode = false;
  document.querySelector("#back-button").disabled =
    AppState.currentView === "library" && !AppState.currentPlaylist && !AppState.currentCollection && !AppState.selectedTrackIds.size;
  const visible = AppState.multiSelectionMode && AppState.currentView !== "settings" && AppState.currentView !== "player";
  const main = document.querySelector("main");
  main.classList.toggle("selection-mode", visible);
  setSelectionActionsVisible(visible);
  document.querySelector("#selection-count").textContent = `已选择 ${AppState.selectedTrackIds.size} 首`;
  document.querySelectorAll(".track-row").forEach((row) => {
    const selected = AppState.selectedTrackIds.has(row.dataset.trackId);
    row.classList.toggle("selected", selected);
    row.querySelector(".row-leading").setAttribute("aria-pressed", String(selected));
  });
}

function setSelectionActionsVisible(visible) {
  for (const id of ["play-selected", "next-selected", "append-selected", "queue-selected", "remove-selected"]) {
    document.getElementById(id).disabled = AppState.selectedTrackIds.size === 0;
  }
  updatePlaylistSaveControls();
  document.querySelector("#remove-selected").hidden = !AppState.playlists.some(playlist => playlist.name === AppState.currentPlaylist);
  const actions = document.querySelector("#selection-actions");
  clearTimeout(selectionActionsHideTimer);
  cancelAnimationFrame(selectionActionsShowFrame);
  selectionActionsShowFrame = null;
  actions.inert = !visible;
  if (visible) {
    actions.hidden = false;
    selectionActionsShowFrame = requestAnimationFrame(() => {
      selectionActionsShowFrame = null;
      actions.classList.add("visible");
    });
    return;
  }
  actions.classList.remove("visible");
  if (AppState.currentView === "player" || AppState.currentView === "settings") {
    actions.hidden = true;
    return;
  }
  if (actions.hidden) return;
  selectionActionsHideTimer = setTimeout(() => {
    if (!actions.classList.contains("visible")) actions.hidden = true;
  }, 220);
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
  document.querySelector("#playlist-play-all").disabled = tracksInView.length === 0;
  const shuffle = document.querySelector("#playlist-shuffle");
  shuffle.hidden = !(AppState.currentPlaylist || favoritesOpen || album);
  shuffle.disabled = tracksInView.length === 0;
  document.querySelector("#playlist-add-songs").hidden = Boolean(AppState.currentCollection || favoritesOpen);
  document.querySelector("#playlist-export").hidden = Boolean(AppState.currentCollection);
  document.querySelector("#playlist-rename").hidden = Boolean(AppState.currentCollection || favoritesOpen);
  document.querySelector("#playlist-delete").hidden = Boolean(AppState.currentCollection || favoritesOpen);
  document.querySelector("#collection-back").hidden = !AppState.currentCollection;
}

function collectionCardKey(name, artist, format) {
  return JSON.stringify([name, (artist || "").toLowerCase(), format || null]);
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
    card.querySelector("strong").textContent = name;
    card.querySelector("small").textContent = isRecent
      ? `${subtitle} · ${groupTracks.reduce((total, track) => total + mergedPlayCount(track), 0)} 次播放`
      : subtitle;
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
      AppState.currentCollection = { type: AppState.currentSort, name, format };
      if (AppState.currentSort === "albums") {
        AppState.currentCollection.albumArtist = albumArtistName(representative);
        AppState.currentCollection.anchorId = representative.id;
      }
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
    return;
  }
  windowCollectionCards(groups, createCard, savedScrollTop);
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
    if (!card || event.ctrlKey || event.altKey || event.metaKey) return;
    const index = Number(card.dataset.index);
    const jump = Math.max(1, Math.floor(main.clientHeight / stride)) * columns;
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - columns,
      ArrowDown: index + columns, PageUp: index - jump, PageDown: index + jump,
      Home: 0, End: groups.length - 1, Tab: index + (event.shiftKey ? -1 : 1) }[event.key];
    if (target === undefined || (event.key === "Tab" && (target < 0 || target >= groups.length))) return;
    event.preventDefault();
    const next = Math.min(groups.length - 1, Math.max(0, target));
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

function albumCollectionFormat(selectedTrack) {
  const albumName = selectedTrack.album || "未知专辑";
  const artist = albumArtistName(selectedTrack).toLowerCase();
  const albumTracks = AppState.tracks.filter(track => !track.transient && (track.album || "未知专辑") === albumName &&
    albumArtistName(track).toLowerCase() === artist);
  return albumHasFormatEditions(albumTracks) ? String(selectedTrack.format || "其他").toUpperCase() : null;
}

function editTrackInfo(track) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "track-info-dialog";
    dialog.setAttribute("aria-label", "编辑歌曲信息");
    dialog.innerHTML = `
      <form>
        <header class="dialog-heading"><img alt=""><div><h2>编辑歌曲信息</h2><p></p></div></header>
        <label><span>歌曲标题</span><input name="title" required></label>
        <label><span>歌手</span><input name="artist"></label>
        <label><span>专辑</span><input name="album"></label>
        <footer><button type="button" data-action="cancel">取消</button><button type="submit" class="primary">保存</button></footer>
      </form>`;
    let completed = false;
    const finish = (value) => {
      if (completed) return;
      completed = true;
      dialog.close();
      removeAfterFade(dialog);
      resolve(value);
    };
    dialog.querySelector("header img").src = track.cover || AppState.missingArt;
    const fileName = track.path?.split(/[\\/]/).pop() || track.title || "";
    dialog.querySelector("header p").textContent = fileName;
    dialog.querySelector("header p").title = fileName;
    dialog.querySelector('[name="title"]').value = track.title || "";
    dialog.querySelector('[name="artist"]').value = track.artist || "";
    dialog.querySelector('[name="album"]').value = track.album || "";
    dialog.querySelector('[data-action="cancel"]').addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(null);
    });
    dialog.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      finish({
        title: String(data.get("title") || "").trim(),
        artist: String(data.get("artist") || "").trim(),
        album: String(data.get("album") || "").trim()
      });
    });
    showTransientDialog(dialog);
    const titleInput = dialog.querySelector('[name="title"]');
    titleInput.focus();
    titleInput.select();
  });
}

function showTrackPropertiesDialog(track, properties) {
  const dialog = document.createElement("dialog");
  dialog.className = "track-properties-dialog";
  dialog.setAttribute("aria-label", "歌曲属性");
  const size = properties?.size >= 1024 * 1024
    ? `${(properties.size / 1024 / 1024).toFixed(2)} MB`
    : `${Math.max(1, Math.round((properties?.size || 0) / 1024))} KB`;
  const audioInfo = [
    ["文件类型", properties?.extension || String(track.format || "").toUpperCase()],
    ["时长", formatTime(track.duration)],
    ["比特率", track.bitrate ? `${Math.round(track.bitrate / 1000)} kbps` : "未知"],
    ["采样率", track.sampleRate ? `${(track.sampleRate / 1000).toFixed(1)} kHz` : "未知"]
  ];
  const fileInfo = [
    ["文件名", properties?.name || track.title],
    ["大小", size],
    ["修改时间", properties?.modifiedAt ? new Date(properties.modifiedAt).toLocaleString() : "未知"],
    ["位置", properties?.path || track.path]
  ];
  dialog.innerHTML = `
    <section>
      <header class="dialog-heading"><img alt=""><div><h2>歌曲属性</h2><p></p></div></header>
      <dl class="audio-properties"></dl>
      <dl class="file-properties"></dl>
      <footer><button type="button">确定</button></footer>
    </section>`;
  dialog.querySelector("header img").src = track.cover || AppState.missingArt;
  const summary = dialog.querySelector("header p");
  summary.title = summary.textContent = `${track.title} · ${track.artist || "未知艺术家"}`;
  const fillList = (list, rows) => rows.forEach(([label, value]) => {
    const pair = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    if (label === "位置") description.className = "path";
    pair.append(term, description);
    list.append(pair);
  });
  fillList(dialog.querySelector(".audio-properties"), audioInfo);
  fillList(dialog.querySelector(".file-properties"), fileInfo);
  const close = () => {
    dialog.close();
    removeAfterFade(dialog);
  };
  dialog.querySelector("button").addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  showTransientDialog(dialog);
  dialog.querySelector("button").focus();
}

function canReorderTracks() {
  return Boolean(AppState.currentPlaylist) || (AppState.currentCollection?.type !== "albums" && !showingPlayRanking());
}

function reorderTrack(draggedId, targetId) {
  if (!draggedId || draggedId === targetId || !canReorderTracks()) return;
  const currentId = AppState.tracks[AppState.currentIndex]?.id;
  const visible = new Map(visibleTracks().map(track => [track.id, track]));
  if (!visible.has(draggedId) || !visible.has(targetId)) return;
  const ordered = [...visible.keys()].filter(id => id !== draggedId);
  ordered.splice(ordered.indexOf(targetId), 0, draggedId);
  // A filtered drag only owns the slots occupied by the matching songs.
  const reorderSlots = ids => {
    let slot = 0;
    return ids.map(id => visible.has(id) ? ordered[slot++] : id);
  };
  if (AppState.currentPlaylist) {
    const playlist = AppState.playlists.find((item) => item.name === AppState.currentPlaylist);
    if (playlist) playlist.trackIds = reorderSlots(playlistMemberIds(playlist));
  } else if (AppState.currentView === "now") {
    AppState.playbackQueueIds = reorderSlots(AppState.playbackQueueIds);
  } else if (AppState.currentView === "recent") {
    AppState.recent = reorderSlots(AppState.recent);
  } else if (AppState.currentView === "favorites") {
    const previous = AppState.favorites;
    const wasManual = AppState.manualFavoriteOrder;
    const reordered = new Set(reorderSlots(favoriteTrackIds()));
    AppState.favorites = reordered;
    AppState.manualFavoriteOrder = true;
    persist("favorites");
    render();
    showActionFeedback("已调整喜欢列表的顺序", () => {
      if (AppState.favorites !== reordered || AppState.favorites.size !== previous.size || [...previous].some(id => !AppState.favorites.has(id))) {
        showActionFeedback("喜欢列表已更新，无法撤销这次排序");
        return;
      }
      AppState.favorites = previous;
      AppState.manualFavoriteOrder = wasManual;
      persist("favorites");
      render();
      showActionFeedback("已恢复原来的顺序");
    });
    return;
  } else {
    const previousSort = AppState.librarySort;
    const previous = AppState.tracks;
    const nextSort = AppState.currentCollection ? AppState.librarySort : "manual";
    const base = !AppState.currentCollection && AppState.librarySort !== "manual" && visible.size < AppState.tracks.length
      ? sortLibraryTracks([...AppState.tracks]) : AppState.tracks;
    let slot = 0;
    AppState.tracks = base.map(track => visible.has(track.id) ? visible.get(ordered[slot++]) : track);
    AppState.librarySort = nextSort;
    if (visible.size < AppState.tracks.length) {
      const reordered = AppState.tracks;
      showActionFeedback("已调整筛选结果的顺序", () => {
        if (AppState.tracks !== reordered || AppState.tracks.length !== previous.length || AppState.librarySort !== nextSort) {
          showActionFeedback("音乐库已更新，无法撤销这次排序");
          return;
        }
        const playingId = AppState.tracks[AppState.currentIndex]?.id;
        AppState.tracks = previous;
        AppState.librarySort = previousSort;
        reconcileCurrentTrack(playingId);
        persist();
        render();
        showActionFeedback("已恢复原来的顺序");
      });
    }
  }
  reconcileCurrentTrack(currentId);
  persist();
  render();
}

function closePageMenus() {
  window.MedoMenus.close();
  const picker = document.querySelector("#listening-month-picker");
  if (picker.matches(":popover-open")) picker.hidePopover();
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
  document.querySelector("#playlist-overview-count").hidden = pageView !== "playlists";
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

const pageScrollPositions = new Map();
let renderedPageKey = null;
let renderedSearch = "";
function render(navigation, returnScrollTop) {
  const main = document.querySelector("main");
  if (AppState.currentView === "player") {
    AppState.underlayDirty = true;
    renderPage(main.scrollTop);
    return;
  }
  const route = { view: AppState.currentView, playlist: AppState.currentPlaylist, sort: AppState.currentSort, collection: AppState.currentCollection };
  const key = JSON.stringify(route);
  const changed = key !== renderedPageKey;
  if (navigation === "return-from-player" && !changed && !AppState.underlayDirty && renderedSearch === AppState.query) {
    applyViewShellState();
    document.querySelector("#back-button").disabled =
      AppState.currentView === "library" && !AppState.currentPlaylist && !AppState.currentCollection && !AppState.selectedTrackIds.size;
    return;
  }
  AppState.underlayDirty = false;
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
  if (!AppState.selectedTrackIds.size) AppState.multiSelectionMode = false;
  renderPage(savedScrollTop, Boolean(motion), viewportHeight);
  if (outgoingTop !== savedScrollTop || savedScrollTop) main.scrollTop = savedScrollTop;
  if (motion) pageMotion.enter(motion);
  else pageMotion.checkFlight();
}

function renderEmptyState(count) {
  AppState.emptyState.classList.toggle("hidden", count > 0);
  const searching = Boolean(AppState.query);
  const states = {
    favorites: ["还没有喜欢的歌曲", "点击歌曲旁的爱心，将它收藏到这里。"],
    recent: showingPlayRanking()
      ? ["暂无上榜歌曲", "播放音乐库中的歌曲后，这里会按累计播放次数展示前 100 首。"]
      : ["还没有播放记录", "播放歌曲后，你可以在这里快速找到它。"],
    now: ["正在播放列表为空", "播放歌曲，或将歌曲添加到正在播放。"],
    playlists: ["还没有歌单", "创建歌单，或导入已有的播放列表。"]
  };
  const searchState = AppState.currentView === "playlists"
    ? ["没有匹配的播放列表", "试试其他名称，或者清空搜索查看全部播放列表。"]
    : ["没有匹配的歌曲", "试试其他关键词，或者清空搜索查看全部歌曲。"];
  const [title, detail] = searching ? searchState
    : AppState.currentPlaylist ? ["歌单尚未添加歌曲", "使用上方的添加歌曲按钮，充实这个歌单。"]
    : states[AppState.currentView] || ["这里还没有音乐", "添加电脑上的歌曲，或者导入已有的播放列表。"];
  AppState.emptyState.querySelector("h2").textContent = title;
  const icons = { favorites: "\uEB51", recent: "\uE823", now: "\uE768", playlists: "\uE8FD" };
  AppState.emptyState.querySelector(".empty-state-icon").textContent = searching ? "\uE721" : AppState.currentPlaylist ? "\uE8FD" : icons[AppState.currentView] || "\uE8D6";
  AppState.emptyState.querySelector("p").textContent = detail;
  AppState.emptyState.querySelector("#empty-add").hidden = searching || Boolean(AppState.currentPlaylist) || AppState.currentView !== "library";
  AppState.emptyState.querySelector("#empty-zpl").hidden = searching || Boolean(AppState.currentPlaylist) || !["library", "playlists"].includes(AppState.currentView);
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

async function showTrackContextMenu(trackId, event, inQueue = false) {
  event.preventDefault();
  if (inQueue && (getDraggedQueueTrackId() || event.pointerType === "touch")) return;
  const track = AppState.tracks.find((item) => item.id === trackId);
  if (!track) return;
  const playlistName = AppState.currentPlaylist;
  const result = await window.MedoMenus.track({
    canSave: !track.transient,
    playlists: AppState.playlists.map((item) => item.name),
    currentPlaylist: playlistName,
    inQueue,
    isCurrent: trackId === playbackTargetId(),
    favorite: AppState.favorites.has(trackId)
  }, event);
  if (!result || (inQueue && (AppState.currentView !== "player" || !AppState.playbackQueueIds.includes(trackId)))) return;

  const currentTrackIndex = AppState.tracks.findIndex((item) => item.id === trackId);
  const currentTrack = AppState.tracks[currentTrackIndex];
  if (!currentTrack) return;
  if (result.action === "play") {
    playTrack(currentTrackIndex, inQueue);
  } else if (result.action === "play-next" || result.action === "add-to-queue") {
    const queueWasEmpty = !inQueue && !AppState.playbackQueueIds.some((id) => AppState.tracks.some((item) => item.id === id));
    const playNext = result.action === "play-next";
    const added = enqueueTracks([trackId], playNext);
    showActionFeedback(!added ? "所选歌曲已是当前播放歌曲" :
      playNext ? "已安排为下一首播放" : "已添加到正在播放");
    schedulePersist(["queue", "playback"]);
    if (inQueue) renderPlaybackDetail(event.type === "keydown" ? trackId : null);
    if (queueWasEmpty && added) playTrack(currentTrackIndex, true);
  } else if (result.action === "toggle-favorite") {
    toggleFavorite(trackId);
  } else if (result.action === "remove-from-queue") {
    await removeTrackFromPlaybackQueue(trackId);
  } else if (result.action === "create-playlist") {
    await createPlaylistWithTracks([trackId]);
  } else if (result.action === "add-to-playlist") {
    const playlist = AppState.playlists.find((item) => item.name === result.playlist);
    if (!playlist || !canSavePlaylistTracks([currentTrack])) return;
    const included = playlistMemberIds(playlist).includes(trackId);
    showActionFeedback(included ? "歌曲已在该歌单中" : `已添加到“${playlist.name}”`);
    if (!included) {
      if (!addTracksToPlaylist(playlist, [trackId])) return;
      persist();
      renderPlaylists();
    }
  } else if (result.action === "remove-from-playlist") {
    const playlist = AppState.playlists.find((item) => item.name === playlistName);
    if (!playlist) return;
    playlist.trackIds = playlistMemberIds(playlist).filter((id) => id !== trackId);
    currentTrack.playlists = (currentTrack.playlists || []).filter((name) => name !== playlist.name);
    persist();
    render();
  } else if (result.action === "remove-from-library") {
    if (!await confirmPlaylistAction("删除歌曲", `从 MedoMusic 音乐库中删除“${currentTrack.title}”？\n不会删除本地音频文件。`)) return;
    const currentId = AppState.tracks[AppState.currentIndex]?.id;
    if (currentTrack.path && (currentTrack.sourceDirectory || managedFolderForFile(currentTrack.path))) {
      AppState.excludedLibraryPaths.add(normalizedWindowsPath(currentTrack.path));
    }
    AppState.tracks = AppState.tracks.filter((item) => item.id !== trackId);
    AppState.playbackQueueIds = AppState.playbackQueueIds.filter((id) => id !== trackId);
    AppState.recent = AppState.recent.filter((id) => id !== trackId);
    AppState.favorites.delete(trackId);
    AppState.playlists.forEach((playlist) => {
      if (Array.isArray(playlist.trackIds)) playlist.trackIds = playlist.trackIds.filter((id) => id !== trackId);
    });
    reconcileCurrentTrack(currentId);
    persist();
    render();
  } else if (result.action === "show-album") {
    AppState.selectedTrackIds.clear();
    AppState.currentPlaylist = null;
    AppState.currentView = "library";
    AppState.currentSort = "albums";
    AppState.currentCollection = { type: "albums", name: currentTrack.album || "未知专辑", albumArtist: albumArtistName(currentTrack), anchorId: trackId };
    AppState.currentCollection.format = albumCollectionFormat(currentTrack);
    setActiveNav(document.querySelector('.nav-item[data-view="library"]'));
    document.querySelectorAll(".pivot").forEach((item) =>
      item.classList.toggle("active", item.dataset.sort === "albums")
    );
    render("navigate");
  } else if (result.action === "edit-info") {
    const edits = await editTrackInfo(currentTrack);
    if (!edits) return;
    const updated = AppState.tracks.find((item) => item.id === trackId);
    if (!updated) return;
    updated.title = edits.title || updated.title;
    updated.artist = edits.artist || "未知艺术家";
    updated.album = edits.album || "未知专辑";
    updated.userEditedMetadata = true;
    updated.metadataLoaded = true;
    persist();
    if (inQueue && AppState.currentView === "player" && trackId === AppState.tracks[AppState.currentIndex]?.id) updateNowPlaying(updated);
    else render();
  } else if (result.action === "properties") {
    const properties = await window.medo.showTrackProperties(currentTrack.path);
    showTrackPropertiesDialog(currentTrack, properties);
  } else if (result.action === "open-location") {
    const opened = await window.medo.showTrackInFolder(currentTrack.path);
    if (!opened) showPlaybackError(currentTrack, "无法打开歌曲所在位置");
  } else if (result.action === "select") {
    AppState.selectedTrackIds.clear();
    AppState.selectedTrackIds.add(trackId);
    AppState.multiSelectionMode = false;
    syncSelectionState();
  }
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
  const overview = AppState.currentView === "playlists" ? AppState.playlists.filter(item => item.name.toLowerCase().includes(AppState.query)) : null;
  const visible = settingsOpen || overview ? [] : visibleTracks();
  // Batch actions operate on the visible tracks, including off-screen virtual rows.
  if (!settingsOpen && AppState.selectedTrackIds.size) {
    const selected = new Set();
    for (const track of visible) if (AppState.selectedTrackIds.has(track.id)) selected.add(track.id);
    AppState.selectedTrackIds = selected;
    if (!AppState.selectedTrackIds.size) AppState.multiSelectionMode = false;
  }
  document.querySelector("#back-button").disabled =
    AppState.currentView === "library" && !AppState.currentPlaylist && !AppState.currentCollection && !AppState.selectedTrackIds.size;
  const showLibraryTools = (AppState.currentView === "library" || AppState.currentView === "recent") && !AppState.currentPlaylist && !AppState.currentCollection;
  const hasSelection = AppState.selectedTrackIds.size > 0;
  const selectionVisible = AppState.multiSelectionMode && !settingsOpen && !playbackDetailOpen;
  main.classList.toggle("selection-mode", selectionVisible);
  setSelectionActionsVisible(selectionVisible);
  document.querySelector("#selection-count").textContent = `已选择 ${AppState.selectedTrackIds.size} 首`;
  document.querySelector("#shuffle-all").hidden = hasSelection || AppState.currentView !== "library" || !showLibraryTools || AppState.currentSort !== "songs";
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
  if (settingsOpen) {
    renderFolders();
    renderPlaylistHero([]);
    scheduleSettingsIndex();
    return;
  }

  if (overview) document.querySelector("#playlist-overview-count").textContent = `${overview.length} 个播放列表`;
  renderPlaylistHero(visible);
  metadataObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach(async (entry) => {
      const group = collectionMetadata.get(entry.target);
      if (group) {
        group.visible = entry.isIntersecting;
        if (!group.visible || group.loading) return;
        group.loading = true;
        try {
          while (group.next < group.tracks.length && group.visible && entry.target.isConnected &&
              observer === metadataObserver && ["library", "recent"].includes(AppState.currentView === "player" ? AppState.viewBeforePlayer : AppState.currentView)) {
            const member = group.tracks[group.next++];
            if (!member.metadataLoaded) await loadMetadata(member);
          }
          if (group.next === group.tracks.length) observer.unobserve(entry.target);
        } finally { group.loading = false; }
        return;
      }
      if (!entry.isIntersecting || !entry.target.isConnected) return;
      observer.unobserve(entry.target);
      const track = AppState.tracks.find((item) => item.id === entry.target.dataset.trackId);
      if (track) loadMetadata(track);
    });
  }, {
    root: document.querySelector("main"),
    rootMargin: "240px 0px"
  });
  document.querySelector("#track-count").textContent = overview ? `${overview.length} 个播放列表` : `${visible.length} 首歌曲`;
  renderEmptyState(overview ? overview.length : visible.length);
  if (!previousRows) {
    AppState.trackList.replaceChildren();
    AppState.trackList.className = "track-list";
    AppState.trackList.style.removeProperty("height");
  }
  const compactHeading = document.querySelector("#compact-track-heading");
  compactHeading.hidden = true;

  if (overview) {
    AppState.trackList.className = "track-list playlist-overview-list";
    const playlistOverviewIndex = new Map(AppState.tracks.map(track => [track.id, track]));
    const items = overview.map((playlist) => {
      const memberIds = playlistMemberIds(playlist);
      const firstId = memberIds.find(id => playlistOverviewIndex.has(id));
      const firstTrack = playlistOverviewIndex.get(firstId);
      return {
        name: playlist.name,
        count: memberIds.length,
        cover: playlist.cover || firstTrack?.cover || AppState.missingArt,
        firstTrackId: playlist.cover ? null : firstTrack?.id || null
      };
    });
    items.forEach((item) => {
      const button = document.createElement("button");
      button.className = "playlist-overview-item";
      button.dataset.playlistName = item.name;
      button.title = item.name;
      if (item.firstTrackId) button.dataset.trackId = item.firstTrackId;
      button.innerHTML = '<img class="playlist-overview-cover" alt="" loading="lazy" decoding="async"><strong></strong><small></small>';
      button.querySelector("img").src = item.cover;
      button.querySelector("strong").textContent = item.name;
      button.querySelector("small").textContent = `${item.count} 首歌曲`;
      if (item.firstTrackId) {
        const firstTrack = playlistOverviewIndex.get(item.firstTrackId);
        if (firstTrack && !firstTrack.metadataLoaded) loadMetadata(firstTrack).catch(() => {});
      }
      button.addEventListener("click", () => {
        openPlaylistView(item.name);
      });
      AppState.trackList.append(button);
    });
    return;
  }

  if (!AppState.currentPlaylist && !AppState.currentCollection && (AppState.currentView === "library" || AppState.currentView === "recent") &&
      (AppState.currentSort === "artists" || AppState.currentSort === "albums")) {
    renderCollectionCards(visible, savedScrollTop);
    return;
  }

  compactHeading.hidden = AppState.displayMode !== "compact" || !visible.length;
  compactHeading.classList.toggle("with-play-count", AppState.currentView === "recent");
  compactHeading.querySelector(".heading-play-count").hidden = AppState.currentView !== "recent";
  const rowTemplate = document.createElement("div");
  rowTemplate.innerHTML = `
    <button type="button" class="row-leading" title="选择歌曲"><span class="row-number" aria-hidden="true"></span><img class="row-cover" alt="" loading="lazy" decoding="async"><span class="selection-check glyph" aria-hidden="true">&#xE73E;</span></button>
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
  const createTrackRow = (track) => {
    const row = rowTemplate.cloneNode(true);
    row.dataset.trackId = track.id;
    updateRowLabels(row, track);
    const selectionButton = row.querySelector(".row-leading");
    row.querySelector(".row-cover").src = track.cover || AppState.missingArt;
    let longPressTimer = null;
    let beginTrackDrag = null;
    let dragReadyAt = 0;
    let pointerId = null;
    let dragMotion = null;
    let dragPointerX = 0;
    let dragPointerY = 0;
    let suppressCheckboxPlaybackUntil = 0;
    row.addEventListener("click", () => {
      if (Date.now() < suppressRowClickUntil) return;
      if (AppState.multiSelectionMode) {
        AppState.selectedTrackIds.has(track.id) ? AppState.selectedTrackIds.delete(track.id) : AppState.selectedTrackIds.add(track.id);
        if (!AppState.selectedTrackIds.size) AppState.multiSelectionMode = false;
      } else {
        AppState.selectedTrackIds.clear();
        AppState.selectedTrackIds.add(track.id);
      }
      syncSelectionState();
    });
    row.addEventListener("dblclick", (event) => {
      if (AppState.multiSelectionMode || event.target.closest("button, .selection-check") || Date.now() < suppressCheckboxPlaybackUntil) return;
      AppState.selectedTrackIds.delete(track.id);
      AppState.multiSelectionMode = false;
      syncSelectionState();
      playTrack(AppState.tracks.findIndex(item => item.id === track.id));
    });
    selectionButton.addEventListener("click", (event) => {
      event.stopPropagation();
      suppressCheckboxPlaybackUntil = Date.now() + 500;

      if (!AppState.multiSelectionMode) {
        AppState.selectedTrackIds.clear();
        AppState.multiSelectionMode = true;
      }
      AppState.selectedTrackIds.has(track.id) ? AppState.selectedTrackIds.delete(track.id) : AppState.selectedTrackIds.add(track.id);
      if (!AppState.selectedTrackIds.size) AppState.multiSelectionMode = false;
      syncSelectionState();
    });
    row.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary || pointerId !== null || !canReorderTracks() ||
          event.target.closest("button, .row-leading")) return;
      clearTimeout(longPressTimer);
      pointerId = event.pointerId;
      dragPointerX = event.clientX;
      dragPointerY = event.clientY;
      dragReadyAt = performance.now() + 220;
      beginTrackDrag = () => {
        draggedTrackId = track.id;
        row.classList.add("drag-ready");
        row.setPointerCapture(pointerId);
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
        dragMotion = followListDrag(row, dragPreview, dragPointerX, dragPointerY, {
          scroller: "main", row: ".track-row", speed: 6000
        });
        document.body.classList.add("track-drag-active");
        navigator.vibrate?.(20);
      };
    });
    row.addEventListener("pointermove", (event) => {
      if (!(event.buttons & 1)) {
        beginTrackDrag = null;
        return;
      }
      if (event.pointerId === pointerId && draggedTrackId !== track.id && beginTrackDrag &&
          Math.hypot(event.clientX - dragPointerX, event.clientY - dragPointerY) >= 6) {
        if (performance.now() >= dragReadyAt) beginTrackDrag();
        else beginTrackDrag = null;
      }
      if (draggedTrackId !== track.id || event.pointerId !== pointerId) return;
      event.preventDefault();
      row.classList.add("dragging");
      dragMotion?.move(event);
    });
    row.addEventListener("pointerleave", () => {
      if (draggedTrackId !== track.id) { pointerId = null; beginTrackDrag = null; }
    });
    ["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
      row.addEventListener(eventName, (event) => {
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        clearTimeout(longPressTimer);
        beginTrackDrag = null;
        if (draggedTrackId === track.id) {
          suppressRowClickUntil = Date.now() + 350;
          const dropTargetId = dragMotion?.finish(event)?.dataset.trackId;
          if (eventName === "pointerup" && dropTargetId && dropTargetId !== track.id) {
            reorderTrack(track.id, dropTargetId);
          }
        }
        draggedTrackId = null;
        dragMotion = null;
        document.body.classList.remove("track-drag-active");
        row.classList.remove("dragging", "drag-ready");
      });
    });
    row.querySelector(".row-play").addEventListener("click", (event) => {
      event.stopPropagation();
      playTrack(AppState.tracks.findIndex(item => item.id === track.id));
    });
    row.querySelector(".row-queue").disabled = Boolean(track.transient);
    if (track.transient) row.querySelector(".row-queue").title = "外部歌曲无法保存到歌单，请先导入音乐库";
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
      showActionFeedback(playlistMemberIds(target).includes(track.id) ? "歌曲已在该歌单中" : `已添加到“${target.name}”`);
      if (!addTracksToPlaylist(target, [track.id])) return;
      persist();
      renderPlaylists();
    });
    row.querySelector(".row-favorite").addEventListener("click", (event) => {
      event.stopPropagation();
      toggleFavorite(track.id);
      if (event.detail) animatePlayerToolButton(event.currentTarget);
    });
    row.addEventListener("contextmenu", (event) => showTrackContextMenu(track.id, event));
    return row;
  };
  const rowHeight = AppState.displayMode === "compact" ? 48 : 66;
  const stride = rowHeight + 2;
  const rows = new Map();
  let frame = null;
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
      const existing = previousRows?.get(track);
      const row = existing || createTrackRow(track);
      if (existing) previousRows.delete(track);
      const selected = AppState.selectedTrackIds.has(track.id);
      row.className = `track-row${track.id === AppState.tracks[AppState.currentIndex]?.id ? " active" : ""}${selected ? " selected" : ""}`;
      if (row.dataset.index !== String(index)) {
        row.dataset.index = index;
        row.querySelector(".row-number").textContent = index + 1;
      }
      row.querySelector(".row-leading").setAttribute("aria-pressed", String(selected));
      syncFavoriteControl(row.querySelector(".row-favorite"), track);
      const playCount = row.querySelector(".play-count");
      playCount.hidden = AppState.currentView !== "recent";
      playCount.textContent = playCount.hidden ? "" : `${mergedPlayCount(track)} 次播放`;
      row.style.top = `${index * stride}px`;
      row.style.height = `${rowHeight}px`;
      if (!row.isConnected || row.nextElementSibling !== next) AppState.trackList.insertBefore(row, next);
      next = row;
      rows.set(index, row);
      observeMetadataRow(row, track);
    }
  };
  const scheduleWindow = () => { if (frame === null) frame = requestAnimationFrame(renderWindow); };
  const navigateResults = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.target.closest(".row-play")?.closest(".track-row");
    if (!row) return;
    const index = Number(row.dataset.index);
    const page = Math.max(1, Math.floor(main.clientHeight / stride) - 1);
    const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: visible.length - 1,
      PageUp: index - page, PageDown: index + page }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (target < 0 && AppState.query && event.key === "ArrowUp") { focusSearch(); return; }
    const next = Math.min(visible.length - 1, Math.max(0, target));
    if (!rows.has(next)) {
      main.scrollTop += AppState.trackList.getBoundingClientRect().top - main.getBoundingClientRect().top + next * stride;
      if (frame !== null) cancelAnimationFrame(frame);
      renderWindow();
    }
    const nextRow = rows.get(next);
    nextRow?.querySelector(".row-play").focus({ preventScroll: true });
    nextRow?.scrollIntoView({ block: "nearest", behavior: "instant" });
  };
  AppState.trackList.addEventListener("keydown", navigateResults);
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
    AppState.trackList.removeEventListener("keydown", navigateResults);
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

function showActionFeedback(message, undo = null, actionLabel = "撤销") {
  let toast = document.querySelector("#action-feedback");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "action-feedback";
    toast.className = "action-feedback";
    toast.setAttribute("role", "status");
    document.body.append(toast);
  }
  clearTimeout(showActionFeedback.timer);
  toast.replaceChildren();
  const label = document.createElement("span");
  label.textContent = message;
  toast.append(label);
  if (undo) {
    const button = document.createElement("button");
    button.textContent = actionLabel;
    button.addEventListener("click", undo, { once: true });
    toast.append(button);
  }
  toast.hidden = false;
  toast.inert = false;
  showActionFeedback.timer = setTimeout(() => { toast.inert = true; toast.hidden = true; }, undo ? 8000 : 3500);
}
