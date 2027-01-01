// Catalog queries work in track IDs. Keep playlist ordering, search,
// format selection and cross-format play counts independent of the DOM.
function playlistTrackIds() {
  return new Set(AppState.playlists.flatMap(playlistMemberIds));
}

function playlistMemberIds(playlist) {
  if (!playlist) return [];
  if (Array.isArray(playlist.trackIds)) return playlist.trackIds;
  // Older profiles recorded membership on each track.
  return AppState.tracks.filter(track => !track.transient && track.playlists?.includes(playlist.name)).map(track => track.id);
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

// Older profiles may only have per-file play counts. Sum them once for
// batch consumers, including tracks with zero plays and alternate formats.
function legacyPlayCounts(tracks = AppState.tracks) {
  const totals = new Map();
  for (const track of tracks) {
    const count = Number(track.playCount);
    if (track.transient || !Number.isFinite(count) || count <= 0) continue;
    const identity = normalizedSongIdentity(track);
    totals.set(identity, (totals.get(identity) || 0) + count);
  }
  return totals;
}

function mergedPlayCount(track, counts = null) {
  if (!track || track.transient) return 0;
  const identity = normalizedSongIdentity(track);
  if (AppState.playStats[identity] > 0) return AppState.playStats[identity];
  return (counts || legacyPlayCounts()).get(identity) || 0;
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
  for (const id of wanted) {
    const track = trackById(id);
    if (track && !track.transient) byId.set(id, normalizedSongIdentity(track));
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
    const count = Number(track.playCount);
    if (Number.isFinite(count) && count > 0) group.count += count;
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
  let migrated = false;
  const result = songs.slice(0, 100).map(({ identity, preferred, count }) => {
    if (count > 0 && AppState.playStats[identity] !== count) {
      AppState.playStats[identity] = count;
      migrated = true;
    }
    return preferred;
  });
  if (!ranked && (result.length !== AppState.recent.length || result.some((track, i) => track.id !== AppState.recent[i]))) {
    AppState.recent = result.map(track => track.id);
    migrated = true;
  }
  if (migrated) schedulePersist("recent");
  return result;
}

// normalizeRecentVersions has already combined legacy counts. Zero plays
// are valid and must not trigger another full library scan for every row.
function recentPlayCount(track) {
  return AppState.playStats[normalizedSongIdentity(track)] || 0;
}

function recordTrackPlayback(track) {
  if (track.transient) return;
  const identity = normalizedSongIdentity(track);
  const versions = tracksWithSameSongIdentity(track);
  const nextCount = mergedPlayCount(track, legacyPlayCounts(versions)) + 1;
  AppState.playStats[identity] = nextCount;
  for (const version of versions) TrackChanges.setPlayCount(version, nextCount);
  const preferred = versions.find(version => String(version.format).toUpperCase() === "FLAC") || versions[0] || track;
  const remaining = new Set(AppState.recent);
  for (const version of versions) remaining.delete(version.id);
  const available = trackPositions();
  AppState.recent = [preferred.id, ...AppState.recent.filter(id => remaining.has(id) && available.has(id))].slice(0, 100);
  // The shared play count is persisted with history, independently of the library index.
  schedulePersist("recent");
  if (AppState.currentView === "recent") AppEvents.emit("catalog:changed");
}

function retainCatalogReferences() {
  const before = AppState.favorites.size;
  for (const id of AppState.favorites) if (!isLibraryTrackId(id)) AppState.favorites.delete(id);
  if (before !== AppState.favorites.size) schedulePersist("favorites");
  const recent = AppState.recent.filter(isLibraryTrackId);
  if (recent.length !== AppState.recent.length) {
    AppState.recent = recent;
    schedulePersist("recent");
  }
}

function reorderRecent(ids) {
  AppState.recent = ids;
  persist("recent");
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

// Sorting works on a detached array. Never reorder the indexed library in place.
/** @param {Track[]} items */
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

/** @returns {Track[]} */
function visibleTracks() {
  const terms = AppState.query.split(/\s+/);
  const selectedPlaylist = AppState.playlists.find((playlist) => playlist.name === AppState.currentPlaylist);
  const orderedIds = AppState.currentPlaylist ? playlistMemberIds(selectedPlaylist)
    : AppState.currentView === "now" ? AppState.playbackQueueIds : AppState.currentView === "favorites" ? favoriteTrackIds() : null;
  let result;
  if (orderedIds) {
    result = orderedIds.map(trackById).filter(Boolean);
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

function albumCollectionFormat(selectedTrack) {
  const albumName = selectedTrack.album || "未知专辑";
  const artist = albumArtistName(selectedTrack).toLowerCase();
  const albumTracks = AppState.tracks.filter(track => !track.transient && (track.album || "未知专辑") === albumName &&
    albumArtistName(track).toLowerCase() === artist);
  return albumHasFormatEditions(albumTracks) ? String(selectedTrack.format || "其他").toUpperCase() : null;
}

function toggleFavorite(id = AppState.tracks[AppState.currentIndex]?.id) {
  const track = trackById(id);
  if (track && (!track.transient || AppState.favorites.has(id))) setTrackFavorite(track, !AppState.favorites.has(id));
}

function setTrackFavorite(track, active) {
  if (AppState.favorites.has(track.id) === active) return;
  if (active) AppState.favorites.add(track.id);
  else AppState.favorites.delete(track.id);
  schedulePersist("favorites");
  AppEvents.emit("favorite:changed", track, active);
}

function reorderFavorites(ids) {
  const previous = AppState.favorites;
  const wasManual = AppState.manualFavoriteOrder;
  const reordered = new Set(ids);
  AppState.favorites = reordered;
  AppState.manualFavoriteOrder = true;
  persist("favorites");
  AppEvents.emit("catalog:changed");
  showActionFeedback("已调整喜欢列表的顺序", () => {
    if (AppState.favorites !== reordered || AppState.favorites.size !== previous.size || [...previous].some(id => !AppState.favorites.has(id))) {
      showActionFeedback("喜欢列表已更新，无法撤销这次排序");
      return;
    }
    AppState.favorites = previous;
    AppState.manualFavoriteOrder = wasManual;
    persist("favorites");
    AppEvents.emit("catalog:changed");
    showActionFeedback("已恢复原来的顺序");
  });
}
