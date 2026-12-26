// Centralized shared renderer state. Loaded after renderer-storage.js and
// renderer-transfer.js (so pending backups have already been applied) and before
// all renderer feature scripts.

function normalizedWindowsPath(value) {
  return String(value || "").replaceAll("/", "\\").replace(/[\\]+$/, "").toLowerCase();
}

function listeningDateKey(date) {
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function normalizeListeningDays(value) {
  const days = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return days;
  for (const [key, milliseconds] of Object.entries(value)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !Number.isFinite(milliseconds) || milliseconds <= 0) continue;
    const date = new Date(`${key}T00:00:00`);
    if (!Number.isFinite(date.getTime()) || date.getFullYear() < 1 || listeningDateKey(date) !== key) continue;
    const rounded = Math.round(milliseconds);
    if (Number.isSafeInteger(rounded) && rounded > 0) days[key] = rounded;
  }
  return days;
}

const AppState = (() => {
  const audio = /** @type {HTMLAudioElement} */ (document.querySelector("#audio"));
  audio.crossOrigin = "anonymous";
  const volume = /** @type {HTMLInputElement} */ (document.querySelector("#volume"));

  const tracks = SettingsStore.getJson("medo.tracks", /** @type {Track[]} */ ([]));
  for (const track of tracks) {
    if (track.metadataLoaded && !Object.hasOwn(track, "albumArtist")) track.metadataLoaded = false;
  }
  if (SettingsStore.get("medo.coverSizing") !== "proportional") {
    let refreshed = false;
    for (const track of tracks) {
      if (!track.cover?.startsWith("medo-media://local/cover?")) continue;
      track.cover = null;
      track.metadataLoaded = false;
      refreshed = true;
    }
    if (refreshed) SettingsStore.setJson("medo.tracks", tracks);
    SettingsStore.set("medo.coverSizing", "proportional");
  }

  const storedExcludedPaths = SettingsStore.getJson("medo.excludedLibraryPaths", /** @type {string[]} */ ([]));
  const excludedLibraryPaths = new Set(Array.isArray(storedExcludedPaths)
    ? storedExcludedPaths.filter(file => typeof file === "string" && file).map(normalizedWindowsPath)
    : []);

  let favorites = new Set(SettingsStore.getJson("medo.favorites", /** @type {string[]} */ ([])));
  if (favorites.size) {
    const validIds = new Set(tracks.filter(track => !track.transient).map(track => track.id));
    favorites = new Set([...favorites].filter(id => validIds.has(id)));
  }

  const storedListeningStats = SettingsStore.getJson("medo.listeningStats", /** @type {{ dailyMs?: Record<string, number> }} */ ({}));
  const listeningDailyMs = normalizeListeningDays(storedListeningStats.dailyMs);
  const listeningTimeMs = Object.values(listeningDailyMs).reduce((sum, milliseconds) => sum + milliseconds, 0);
  const todayKey = listeningDateKey(new Date());
  const calendarMonth = todayKey.slice(0, 7);
  const hasWordLyricsPreference = SettingsStore.getBool("medo.wordLyricsPreferenceSet", false);

  /** @type {AppStateShape} */
  const state = {
    // Shared DOM handles & media constants
    audio,
    trackList: /** @type {HTMLElement} */ (document.querySelector("#track-list")),
    emptyState: /** @type {HTMLElement} */ (document.querySelector("#empty-state")),
    volume,
    detailQueueToggle: /** @type {HTMLElement} */ (document.querySelector("#toggle-detail-queue")),
    lyricsStage: /** @type {HTMLElement} */ (document.querySelector(".lyrics-stage")),
    manualLyricDialog: /** @type {HTMLDialogElement} */ (document.querySelector("#lyric-search-dialog")),
    missingArt: "../Groove/Assets/MissingAlbumArt.jpg",
    reduceMotion: window.matchMedia("(prefers-reduced-motion: reduce)"),

    // Library, playlists, selection & folder scanning
    tracks,
    playlists: SettingsStore.getJson("medo.playlists", /** @type {Playlist[]} */ ([])),
    musicFolders: SettingsStore.getJson("medo.musicFolders", /** @type {string[]} */ ([])),
    excludedLibraryPaths,
    favorites,
    manualFavoriteOrder: SettingsStore.getBool("medo.manualFavoriteOrder", false),
    recent: SettingsStore.getJson("medo.recent", /** @type {string[]} */ ([])),
    playStats: SettingsStore.getJson("medo.playStats", /** @type {Record<string, number>} */ ({})),
    metadataRequests: new Map(),
    automaticFolderScans: new Map(),
    folderScanTickets: new Map(),
    nextFolderScanTicket: 0,
    libraryFolderRevision: 0,
    selectedTrackIds: new Set(),
    multiSelectionMode: false,
    persistTimer: null,

    // Navigation, view & appearance
    currentView: "library",
    viewBeforePlayer: "library",
    currentPlaylist: null,
    playlistOverviewReturn: null,
    currentSort: "songs",
    librarySort: SettingsStore.get("medo.librarySort", "added") || "added",
    recentSortByPlays: SettingsStore.getBool("medo.recentSortByPlays", false),
    currentCollection: null,
    query: "",
    searchTimer: null,
    underlayDirty: false,
    theme: SettingsStore.get("medo.theme", "system") || "system",
    displayMode: SettingsStore.get("medo.displayMode", "thumbnail") || "thumbnail",
    sidebarCollapsed: SettingsStore.getBool("medo.sidebarCollapsed", false),
    sidebarWidth: SettingsStore.getNumber("medo.sidebarWidth", 220, { min: 190, max: 360 }),
    desktopLyricPrimaryColor: SettingsStore.get("medo.desktopLyricPrimaryColor", "#2864ff") || "#2864ff",
    desktopLyricSecondaryColor: SettingsStore.get("medo.desktopLyricSecondaryColor", "#d934ff") || "#d934ff",
    // Older builds also wrote the default on startup. Only a user choice overrides the new default.
    wordLyricsEnabled: !hasWordLyricsPreference || SettingsStore.getBool("medo.wordLyricsEnabled", true),
    backgroundMode: document.hidden,

    // Playback, queue, shuffle & audio output
    currentIndex: -1,
    playMode: SettingsStore.get("medo.playMode", "sequence") || "sequence",
    playbackQueueIds: SettingsStore.getJson("medo.playbackQueue", /** @type {string[]} */ ([])),
    playNextIds: SettingsStore.getJson("medo.playNextIds", /** @type {string[]} */ ([])),
    shuffleRemainingIds: [],
    shuffleHistoryIds: [],
    shuffleHistoryIndex: -1,
    shuffleQueueSignature: "",
    desiredVolume: Number(volume.value),
    playbackMuted: false,
    playbackFadeEnabled: SettingsStore.getBool("medo.playbackFadeEnabled", true),
    playbackFadeEnvelope: null,
    playbackPausePending: false,
    playbackFadePauseTimer: null,
    playbackGeneration: 0,
    pendingTrackPlayback: null,
    pendingTrackHistoryId: null,
    playbackFailedIds: new Set(),
    lastPreviousRestartAt: 0,
    lastPreviousRestartTrackId: null,
    restoredPlaybackState: SettingsStore.getJson("medo.playbackState", {}),
    outputAudioContext: null,
    outputFadeGain: null,

    // Listening time & calendar
    listeningDailyMs,
    listeningTimeMs,
    listeningFractionalMs: 0,
    listeningStatsSaveFailed: false,
    listeningPosition: null,
    listeningPlaybackRate: 1,
    listeningCalendarMonth: calendarMonth,
    listeningSelectedDate: todayKey,
    listeningCalendarToday: todayKey,
    listeningCalendarSignature: "",
    listeningCalendarRolloverTimer: null,
    listeningPickerYear: Number(calendarMonth.slice(0, 4)),

    // Lyrics & manual search timeline
    lyricsCache: new Map(),
    activeLyricIndex: null,
    lyricInspectionActive: false,
    lyricInspectionRestoreTimer: null,
    lyricFollowAnimation: null,
    renderedLyricsState: null,
    renderedLyricElements: [],
    lastDesktopLyricsState: null,
    manualLyricsTrackId: null,
    manualLyricsTimeline: null
  };

  // Only automation needs the historic bare-name probes. Production scripts
  // use the explicit state object and must never shadow browser globals.
  if (navigator.webdriver || window.medo?.automation) for (const key of Object.keys(state)) {
    if (Object.hasOwn(globalThis, key)) continue;
    Object.defineProperty(globalThis, key, {
      configurable: true,
      enumerable: true,
      get() { return state[key]; },
      set(value) { state[key] = value; }
    });
  }

  return state;
})();

window.AppState = AppState;
