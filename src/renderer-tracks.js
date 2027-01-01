// The library publishes arrays of read-only tracks. Keep object identity stable
// for the player and in-flight metadata reads. Only these operations edit a record.
const TrackChanges = {
  /** @param {TrackRecord[]} tracks */
  restore(tracks, refreshCovers) {
    let refreshed = false;
    for (const track of tracks) {
      if (track.metadataLoaded && !Object.hasOwn(track, "albumArtist")) track.metadataLoaded = false;
      if (refreshCovers && track.cover?.startsWith("medo-media://local/cover?")) {
        TrackChanges.invalidateMetadata(track);
        refreshed = true;
      }
    }
    return refreshed;
  },

  /** @param {Track} incoming @returns {Track} */
  create(incoming, transient = false) {
    const track = { ...incoming, addedAt: incoming.addedAt || Date.now() };
    if (incoming.playlists) track.playlists = [...new Set(incoming.playlists)];
    if (transient) track.transient = true;
    else delete track.transient;
    return track;
  },

  /** @param {TrackRecord} track @param {string | null} folder */
  setSource(track, folder) {
    if (folder) track.sourceDirectory = folder;
    else delete track.sourceDirectory;
  },

  /** @param {TrackRecord} track @param {Track} incoming */
  merge(track, incoming) {
    let changed = false;
    let fileChanged = false;
    /** @template {Exclude<keyof TrackRecord, "id">} K @param {K} key @param {TrackRecord[K]} value */
    const update = (key, value) => {
      if (track[key] !== value) { track[key] = value; changed = true; }
    };
    update("path", incoming.path);
    update("url", incoming.url);
    for (const key of /** @type {const} */ (["createdAt", "modifiedAt", "fileSize"])) {
      if (incoming[key] === undefined) continue;
      if (key !== "createdAt" && (Number(track[key]) || 0) !== (Number(incoming[key]) || 0)) fileChanged = true;
      update(key, incoming[key]);
    }
    if (fileChanged) TrackChanges.invalidateMetadata(track);
    if (!track.userEditedMetadata) {
      if (!track.artist && incoming.artist) update("artist", incoming.artist);
      if (incoming.artist && (!track.title || track.title.includes(" - "))) update("title", incoming.title);
    }
    if (incoming.playlists?.length) {
      const names = new Set([...(track.playlists || []), ...incoming.playlists]);
      changed = TrackChanges.setPlaylists(track, [...names]) || changed;
    }
    if (!track.sourceDirectory && incoming.sourceDirectory) update("sourceDirectory", incoming.sourceDirectory);
    if (track.transient) { delete track.transient; changed = true; }
    return { changed, fileChanged };
  },

  /** @param {TrackRecord} track @param {number} count */
  setPlayCount(track, count) {
    track.playCount = count;
  },

  /** @param {TrackRecord} track @param {Pick<Track, "title" | "artist" | "album">} edits */
  editLabels(track, edits) {
    track.title = edits.title;
    track.artist = edits.artist || "未知艺术家";
    track.album = edits.album || "未知专辑";
    track.userEditedMetadata = true;
  },

  /** @param {TrackRecord} track */
  invalidateMetadata(track) {
    track.cover = null;
    track.metadataLoaded = false;
  },

  /** @param {TrackRecord} track @param {Partial<Track>} metadata */
  applyMetadata(track, metadata) {
    if (!track.userEditedMetadata) {
      track.title = metadata.title || track.title;
      track.artist = metadata.artist || track.artist || "未知艺术家";
      track.album = metadata.album || track.album;
    }
    track.albumArtist = metadata.albumArtist || null;
    track.discNumber = metadata.discNumber || null;
    track.trackNumber = metadata.trackNumber || null;
    track.cover = metadata.cover || null;
    track.duration = metadata.duration || null;
    track.bitrate = metadata.bitrate || null;
    track.sampleRate = metadata.sampleRate || null;
    track.bitsPerSample = metadata.bitsPerSample || null;
    track.metadataLoaded = true;
  },

  /** @param {TrackRecord} track @param {readonly string[]} names */
  setPlaylists(track, names) {
    const current = track.playlists || [];
    if (names.length === current.length && names.every((name, i) => current[i] === name)) return false;
    track.playlists = [...names];
    return true;
  },

  /** @param {TrackRecord} track @param {string} name */
  addPlaylist(track, name) {
    if (!track.playlists?.includes(name)) track.playlists = [...(track.playlists || []), name];
  },

  /** @param {TrackRecord} track @param {string} name */
  removePlaylist(track, name) {
    if (track.playlists?.includes(name)) track.playlists = track.playlists.filter(item => item !== name);
  }
};
