// The main process and the first-run migration must accept the same records.
// Leave optional fields absent in older libraries, but never pass a malformed
// collection to the player as a successful read.
(function (root) {
  // A single inventory keeps renderer migration and main-process storage in sync.
  const files = Object.freeze({
    "medo.tracks": "tracks.json",
    "medo.listeningStats": "listening-stats.json",
    "medo.recent": "recent.json",
    "medo.playStats": "play-stats.json"
  });
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const strings = value => Array.isArray(value) && value.every(item => typeof item === "string");
  const counts = value => record(value) && Object.values(value).every(n => Number.isFinite(n) && n >= 0);
  const textFields = ["title", "path", "cover", "artist", "albumArtist", "album", "format"];

  // Legacy profiles stored volume and mute as strings. Use the same values for
  // local resume and backup restore, including zero volume and explicit mute.
  /** @param {PlaybackSnapshot} value */
  function playback(value) {
    const number = v => typeof v === "string" && v.trim() ? Number(v) : v;
    const volume = number(value.volume);
    const time = number(value.currentTime);
    return {
      trackId: typeof value.trackId === "string" ? value.trackId : null,
      currentTime: Number.isFinite(time) ? Math.max(0, time) : 0,
      volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : undefined,
      muted: value.muted === true || value.muted === "true"
    };
  }

  function valid(key, value) {
    switch (key) {
      case "medo.tracks": return Array.isArray(value) && value.every(t =>
        record(t) && typeof t.id === "string" && t.id.length > 0 &&
        (t.playlists == null || strings(t.playlists)) &&
        textFields.every(field => t[field] == null || typeof t[field] === "string"));
      case "medo.playlists": return Array.isArray(value) && value.every(list =>
        record(list) && typeof list.name === "string" &&
        (list.trackIds == null || strings(list.trackIds)) &&
        (list.cover == null || typeof list.cover === "string"));
      case "medo.favorites":
      case "medo.musicFolders":
      case "medo.excludedLibraryPaths":
      case "medo.playbackQueue":
      case "medo.playNextIds":
      case "medo.recent": return strings(value);
      case "medo.playbackState":
      case "medo.sound":
      case "medo.soundCustom":
      case "medo.liquidGlass": return record(value);
      case "medo.globalShortcutBindings": return record(value) && Object.values(value).every(binding => typeof binding === "string");
      case "medo.soundPresets": return record(value) && Object.values(value).every(preset =>
        record(preset) && record(preset.settings) && (preset.name == null || typeof preset.name === "string"));
      case "medo.deletedSoundPresets": return strings(value);
      case "medo.playStats": return counts(value);
      case "medo.listeningStats": return record(value) && counts(value.dailyMs);
      default: return true;
    }
  }
  const api = { files, valid, playback };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MedoProfileRecords = api;
})(globalThis);
