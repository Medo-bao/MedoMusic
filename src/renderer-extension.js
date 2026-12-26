// MyFirefly external control bridge.
function extensionTrack(track) {
  if (!track) return null;
  return {
    id: track.id,
    path: track.path,
    title: track.title,
    artist: track.artist || null,
    album: track.album || null,
    format: track.format || null,
    duration: Number(track.duration) || 0,
    playCount: mergedPlayCount(track),
    playlists: [...(track.playlists || [])],
    favorite: AppState.favorites.has(track.id),
    addedAt: Number(track.addedAt) || null,
    sourceDirectory: track.sourceDirectory || null
  };
}

function extensionPlaybackState() {
  return {
    currentTrack: extensionTrack(AppState.tracks[AppState.currentIndex]),
    playing: Boolean(AppState.audio.src && !AppState.audio.paused && !AppState.playbackPausePending),
    currentTime: Number(AppState.audio.currentTime) || 0,
    duration: Number(AppState.audio.duration) || 0,
    volume: AppState.desiredVolume,
    muted: AppState.playbackMuted,
    playMode: AppState.playMode,
    queue: [...AppState.playbackQueueIds],
    libraryCount: AppState.tracks.filter((track) => !track.transient).length,
    playlistCount: AppState.playlists.length
  };
}

function setFavoriteFromExtension(trackId, favorite) {
  const track = AppState.tracks.find((item) => item.id === trackId);
  if (!track) throw new Error("track-not-found");
  const shouldFavorite = favorite !== false;
  if (shouldFavorite && track.transient) throw new Error("track-not-persistent");
  setTrackFavorite(track, shouldFavorite);
  persist("favorites");
  return extensionTrack(track);
}

async function handleMyFireflyCommand(payload = {}) {
  switch (payload.command) {
    case "get-state":
      return extensionPlaybackState();
    case "get-library":
      return {
        tracks: AppState.tracks.filter((track) => !track.transient).map(extensionTrack),
        playlists: AppState.playlists.map((playlist) => ({ ...playlist, trackIds: [...playlistMemberIds(playlist)] })),
        favorites: [...AppState.favorites],
        musicFolders: [...AppState.musicFolders]
      };
    case "add-tracks": {
      const paths = [...new Set((Array.isArray(payload.paths) ? payload.paths : [])
        .filter((value) => typeof value === "string" && value.trim()).slice(0, 200))];
      if (!paths.length) throw new Error("no-track-paths");
      const incoming = await window.medo.getExternalTracks(paths);
      return { added: mergeTracks(incoming).map(extensionTrack) };
    }
    case "create-playlist":
      return createPlaylistFromExtension(payload.name, payload.trackIds);
    case "update-playlist":
      return updatePlaylistFromExtension(payload.name, payload);
    case "delete-playlist":
      return deletePlaylistFromExtension(payload.name);
    case "set-favorite":
      return setFavoriteFromExtension(payload.trackId, payload.favorite);
    case "control": {
      const action = String(payload.action || "");
      if (action === "play") {
        requestPlayback();
      } else if (action === "pause") {
        pausePlayback();
      } else if (action === "toggle") {
        togglePlayback();
      } else if (action === "next") {
        nextTrack(1);
      } else if (action === "previous") {
        nextTrack(-1);
      } else if (action === "set-volume") {
        const nextVolume = Number(payload.value);
        if (!Number.isFinite(nextVolume)) throw new Error("invalid-volume");
        AppState.desiredVolume = Math.min(1, Math.max(0, nextVolume));
        AppState.volume.value = String(AppState.desiredVolume);
        ensureAudioProcessing();
        applyOutputVolume();
        updateVolumeDisplay();
      } else if (action === "set-muted") {
        setOutputMuted(payload.value);
      } else if (action === "seek") {
        const seconds = Number(payload.value);
        if (!Number.isFinite(seconds) || !AppState.audio.src) throw new Error("invalid-seek");
        seekPlaybackTo(Math.min(Math.max(0, seconds), Number(AppState.audio.duration) || seconds));
      } else if (action === "play-track") {
        const index = AppState.tracks.findIndex((track) => track.id === payload.trackId && !track.transient);
        if (index < 0) throw new Error("track-not-found");
        await playTrack(index, false);
      } else if (action === "set-mode") {
        if (!["list-once", "sequence", "shuffle", "repeat-one"].includes(payload.value)) throw new Error("invalid-play-mode");
        AppState.playMode = payload.value;
        updatePlayModeButton();
      } else {
        throw new Error("unsupported-control-action");
      }
      persist(["playback", "settings"]);
      return extensionPlaybackState();
    }
    default:
      throw new Error("unsupported-extension-command");
  }
}

window.medo.onMyFireflyCommand(async (payload) => {
  try {
    const result = await handleMyFireflyCommand(payload);
    window.medo.respondToMyFirefly({ id: payload.id, ok: true, result });
  } catch (error) {
    window.medo.respondToMyFirefly({
      id: payload.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    });
  }
});
