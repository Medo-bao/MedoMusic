// Only three reads may run at once. A queued or in-flight result can
// mutate the catalog only while it still owns the corresponding request.
let activeMetadataReads = 0;
const metadataWaiters = new Map();
const metadataRequests = new Map();

function cancelMetadataRead(id) {
  metadataRequests.delete(id);
  metadataWaiters.get(id)?.start(false);
  metadataWaiters.delete(id);
}

function clearMetadataRequests() {
  for (const id of metadataRequests.keys()) cancelMetadataRead(id);
}

AppEvents.on("catalog:reindexed", indexes => {
  for (const id of metadataRequests.keys()) if (!indexes.has(id)) cancelMetadataRead(id);
});

document.addEventListener("error", event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.src.startsWith("medo-media://local/cover?")) return;
  const affected = AppState.tracks.filter(track => track.cover === image.src);
  image.src = AppState.missingArt;
  for (const track of affected) {
    TrackChanges.invalidateMetadata(track);
    loadMetadata(track).catch(() => {});
  }
}, true);

function acquireMetadataSlot(id, target) {
  // A refresh can invalidate a queued read before its turn arrives.
  metadataWaiters.get(id)?.start(false);
  if (activeMetadataReads < 3) {
    activeMetadataReads += 1;
    return Promise.resolve(true);
  }
  return new Promise(start => metadataWaiters.set(id, { target, start }));
}

function releaseMetadataSlot() {
  // Give the song the user selected the next slot, even after a long scroll.
  const playing = playbackTargetId();
  while (metadataWaiters.size) {
    const id = metadataWaiters.has(playing) ? playing : metadataWaiters.keys().next().value;
    const { target, start } = metadataWaiters.get(id);
    metadataWaiters.delete(id);
    const needed = id === playing || !target || target.isConnected;
    start(needed);
    if (needed) return;
  }
  activeMetadataReads -= 1;
}

function applyTrackInfoEdit(trackId, edits) {
  const updated = trackById(trackId);
  if (!updated) return false;
  const artist = updated.artist;
  const album = updated.album;
  // The shared count may be newer than the per-file snapshot after a restart.
  const count = AppState.playStats[normalizedSongIdentity(updated)];
  if (count > 0) TrackChanges.setPlayCount(updated, count);
  TrackChanges.editLabels(updated, edits);
  updateAlbumRoute(updated);
  // Keep pending format and artwork reads alive. They honor user-edited labels.
  persist("metadata");
  AppEvents.emit("metadata:changed", updated, {
    artistChanged: artist !== updated.artist,
    albumChanged: album !== updated.album || artist !== updated.artist,
    songChanged: true
  });
  return true;
}

/** @param {Track} track */
async function loadMetadata(track, target = null) {
  if (track.metadataLoaded || metadataRequests.has(track.id)) {
    const queued = metadataWaiters.get(track.id);
    if (queued?.target) queued.target = target;
    return metadataRequests.get(track.id);
  }
  const request = (async () => {
    if (!await acquireMetadataSlot(track.id, target)) {
      if (metadataRequests.get(track.id) === request) metadataRequests.delete(track.id);
      return null;
    }
    let metadata;
    try {
      if (metadataRequests.get(track.id) !== request) return null;
      metadata = await window.medo.readMetadata(track.path);
    } catch {
      metadata = null;
    } finally {
      releaseMetadataSlot();
    }
    if (metadataRequests.get(track.id) !== request) return null;
    metadataRequests.delete(track.id);
    if (!metadata) return null;
    const previousArtist = track.artist;
    const previousAlbum = track.album;
    const previousTitle = track.title;
    const previousAlbumArtist = albumArtistName(track);
    const orderChanged = (track.discNumber || null) !== (metadata.discNumber || null) ||
      (track.trackNumber || null) !== (metadata.trackNumber || null);
    TrackChanges.applyMetadata(track, metadata);
    updateAlbumRoute(track);
    if (!track.transient) schedulePersist("metadata");
    const artistChanged = previousArtist !== track.artist;
    const songChanged = artistChanged || previousTitle !== track.title || previousAlbum !== track.album;
    const albumChanged = previousAlbumArtist !== albumArtistName(track) || previousAlbum !== track.album ||
      previousTitle !== track.title || (orderChanged && AppState.currentCollection?.type === "albums");
    AppEvents.emit("metadata:changed", track, { artistChanged, songChanged, albumChanged });
    return metadata;
  })();
  metadataRequests.set(track.id, request);
  return request;
}
