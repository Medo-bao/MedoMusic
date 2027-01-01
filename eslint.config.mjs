import { readdirSync } from "node:fs";
import globals from "globals";
import createStateOwnerRule from "./scripts/renderer-state-owner.mjs";

// HTML determines runtime order. A renderer script needs an entry here only
// when it shares symbols, owns writes or has a restricted global environment.
const rendererModules = {
  "src/glass-menus.js": { exports: ["removeAfterFade", "showTransientDialog"], standalone: true },
  "src/renderer-events.js": { exports: ["AppEvents", "watchPointerEnd"] },
  "src/renderer-storage.js": {
    exports: [
      "SettingsStore", "backupApplied", "flushFileBackedStorage", "hasProfileStore", "loadJson",
      "profileIssues", "profileNames", "profileReadOnly", "retryProfileWrite", "snapshotStoredValues",
      "writeStoredValue"
    ]
  },
  "src/renderer-tracks.js": { exports: ["TrackChanges"] },
  "src/renderer-state.js": {
    exports: [
      "AppState", "isLibraryTrackId", "listeningDateKey", "normalizedWindowsPath", "pageRoute", "playbackModes",
      "trackById", "trackIndexById", "trackPositions"
    ]
  },
  "src/renderer-feedback.js": { exports: ["confirmAction", "showActionFeedback", "showPlaybackError"] },
  "src/renderer-listening.js": {
    exports: [
      "accumulateListeningTime", "persistListeningTime", "scheduleListeningCalendarRollover",
      "startListeningTime", "stopListeningTime", "updateListeningTimeDisplay"
    ],
    writes: [
      "listeningDailyMs", "listeningTimeMs", "listeningFractionalMs", "listeningPosition",
      "listeningPlaybackRate", "listeningCalendarMonth", "listeningSelectedDate", "listeningCalendarToday",
      "listeningStatsSaveFailed"
    ]
  },
  "src/renderer-persistence.js": {
    exports: [
      "capturePlaybackPosition", "persist", "persistNavigation", "persistPlaybackState", "schedulePersist"
    ]
  },
  "src/renderer-catalog.js": {
    exports: [
      "albumArtistName", "albumCollectionFormat", "albumHasFormatEditions", "favoriteTrackIds",
      "legacyPlayCounts", "mergedPlayCount", "normalizedSongIdentity", "playlistMemberIds", "playlistTrackIds",
      "recentPlayCount", "recordTrackPlayback", "reorderFavorites", "reorderRecent", "retainCatalogReferences",
      "setTrackFavorite", "showingPlayRanking", "sortLibraryTracks", "toggleFavorite", "visibleTracks"
    ],
    writes: ["favorites", "manualFavoriteOrder", "recent", "playStats"]
  },
  "src/renderer-queue.js": {
    exports: [
      "dropQueueTrack", "enqueueTracks", "moveQueueTrack", "nextShuffledId", "playbackTargetId",
      "prepareShuffledQueue", "prepareTrackQueue", "replacePlaybackQueue", "resetShuffle", "retainQueueMembers",
      "selectPlaybackMode"
    ],
    writes: ["playbackQueueIds", "playNextIds", "playMode"]
  },
  "src/renderer-navigation.js": {
    exports: [
      "clearSearch", "closePageMenus", "enterSettings", "focusSearch", "leavePlaylist", "leaveSettings",
      "restoreNavigation", "setPage", "setPlayerView", "setPlaylistPage", "syncSearchControl",
      "updateAlbumRoute", "updatePlaylistRoute"
    ],
    writes: [
      "currentView", "viewBeforePlayer", "currentPlaylist", "currentCollection", "currentSort", "query"
    ]
  },
  "src/renderer-metadata.js": {
    exports: ["applyTrackInfoEdit", "clearMetadataRequests", "cancelMetadataRead", "loadMetadata"]
  },
  "src/renderer-sound.js": {
    exports: ["applyOutputVolume", "ensureAudioProcessing", "setOutputMuted"],
    writes: ["outputAudioContext", "outputFadeGain", "playbackMuted", "audio.volume", "audio.muted"]
  },
  "src/renderer-playback.js": {
    exports: [
      "bindPlaybackEvents", "clearPlaybackQueue", "nextTrack", "pausePlayback", "playTrack", "playbackAdvancing",
      "reconcilePlayback", "removeTrackFromPlaybackQueue", "requestPlayback", "restorePlaybackState",
      "seekPlaybackTo", "setPlaybackFadeEnabled", "setPlaybackVolume", "startShuffledPlayback", "togglePlayback",
      "updateMediaSession"
    ],
    writes: [
      "audio.currentTime", "audio.src", "audio.play", "audio.pause", "audio.load", "currentIndex",
      "playbackGeneration", "pendingTrackPlayback", "playbackPausePending", "playbackFadeEnabled",
      "desiredVolume"
    ]
  },
  "src/renderer-playlists.js": {
    exports: [
      "addTracksToPlaylist", "canSavePlaylistTracks", "createPlaylistFromExtension", "createPlaylistWithTracks",
      "deleteCurrentPlaylist", "deletePlaylistFromExtension", "exportPlaylistFile", "importedPlaylistAt",
      "movePlaylistBefore", "openPlaylistView", "removePlaylistMembers", "removeTrackFromPlaylists",
      "renameCurrentPlaylist", "reorderPlaylistTracks", "repairPlaylistMemberships", "saveImportedPlaylist",
      "savePlaybackQueueAsPlaylist", "showPlaylistContextMenu", "updatePlaylistFromExtension",
      "updatePlaylistSaveControls"
    ],
    writes: ["playlists"]
  },
  "src/renderer-controls.js": {
    exports: [
      "applyPlaybackFadeSetting", "formatTime", "playButton", "setPlayerVolume", "setSettingChoice",
      "showVolumeBubble", "syncFavoriteControl", "updateFavoriteButton", "updateLyricAudioToggle",
      "updatePlayModeButton", "updateProgressDisplay", "updateRangeGradient"
    ],
    writes: ["volume"]
  },
  "src/renderer-lyric-timing.js": {
    exports: [
      "lyricIndexAtTime", "lyricOffsetMs", "maximumLyricOffsetMs", "parseLyrics", "saveLyricOffset"
    ]
  },
  "src/renderer-lyrics-search.js": {
    exports: [
      "closeManualLyricSearch", "followManualLyricPlayback", "renderLyricCalibration",
      "renderLyricCalibrationLine", "syncManualLyricPreview"
    ]
  },
  "src/renderer-page-motion.js": {
    exports: [
      "animateContentChange", "animatePlayerToolButton", "collectionCardKey", "coverTravelFrames", "pageMotion",
      "revealSurface"
    ]
  },
  "src/renderer-settings-index.js": { exports: ["createSettingsIndex"], standalone: true },
  "src/renderer-lyrics.js": {
    exports: [
      "cancelLyricTranslation", "cancelPendingLyrics", "clearLyricRetry", "clearLyricTrails",
      "ensureLyricTranslation", "ensureLyrics", "hiddenLyricTranslations", "lyricRefreshProviders",
      "lyricsLines", "measureLyricLayout", "preserveLyricAnchorDuringReflow", "refreshLyricPosition",
      "renderLyrics", "resetLibraryLyrics", "sendLyricsWindowState", "suspendLyricPresentation",
      "syncDesktopLyricsVisibility", "updateLyricsAtTime"
    ],
    writes: [
      "lyricsCache", "activeLyricIndex", "renderedLyricsState", "renderedLyricElements",
      "lastDesktopLyricsState", "lyricInspectionActive", "lyricInspectionRestoreTimer", "lyricFollowAnimation"
    ]
  },
  "src/renderer-library.js": {
    exports: [
      "discoverDefaultTracks", "includedLibraryTracks", "mergeTrackBatch", "mergeTracks",
      "openExternalAudioFiles", "rebuildMusicLibraryIndex", "removeFolder", "removeLibraryTrack",
      "removeRedundantMusicFolders", "reorderLibraryTracks", "reportFolderScan", "rescanFolder",
      "scanManagedFoldersIncrementally", "scheduleAutomaticFolderScan", "setLibrarySort", "showScanWarnings",
      "syncMusicFolderWatchers"
    ],
    writes: ["tracks", "musicFolders", "excludedLibraryPaths", "librarySort"]
  },
  "src/renderer-imports.js": {
    exports: [
      "addSongsToCurrentPlaylist", "chooseFiles", "chooseFolder", "choosePlaylist", "initializeDefaultLibrary",
      "migratePlaylistOrder", "openExternalFiles"
    ]
  },
  "src/renderer-settings.js": {
    exports: [
      "applyDesktopLyricSize", "initSettingsStartup", "refreshCurrentLyricsFromNetwork", "scheduleSettingsIndex",
      "scheduleStartupMaintenance", "themeInkPalette"
    ],
    writes: [
      "theme", "displayMode", "coverFit", "wordLyricsEnabled", "lyricTranslationEnabled",
      "googleLyricTranslationEnabled", "desktopLyricPrimaryColor", "desktopLyricSecondaryColor"
    ]
  },
  "src/renderer-track-actions.js": {
    exports: [
      "bindListDrag", "canReorderTracks", "clearTrackSelection", "deselectPlayedTrack", "reorderTrack",
      "retainVisibleSelection", "selectSong", "showTrackContextMenu", "syncSelectionToolbar"
    ],
    writes: ["selectedTrackIds", "multiSelectionMode"]
  },
  "src/renderer-detail.js": {
    exports: [
      "applyCoverTheme", "cancelDetailVisuals", "closeDetailQueueDrawer", "closePlaybackDetail",
      "finishDetailAtmosphere", "getPendingDetailClose", "handleDetailResize", "isCompactPlaybackDetail",
      "isDetailQueueDrawerOpen", "openPlaybackDetail", "pauseDetailMotionForBackground", "prepareLyricLayout",
      "renderPlaybackDetail", "setHeroAtmosphere", "stopCoverFlight", "syncDetailQueue", "syncPlaybackVisuals",
      "updateMiniCoverState", "updateNowPlaying"
    ]
  },
  "src/renderer-views.js": { exports: ["render"], writes: ["trackList"] },
  "src/renderer.js": {
    writes: ["recentSortByPlays", "sidebarCollapsed", "sidebarWidth", "backgroundMode"]
  },
  "src/liquid-glass.js": {},
  "src/text-enhancement.js": {}
};

const rendererFiles = readdirSync(new URL("./src/", import.meta.url))
  .filter(file => /^renderer(?:-[\w-]+)?\.js$/.test(file)).map(file => "src/" + file);
const scripts = new Set([...rendererFiles, ...Object.keys(rendererModules)]);
export const RENDERER_SCRIPT_EXPORTS = Object.fromEntries(
  [...scripts].map(file => [file, rendererModules[file]?.exports ?? []])
);
export const RENDERER_STATE_WRITES = Object.fromEntries(
  Object.entries(rendererModules).filter(([, spec]) => spec.writes).map(([file, spec]) => [file, spec.writes])
);
const stateOwner = createStateOwnerRule(RENDERER_STATE_WRITES);

const readonlyMap = (names) => Object.fromEntries(names.map((name) => [name, "readonly"]));

const rendererSharedGlobals = readonlyMap([
  ...Object.values(RENDERER_SCRIPT_EXPORTS).flat(),
  "MedoDSP",
  "MedoLyricSync",
  "MedoSound"
]);

const nodeFiles = [
  "src/atomic-file.js",
  "src/background-image-store.js",
  "src/cover-cache.js",
  "src/global-shortcuts.js",
  "src/library-ipc.js",
  "src/library-transfer.js",
  "src/lyric-alignment.js",
  "src/lyric-translation.js",
  "src/lyrics-candidates.js",
  "src/lyrics-ipc.js",
  "src/lyrics-matching.js",
  "src/lyrics-search.js",
  "src/lyrics-source-priority.js",
  "src/lyrics-window-ipc.js",
  "src/main.js",
  "src/manual-lyrics.js",
  "src/media-file-response.js",
  "src/myfirefly-extension.js",
  "src/netease-eapi.js",
  "src/preload.js",
  "src/profile-store.js",
  "src/qq-music.js",
  "src/sleep-timer.js",
  "src/text-decoder.js",
  "src/transfer-ipc.js",
  "src/window-material.js",
  "src/window-scaling.js",
  "src/zpl.js"
];

const dualEnvFiles = [
  "src/lyric-sync.js",
  "src/lyrics-timing.js",
  "src/profile-records.js",
  "src/shortcut-keys.js",
  "src/sound-enhancement.js",
  "src/ttml.js",
  "src/zh-convert.js"
];

const standaloneBrowserFiles = [
  "src/appearance.js",
  "src/glass-background.js",
  ...Object.keys(rendererModules).filter(file => rendererModules[file].standalone),
  "src/shortcut-settings.js",
  "src/theme-init.js"
];

const sharedRendererFiles = [...scripts].filter(file => !rendererModules[file]?.standalone);

export default [
  {
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest"
    },
    rules: {
      "no-undef": "error"
    }
  },
  {
    files: nodeFiles,
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "commonjs",
      globals: { ...globals.node }
    },
    rules: {
      "no-undef": "error"
    }
  },
  {
    files: dualEnvFiles,
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: { ...globals.node, ...globals.browser }
    },
    rules: {
      "no-undef": "error"
    }
  },
  {
    files: [
      "src/sound-core.js",
      "src/sound-effects.js",
      "src/sound-worklet.js"
    ],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: {
        ...globals.node,
        ...globals.browser,
        AudioWorkletProcessor: "readonly",
        registerProcessor: "readonly",
        sampleRate: "readonly",
        MedoDSP: "readonly"
      }
    },
    rules: {
      "no-undef": "error"
    }
  },
  {
    files: ["src/sound-worklet-entry.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module"
    },
    rules: {
      "no-undef": "error"
    }
  },
  {
    files: standaloneBrowserFiles,
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: { ...globals.browser }
    },
    rules: {
      "no-undef": "error"
    }
  },
  {
    files: ["src/lyrics-window.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: { ...globals.browser, MedoLyricSync: "readonly" }
    },
    rules: {
      "no-undef": "error"
    }
  },
  {
    files: sharedRendererFiles,
    plugins: { medo: { rules: { "state-owner": stateOwner } } },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: { ...globals.browser, ...rendererSharedGlobals }
    },
    rules: {
      "no-undef": "error",
      "no-unused-expressions": ["error", { allowShortCircuit: true, allowTernary: true }],
      "medo/state-owner": "error"
    }
  }
];
