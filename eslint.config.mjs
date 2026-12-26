import globals from "globals";

// Explicit cross-file API contract for classic <script> modules loaded by src/index.html.
// Shared mutable state belongs on AppState (src/renderer-state.js), never as bare globals.
// scripts/check-source.js verifies that every symbol listed below is declared at top level
// in its owning file so renames or removals fail static validation immediately.
export const RENDERER_SCRIPT_EXPORTS = {
  "src/renderer-events.js": [
    "AppEvents"
  ],
  "src/renderer-storage.js": [
    "SettingsStore",
    "profileReadOnly",
    "loadJson",
    "readStoredValue",
    "writeStoredValue",
    "removeStoredValue",
    "exportFileBackedStorage",
    "flushFileBackedStorage",
    "persist",
    "persistPlaybackState",
    "persistListeningTime",
    "storeListeningDays",
    "schedulePersist",
    "persistNavigation",
    "restoreNavigation"
  ],
  "src/renderer-state.js": [
    "AppState",
    "normalizedWindowsPath",
    "listeningDateKey",
    "normalizeListeningDays"
  ],
  "src/renderer-library.js": [
    "removeRedundantMusicFolders",
    "syncMusicFolderWatchers",
    "scanManagedFoldersIncrementally",
    "scheduleAutomaticFolderScan",
    "managedFolderForFile",
    "includedLibraryTracks",
    "reconcileCurrentTrack",
    "mergeTrackBatch",
    "mergeTracks",
    "chooseFiles",
    "chooseFolder",
    "rescanFolder",
    "rebuildMusicLibraryIndex",
    "removeFolder",
    "openExternalFiles",
    "initializeDefaultLibrary"
  ],
  "src/renderer-playlists.js": [
    "uniquePlaylistName",
    "repairPlaylistMemberships",
    "playlistTrackIds",
    "playlistMemberIds",
    "choosePlaylist",
    "showPlaylistContextMenu",
    "addTracksToPlaylist",
    "canSavePlaylistTracks",
    "savePlaybackQueueAsPlaylist",
    "updatePlaylistSaveControls",
    "createPlaylistWithTracks",
    "createPlaylistFromExtension",
    "updatePlaylistFromExtension",
    "deletePlaylistFromExtension",
    "openPlaylistView",
    "addSongsToCurrentPlaylist",
    "renameCurrentPlaylist",
    "deleteCurrentPlaylist",
    "exportPlaylistFile",
    "migratePlaylistOrder",
    "importPlaylist",
    "importedPlaylistAt",
    "confirmPlaylistAction"
  ],
  "src/renderer-playback.js": [
    "updateListeningTimeDisplay",
    "showListeningMonth",
    "positionListeningMonthPicker",
    "renderListeningMonthPicker",
    "moveListeningMonth",
    "scheduleListeningCalendarRollover",
    "startListeningTime",
    "accumulateListeningTime",
    "stopListeningTime",
    "resetListeningTime",
    "setPlaybackFadeTarget",
    "resetPlaybackFade",
    "updateMediaSession",
    "clearCurrentPlayback",
    "showPlaybackError",
    "playTrack",
    "recoverPlaybackFailure",
    "requestPlayback",
    "pausePlayback",
    "togglePlayback",
    "seekPlaybackTo",
    "playbackTargetId",
    "nextTrack",
    "startShuffledPlayback",
    "replacePlaybackQueue",
    "enqueueTracks",
    "removeTrackFromPlaybackQueue",
    "recordTrackPlayback",
    "restorePlaybackState"
  ],
  "src/renderer-lyrics-search.js": [
    "lyricOffsetMs",
    "renderLyricCalibration",
    "renderLyricCalibrationLine",
    "syncManualLyricPreview",
    "updateLyricAudioToggle",
    "updateLyricAudioProgress",
    "closeManualLyricSearch"
  ],
  "src/renderer-page-motion.js": [
    "pageMotion"
  ],
  "src/renderer-settings-index.js": [
    "createSettingsIndex"
  ],
  "src/renderer-sound.js": [
    "ensureAudioProcessing",
    "applyOutputVolume",
    "setOutputMuted",
    "applyPlaybackFadeSetting",
    "ensureSoundPanelReady",
    "updateSoundSettings"
  ],
  "src/renderer-settings.js": [
    "coverFit",
    "lyricTranslationEnabled",
    "googleLyricTranslationEnabled",
    "themeInkPalette",
    "applyDesktopLyricSize",
    "refreshCurrentLyricsFromNetwork",
    "syncDesktopLyricLockSetting",
    "scheduleSettingsIndex",
    "scheduleStartupMaintenance",
    "ensureSettingsPanelReady",
    "initSettingsStartup"
  ],
  "src/renderer-lyrics.js": [
    "lyricsLines",
    "lyricRefreshProviders",
    "hiddenLyricTranslations",
    "suspendLyricPresentation",
    "markDetailPrepared",
    "cancelDetailPreparation",
    "preserveLyricAnchorDuringReflow",
    "parseLyrics",
    "clearLyricRetry",
    "cancelPendingLyrics",
    "storeTrackLyrics",
    "ensureLyrics",
    "cancelLyricTranslation",
    "ensureLyricTranslation",
    "renderLyricStatus",
    "prepareLyricLayout",
    "renderLyrics",
    "sendLyricsWindowState",
    "clearLyricTrails",
    "syncPlaybackVisuals",
    "lyricIndexAtTime",
    "updateLyricsAtTime",
    "restoreLyricFollow"
  ],
  "src/glass-menus.js": [
    "showTransientDialog",
    "removeAfterFade"
  ],
  "src/renderer-views.js": [
    "collectionMetadata",
    "draggedPlaylistName",
    "draggedTrackId",
    "favoriteMetadataPrimed",
    "favoriteTrackIds",
    "followListDrag",
    "loadMetadata",
    "mergedPlayCount",
    "normalizeRecentVersions",
    "normalizedSongIdentity",
    "showingPlayRanking",
    "render",
    "renderFolders",
    "renderPlaylists",
    "setBoundedCache",
    "setSelectionActionsVisible",
    "showActionFeedback",
    "showTrackContextMenu",
    "syncSelectionState",
    "tracksWithSameSongIdentity",
    "updateTrackPresentation",
    "visibleTracks",
    "collectionCardKey",
    "applyViewShellState",
    "closePageMenus"
  ],
  "src/renderer-detail.js": [
    "detailTrackVisible",
    "detailTransition",
    "rhythm",
    "animateContentChange",
    "animateDetailCover",
    "animatePlaybackDetail",
    "animatePlayerToolButton",
    "applyCoverTheme",
    "cancelDetailVisuals",
    "closeDetailQueueDrawer",
    "closePlaybackDetail",
    "coverTravelFrames",
    "finishDetailAtmosphere",
    "getDraggedQueueTrackId",
    "getPendingDetailClose",
    "handleDetailResize",
    "isCompactPlaybackDetail",
    "isDetailQueueDrawerOpen",
    "openPlaybackDetail",
    "pauseDetailMotionForBackground",
    "renderDetailLabels",
    "renderDetailQueue",
    "renderPlaybackDetail",
    "revealSurface",
    "setHeroAtmosphere",
    "stopCoverFlight",
    "syncDetailQueue",
    "updateMiniCoverState",
    "updateNowPlaying"
  ],
  "src/renderer-extension.js": [
    "extensionTrack",
    "extensionPlaybackState",
    "setFavoriteFromExtension",
    "handleMyFireflyCommand"
  ],
  "src/renderer.js": [
    "clearSearch",
    "focusSearch",
    "formatTime",
    "playbackTransitionId",
    "lastMediaSessionUpdate",
    "lastPlaybackStateSave",
    "lastBackgroundUiUpdate",
    "setActiveNav",
    "setTrackFavorite",
    "syncFavoriteControl",
    "syncSearchControl",
    "toggleFavorite",
    "updateFavoriteButton",
    "updateMuteButton",
    "updatePlayButtonState",
    "updatePlayModeButton",
    "updateProgressDisplay",
    "updateRangeGradient",
    "updateVolumeDisplay"
  ]
};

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
  "src/glass-menus.js",
  "src/renderer-settings-index.js",
  "src/shortcut-settings.js",
  "src/theme-init.js"
];

const sharedRendererFiles = [
  "src/renderer-events.js",
  "src/renderer-storage.js",
  "src/renderer-transfer.js",
  "src/renderer-state.js",
  "src/renderer-library.js",
  "src/renderer-playlists.js",
  "src/renderer-playback.js",
  "src/renderer-lyrics-search.js",
  "src/renderer-page-motion.js",
  "src/renderer-sound.js",
  "src/renderer-settings.js",
  "src/renderer-lyrics.js",
  "src/renderer-sleep-timer.js",
  "src/renderer-views.js",
  "src/renderer-detail.js",
  "src/renderer-extension.js",
  "src/renderer.js",
  "src/liquid-glass.js",
  "src/text-enhancement.js"
];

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
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: { ...globals.browser, ...rendererSharedGlobals }
    },
    rules: {
      "no-undef": "error"
    }
  }
];
