// The main process and the first-run migration must accept the same records.
// Leave optional fields absent in older libraries, but never pass a malformed
// collection to the player as a successful read.
(function (root) {
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const strings = value => Array.isArray(value) && value.every(item => typeof item === "string");
  const counts = value => record(value) && Object.values(value).every(n => Number.isFinite(n) && n >= 0);
  const textFields = ["title", "path", "cover", "artist", "albumArtist", "album", "format"];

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
      case "medo.playStats": return counts(value);
      case "medo.listeningStats": return record(value) && counts(value.dailyMs);
      default: return true;
    }
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { valid };
  else root.MedoProfileRecords = { valid };
})(globalThis);
