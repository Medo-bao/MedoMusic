// Shared domain models, IPC bridge contract, and renderer service interfaces
// checked via `tsc -p tsconfig.json` (allowJs + checkJs + noEmit).

// TrackChanges owns writes. Consumers and IPC share a read-only view.
type Track = Readonly<TrackRecord>;
interface TrackRecord {
  readonly id: string;
  path: string;
  url?: string;
  title: string;
  artist?: string | null;
  album?: string | null;
  albumArtist?: string | null;
  discNumber?: number | null;
  trackNumber?: number | null;
  format?: string;
  playlists?: readonly string[];
  sourceDirectory?: string | null;
  cover?: string | null;
  metadataLoaded?: boolean;
  userEditedMetadata?: boolean;
  transient?: boolean;
  playCount?: number;
  duration?: number | null;
  bitrate?: number | null;
  sampleRate?: number | null;
  bitsPerSample?: number | null;
  addedAt?: number;
  createdAt?: number;
  modifiedAt?: number;
  fileSize?: number;
}

interface Playlist {
  name: string;
  path?: string | null;
  cover?: string | null;
  trackIds?: string[];
}

interface LyricWord {
  start: number;
  end: number;
  text: string;
  estimated?: boolean;
}

interface LyricLine {
  start: number | null;
  end?: number;
  text: string;
  translation?: string;
  words?: LyricWord[];
  information?: boolean;
  estimated?: boolean;
  translations?: Record<string, string>;
  subline?: { text: string; words?: LyricWord[] };
}

interface LyricTimeline {
  synced: boolean;
  lines: LyricLine[];
  source?: string | null;
  manual?: boolean;
  level?: string;
  retryAt?: number;
  translationId?: string | number | null;
  confidence?: number | null;
  match?: { title?: string; artist?: string; album?: string } | null;
  metadataKey?: string;
  wordTimingRequested?: boolean;
  error?: string | null;
  refreshError?: string | null;
}

interface SoundSettings {
  enabled: boolean;
  preset: string;
  formatVersion: number;
  clarity: number;
  ambience: number;
  surround: number;
  dynamics: number;
  bass: number;
  masterGain: number;
  balance: number;
  normalization: number;
  normalizationTarget?: number;
  volumeLeveling: number;
  eq: number[];
  centers: number[];
  q: number[];
}

interface MusicCollection {
  type: string;
  name: string;
  albumArtist?: string;
  anchorId?: string;
  format?: string | null;
}

interface PlaybackRequest {
  trackId: string;
  restorePosition?: number;
  shouldPlay: boolean;
  cancelLoad: (() => void) | null;
}

interface PlaybackSnapshot {
  trackId?: string | null;
  currentTime?: number | string;
  playing?: boolean;
  volume?: number | string;
  muted?: boolean | string;
}

interface RendererEvents {
  "feedback:show": [message: string, undo?: () => void, label?: string];
  "profile:write": [key: string, saved: boolean];
  "catalog:dirty": [];
  "catalog:changed": [navigation?: "navigate" | "back" | "return-from-player", scrollTop?: number];
  "detail:visibility": [open: boolean];
  "catalog:reindexed": [indexes: ReadonlyMap<string, number>];
  "playlists:changed": [];
  "selection:clear": [];
  "lyrics:stored": [track: Track];
  "lyrics:choice": [trackId: string, result?: { text: string; source?: string; manual?: boolean }];
  "lyrics:calibration": [];
  "metadata:changed": [track: Track, changes: { artistChanged: boolean; songChanged: boolean; albumChanged: boolean }];
  "favorite:changed": [track: Track, active: boolean];
  "playback:mode": [announce: boolean];
  "playback:clock": [event: string];
  "playback:state": [playing: boolean];
  "playback:pending": [loading: boolean];
  "playback:muted": [];
  "playback:volume": [];
  "playback:scrubbed": [];
  "playback:selected": [track: Track];
  "playback:cleared": [];
  "playback:empty": [];
  "playback:no-tracks": [];
  "queue:removed": [trackId: string, replacement?: string];
}

interface AppEventsApi {
  on<K extends keyof RendererEvents>(event: K, handler: (...args: RendererEvents[K]) => void): () => void;
  off<K extends keyof RendererEvents>(event: K, handler: (...args: RendererEvents[K]) => void): void;
  once<K extends keyof RendererEvents>(event: K, handler: (...args: RendererEvents[K]) => void): () => void;
  emit<K extends keyof RendererEvents>(event: K, ...args: RendererEvents[K]): void;
}

interface SettingsStoreApi {
  get(key: string, fallback?: string | null): string | null;
  set(key: string, value: unknown, options?: { sync?: boolean }): boolean;
  remove(key: string): boolean;
  getBool(key: string, fallback?: boolean): boolean;
  setBool(key: string, value: boolean): boolean;
  getNumber(key: string, fallback: number, bounds?: { min?: number; max?: number } | null): number;
  getJson<T>(key: string, fallback: T): T;
  setJson(key: string, value: unknown, options?: { sync?: boolean }): boolean;
}

type ShortcutAction = typeof import("./shortcut-keys").definitions[number]["type"];
interface ShortcutState {
  type: ShortcutAction;
  label: string;
  enabled: boolean;
  registered: boolean;
  accelerator: string | null;
  preferredAccelerator: string;
  defaultAccelerator: string;
}
type ShortcutCheck = { ok: boolean; message?: string; warning?: string; accelerator?: string };
interface BackgroundSettings {
  image: string | null;
  name: string;
  imageUrl: string | null;
  clarity: number;
  blur: number;
  opacity: number;
  material: "transparent" | "frosted";
}
type UpdateResult = {
  error?: "timeout" | "unavailable";
  currentVersion?: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  releaseUrl?: string;
};

interface MedoApi {
  soundWorkletUrl?: string;
  chooseFiles(): Promise<Track[]>;
  chooseFolder(): Promise<{ folder: string; tracks: Track[]; playlists: Playlist[]; skippedDirectories?: string[] } | null>;
  scanFolder(folder: string): Promise<{ folder: string; tracks: Track[]; playlists: Playlist[]; skippedDirectories?: string[] } | null>;
  setWatchedMusicFolders(folders: string[]): void;
  onLibraryFolderChanged(callback: (folder: string) => void): () => void;
  discoverDefaultLibrary(): Promise<{ folder: string | null; tracks: Track[]; playlists: {name: string; path: string; tracks: Track[]}[]; skippedDirectories?: string[] } | null>;
  choosePlaylist(): Promise<{ name: string; path: string; tracks: Track[] } | null>;
  exportPlaylist(name: string, tracks: Pick<Track, "path" | "title" | "artist" | "duration">[]): Promise<boolean>;
  exportBackup(values: Record<string, string | null>): Promise<boolean>;
  openBackup(): Promise<{ token: string; roots: string[]; tracks: number; playlists: number; favorites: number } | null>;
  mapBackupFolder(token: string, root: string, options?: { reset?: boolean; preview?: boolean }): Promise<any>;
  restoreBackup(token: string, previous: Record<string, string | null>): Promise<boolean>;
  cancelBackup(token: string): void;
  pendingBackup(): { token: string; storage: Record<string, string | null>; previous: Record<string, string | null> } | null;
  finishBackup(token: string, applied: boolean): boolean;
  automation?: boolean;
  readProfileStore(): Record<string, string | null> | null;
  writeProfileStore(key: string, value: string): Promise<boolean>;
  writeProfileStoreSync(key: string, value: string): boolean;
  removeProfileStoreSync(key: string, restoring?: boolean): boolean;
  openProfileFolder(): void;
  flushProfileStoreSync(): boolean;
  chooseCover(): Promise<string | null>;
  getBackgroundImageSettings(): Promise<BackgroundSettings>;
  chooseBackgroundImage(): Promise<{ token: string; name: string; dataUrl: string } | null>;
  applyBackgroundImage(values: { token: string; png: string }): Promise<BackgroundSettings>;
  setBackgroundImageSettings(values: Pick<BackgroundSettings, "clarity" | "blur" | "opacity" | "material">): Promise<BackgroundSettings>;
  resetBackgroundImage(): Promise<BackgroundSettings>;
  loadPlaylist(playlistPath: string): Promise<{ name: string; path: string; tracks: Track[] } | null>;
  readMetadata(filePath: string): Promise<Partial<Track> | null>;
  clearMetadataCache(): Promise<boolean>;
  resolveMediaSource(filePath: string): Promise<string | null>;
  getExternalTracks(filePaths: string[]): Promise<Track[]>;
  readLyrics(options: any, onLocal?: (lyrics: {text: string, source: string}) => void): Promise<any>;
  cancelLyrics(): void;
  searchLyricsCandidates(options: any): Promise<any>;
  previewLyricsCandidate(key: string): Promise<any>;
  applyLyricsCandidate(options: { filePath: string; key: string }): Promise<any>;
  clearLyricsSelection(filePath: string): Promise<{ ok?: boolean; error?: string }>;
  cancelManualLyrics(): void;
  openGitHub(): Promise<boolean>;
  translateLyrics(options: any, onProgress?: (values: string[]) => void): Promise<any>;
  cancelLyricTranslation(): void;
  showTrackProperties(filePath: string): Promise<any>;
  showTrackInFolder(filePath: string): Promise<boolean>;
  toggleLyricsWindow(): void;
  updateLyricsWindow(payload: any): void;
  lockLyricsWindow(locked?: boolean): void;
  setLyricsWindowCaptureMode(enabled: boolean): Promise<boolean>;
  resetLyricsWindowPosition(): void;
  getLyricsWindowState(): Promise<{ locked: boolean; captureMode: boolean; visible: boolean }>;
  sendLyricsWindowCommand(command: string): void;
  setLyricsWindowSize(size: number): void;
  fitLyricsWindowHeight(height: number): void;
  fitLyricsWindowWidth(width: number): void;
  setTrayMuted(muted: boolean): void;
  moveLyricsWindow(delta: { x: number; y: number }): void;
  onLyricsWindowSaveFailed(callback: () => void): () => void;
  onLyricsWindowLine(callback: (payload: any) => void): () => void;
  onLyricsWindowLockState(callback: (locked: boolean) => void): () => void;
  onLyricsWindowCaptureMode(callback: (enabled: boolean) => void): () => void;
  onLyricsWindowPointerInside(callback: (inside: boolean) => void): () => void;
  onLyricsWindowSize(callback: (size: number) => void): () => void;
  onLyricsWindowVisibility(callback: (visible: boolean) => void): () => void;
  onOpenFiles(callback: (filePaths: string[]) => void): () => void;
  setTitleBarTheme(theme: string): void;
  getWindowMaterial(): Promise<string>;
  onWindowMaterial(callback: (material: string) => void): () => void;
  minimizeWindow(): void;
  setWindowScale(value: number): Promise<{ requested: number; effective: number } | undefined>;
  onWindowScale(callback: (state: { requested: number; effective: number }) => void): () => void;
  onWindowVisibility(callback: (visible: boolean) => void): () => void;
  toggleMaximizeWindow(): void;
  onWindowMaximized(callback: (maximized: boolean) => void): () => void;
  closeWindow(): void;
  getSleepTimer(): Promise<{ deadline: number | null }>;
  startSleepTimer(minutes: number): Promise<{ deadline: number | null }>;
  cancelSleepTimer(): Promise<{ deadline: number | null }>;
  onSleepTimer(callback: (state: { deadline: number | null }) => void): () => void;
  setCloseBehavior(value: string): void;
  setTrayEnabled(enabled: boolean): void;
  setGlobalShortcuts(settings: Partial<Record<ShortcutAction, boolean>> & { bindings?: Partial<Record<ShortcutAction, string>> }): void;
  checkGlobalShortcut(type: ShortcutAction, accelerator: string): Promise<ShortcutCheck>;
  setGlobalShortcut(type: ShortcutAction, accelerator: string): Promise<ShortcutCheck & { states?: ShortcutState[] }>;
  onGlobalShortcutStatus(callback: (states: ShortcutState[]) => void): () => void;
  onTrayCommand(callback: (payload: { command: string; value?: any }) => void): () => void;
  getAppInfo(): Promise<Record<string, string>>;
  checkForUpdates(options?: { automatic?: boolean }): Promise<UpdateResult>;
  openUpdateRelease(url: string): Promise<boolean>;
  onMyFireflyCommand(callback: (payload: any) => void): () => void;
  respondToMyFirefly(payload: { id: string; ok: boolean; result?: any; error?: string }): void;
}

interface AppStateShape {
  readonly audio: HTMLAudioElement;
  readonly trackList: HTMLElement;
  readonly emptyState: HTMLElement;
  readonly volume: HTMLInputElement;
  readonly detailQueueToggle: HTMLElement;
  readonly lyricsStage: HTMLElement;
  readonly manualLyricDialog: HTMLDialogElement;
  readonly missingArt: string;
  tracks: readonly Track[];
  playlists: Playlist[];
  musicFolders: string[];
  excludedLibraryPaths: Set<string>;
  favorites: Set<string>;
  manualFavoriteOrder: boolean;
  recent: string[];
  playStats: Record<string, number>;
  selectedTrackIds: Set<string>;
  multiSelectionMode: boolean;
  currentView: string;
  viewBeforePlayer: string;
  currentPlaylist: string | null;
  currentSort: string;
  librarySort: string;
  recentSortByPlays: boolean;
  currentCollection: MusicCollection | null;
  query: string;
  theme: string;
  displayMode: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  desktopLyricPrimaryColor: string;
  desktopLyricSecondaryColor: string;
  lyricTranslationEnabled: boolean;
  googleLyricTranslationEnabled: boolean;
  coverFit: string;
  wordLyricsEnabled: boolean;
  backgroundMode: boolean;
  currentIndex: number;
  playMode: string;
  playbackQueueIds: string[];
  playNextIds: string[];
  desiredVolume: number;
  playbackMuted: boolean;
  playbackFadeEnabled: boolean;
  playbackPausePending: boolean;
  playbackGeneration: number;
  pendingTrackPlayback: PlaybackRequest | null;
  outputAudioContext: AudioContext | null;
  outputFadeGain: GainNode | null;
  listeningDailyMs: Record<string, number>;
  listeningTimeMs: number;
  listeningFractionalMs: number;
  listeningStatsSaveFailed: boolean;
  listeningPosition: number | null;
  listeningPlaybackRate: number;
  listeningCalendarMonth: string;
  listeningSelectedDate: string;
  listeningCalendarToday: string;
  lyricsCache: Map<string, LyricTimeline>;
  activeLyricIndex: number | null;
  lyricInspectionActive: boolean;
  lyricInspectionRestoreTimer: ReturnType<typeof setTimeout> | null;
  lyricFollowAnimation: Animation | null;
  renderedLyricsState: readonly unknown[] | null;
  renderedLyricElements: HTMLElement[];
  lastDesktopLyricsState: readonly unknown[] | null;
}

interface SoundRange { min: number; max: number }

interface SoundEngine {
  readonly prepared: Promise<void> | null;
  dispose(): void;
  reset(): void;
  update(settings: SoundSettings, compare?: boolean, immediate?: boolean, match?: boolean, against?: SoundSettings): { active: boolean };
}

interface MedoSoundApi {
  frequencies: number[];
  frequencyRanges: number[][];
  presets: Record<string, Partial<SoundSettings> & { name: string }>;
  EFFECT_KEYS: ("clarity" | "ambience" | "surround" | "dynamics" | "bass")[];
  FORMAT_VERSION: number;
  Q_RANGE: SoundRange & { default: number };
  EFFECT_RANGE: SoundRange;
  MASTER_GAIN_RANGE: SoundRange;
  BALANCE_RANGE: SoundRange;
  NORMALIZATION_RANGE: SoundRange & { default: number };
  VOLUME_LEVELING_RANGE: SoundRange & { step: number };
  normalize(settings?: Partial<SoundSettings>): SoundSettings;
  fromStorage(settings?: Partial<SoundSettings>): SoundSettings;
  effectControls(state: SoundSettings): Record<MedoSoundApi["EFFECT_KEYS"][number], number>;
  workletModuleUrl(): string;
  latencyFrames(rate: number): number;
  prepare(context: AudioContext): Promise<void>;
  create(context: AudioContext, source: AudioNode, destination: AudioNode, onError?: (error: Error) => void,
    onReady?: () => void, coldStart?: SoundSettings): SoundEngine;
}

declare const MedoLyricSync: typeof import("./lyric-sync");
declare var MedoSound: MedoSoundApi;
declare var MedoDSP: typeof import("./sound-core") & {
  eqResponse?(rate: number, centers: number[], gains: number[], q: number[]): (frequency: number) => number;
};

interface Window {
  webkitAudioContext?: typeof AudioContext;
  MedoProfileRecords: typeof import("./profile-records");
  medo: MedoApi;
  AppState: AppStateShape;
  AppEvents: AppEventsApi;
  SettingsStore: SettingsStoreApi;
  MedoAppearance?: any;
  MedoLyricSync: typeof MedoLyricSync;
  MedoLyricsTiming: typeof import("./lyrics-timing");
  MedoGlassBackground: { create(options: { onChange: () => void; updateRange: typeof updateRangeGradient }): {ready: Promise<unknown>} };
  MedoShortcutEditor: { open(row: HTMLElement, state: ShortcutState, onSaved: (result: {states: ShortcutState[]; accelerator: string}) => void): void; close(): void };
  MedoShortcutKeys: typeof import("./shortcut-keys");
  MedoTtml?: any;
  MedoZhConvert?: any;
  MedoSound: MedoSoundApi;
  MedoDSP: typeof MedoDSP;
  MedoMenus?: any;
}

declare var sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: any);
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, processorCtor: typeof AudioWorkletProcessor): void;

// Exact selectors shared by both windows. Unlisted selectors keep the DOM
// library defaults. The source checker verifies static IDs against the HTML.
interface MedoSelectors {
  aside: "#detail-queue" | ".sidebar";
  audio: "#audio";
  button:
    | ".shortcut-edit" | ".shortcut-conflict:not([hidden]) .shortcut-retry" | '[data-enabled="true"]'
    | `#detail-queue-list .queue-item[data-track-id="${string}"]` | `[data-playlist-name="${string}"]`
    | `[data-collection-key="${string}"]`
    | "#add-files" | "#add-folder" | "#append-selected" | "#back-button" | "#backup-cancel"
    | "#backup-confirm" | "#backup-export" | "#backup-import" | "#cancel-selection" | "#check-for-updates"
    | "#choose-background-image" | "#close-detail-queue" | "#close-sound-settings" | "#collection-back"
    | "#desktop-lyrics-button" | "#detail-clear-queue" | "#detail-queue-list .queue-item" | "#detail-save-queue"
    | "#detail-search-lyrics" | "#empty-add" | "#empty-files" | "#empty-state .clear-empty-search" | "#empty-zpl"
    | "#favorite-button" | "#header-playlist" | "#inactive-lyric-mode [aria-checked=\"true\"]"
    | "#inactive-lyric-mode button" | "#liquid-reset" | "#listening-calendar-month" | "#listening-calendar-next"
    | "#listening-calendar-previous" | "#listening-calendar-today" | "#listening-picker-current"
    | "#listening-picker-months button" | "#listening-picker-months button:not(:disabled)"
    | "#listening-picker-next-year" | "#listening-picker-previous-year" | "#lyric-audio-toggle"
    | "#lyric-preview-follow" | "#lyric-quick-search" | "#lyric-search-all" | "#lyric-search-apply"
    | "#lyric-search-close" | "#lyric-search-reset" | "#lyric-search-submit" | "#lyric-translation-toggle"
    | "#next-button" | "#next-selected" | "#open-github-page" | "#open-playback-detail" | "#open-sound-settings"
    | "#play-button" | "#play-mode-button" | "#play-selected" | "#playlist-add-songs" | "#playlist-art"
    | "#playlist-create" | "#playlist-delete" | "#playlist-export" | "#playlist-play-all" | "#playlist-rename"
    | "#playlist-shuffle" | "#playlists-overview" | "#previous-button" | "#queue-locate" | "#queue-selected"
    | "#recent-play-count-sort" | "#refresh-library" | "#remove-selected" | "#reset-background-image"
    | "#reset-desktop-lyric-colors" | "#reset-desktop-lyric-position" | "#reset-inactive-lyric-color"
    | "#reset-listening-time" | "#reset-theme-colors" | "#restore-lyric-follow" | "#search-clear"
    | "#search-open" | "#select-all" | "#settings-add-folder" | "#settings-button" | "#shuffle-all"
    | "#sleep-timer-cancel" | "#sleep-timer-start" | "#sound-compare" | "#sound-delete" | "#sound-delete-cancel"
    | "#sound-delete-confirm" | "#sound-discard" | "#sound-eq-reset" | "#sound-mode-hz" | "#sound-mode-q"
    | "#sound-output-toggle" | "#sound-rename" | "#sound-rename-cancel" | "#sound-reset" | "#sound-restore"
    | "#sound-restore-cancel" | "#sound-save" | "#sound-save-as" | "#toggle-detail-queue"
    | "#toggle-detail-track" | "#volume-button" | "#window-close" | "#window-maximize" | "#window-minimize"
    | ".clear-empty-search" | ".close-behavior-option" | ".desktop-lyric-lock-option" | ".folder-rescan"
    | ".global-desktop-lyrics-shortcut-option" | ".global-lyrics-shortcut-option"
    | ".global-next-shortcut-option" | ".global-play-shortcut-option" | ".global-previous-shortcut-option"
    | ".google-translation-option" | ".lyric-search-result:not([hidden])" | ".lyric-translation-option"
    | ".menu-button" | ".nav-item[data-view]" | ".pivot" | ".pivot.active" | ".playback-fade-option"
    | ".player-right .detail-panel-toggle, #lyric-translation-toggle" | ".playlist-favorites" | ".queue-item"
    | ".row-favorite" | ".row-leading" | ".row-play" | ".row-queue" | ".shortcut-save" | ".theme-option"
    | ".tray-option" | ".word-lyrics-option" | "[data-action=\"cancel\"]" | "[data-background-material-value]"
    | "[data-display-value]" | "[data-listening-date]" | "[data-lyric-step]" | "[data-lyrics-capture]"
    | "[data-preset-action=\"delete\"]" | "[data-preset-action]" | "button.checked:not(:disabled)"
    | "button:not(:disabled)" | "button[type=\"button\"]";
  canvas: ".detail-spectrum";
  dd: "#about-install-directory" | "#about-version";
  dialog: "#profile-warning" | "#backup-restore-dialog" | "#lyric-search-dialog" | "#sound-delete-dialog" | "#sound-dialog"
    | "#sound-preset-menu" | "#sound-rename-dialog" | "#sound-restore-dialog";
  div: ".shortcut-conflict" | "#backup-roots" | "#backup-roots-section" | "#compact-track-heading"
    | "#detail-queue-list" | "#empty-state" | "#folder-list" | "#glass-background" | "#inactive-lyric-palette"
    | "#liquid-controls" | "#listening-calendar" | "#listening-month-picker" | "#listening-picker-months"
    | "#lyric-result-filters" | "#lyric-search-preview" | "#lyric-search-results" | "#lyric-source-shortcuts"
    | "#lyric-status" | "#lyrics-lines" | "#playlist-favorite-slot" | "#playlist-list"
    | "#playlist-overview-actions" | "#recent-listening-summary" | "#selection-actions" | "#sidebar-resizer"
    | "#sort-control" | "#sound-bands" | "#sound-output-panel" | "#sound-response" | "#sound-settings-entry"
    | "#text-enhancement" | "#track-list" | "#tray-setting" | ".app-shell" | ".controls"
    | ".desktop-lyric-size-setting" | ".detail-artwork-base" | ".detail-artwork-incoming" | ".detail-cover-frame"
    | ".detail-credits" | ".detail-layout" | ".detail-pulse" | ".glass-background-tint" | ".liquid-sheet"
    | ".lyric-calibration-actions" | ".page-motion-layer" | ".page-motion-light" | ".pivots"
    | ".playlist-actions" | ".playlist-list" | ".response-graph" | ".selection-actions" | ".settings-group"
    | ".sound-edits" | ".track-row" | ".volume-control";
  footer: ".player";
  form: "#lyric-search-form" | "#sleep-timer-form" | "#sound-rename-form" | "#sound-restore-form";
  h1: "#detail-title" | "#playlist-name" | "#view-title";
  h3: "#lyric-result-count";
  header: ".page-header";
  element: ".lyric-line" | ".lyric-line.active" | ".lyric-line[data-start]"
    | ".row-play, .collection-card, .playlist-overview-item" | "[aria-pressed=\"true\"]"
    | "[aria-pressed=\"true\"]:not(:disabled)" | "[aria-selected=\"true\"]"
    | "[aria-selected=\"true\"], [tabindex=\"0\"]" | "[data-lens]" | "[data-sound-help]";
  i: "#response-marker";
  img: "#background-image-preview" | "#detail-cover" | "#glass-background img" | "#mini-cover"
    | "#playlist-cover" | ".lyric-search-art img" | ".row-cover"
    | ".row-cover, .collection-cover, .playlist-overview-cover" | "header img";
  input: "#auto-check-updates" | "#background-image-blur" | "#background-image-clarity"
    | "#background-transparency" | "#desktop-lyric-primary-color" | "#desktop-lyric-secondary-color"
    | "#desktop-lyric-size" | "#detail-lyric-size" | "#inactive-lyric-color" | "#liquid-enabled"
    | "#listening-picker-year" | "#lyric-audio-seek" | "#lyric-result-filter" | "#lyric-search-artist"
    | "#lyric-search-title" | "#progress" | "#search-input" | "#sleep-timer-minutes" | "#sound-ambience"
    | "#sound-balance" | "#sound-bass" | "#sound-clarity" | "#sound-dynamics" | "#sound-enabled"
    | "#sound-enabled, #sound-quick-enabled" | "#sound-master-gain" | "#sound-match" | "#sound-normalization"
    | "#sound-normalization-enabled" | "#sound-preset-name" | "#sound-quick-enabled" | "#sound-surround"
    | "#sound-volume-leveling" | "#theme-primary-color" | "#theme-secondary-color" | "#volume"
    | ".shortcut-key-input" | ".side-search input" | ".sound-q-range" | ".sound-q-value" | "[name=\"album\"]"
    | "[name=\"artist\"]" | "[name=\"title\"]" | "input[type=\"checkbox\"]" | "input[type=\"range\"]";
  label: "#sleep-timer-custom-control" | ".sort-choice" | ".sound-match";
  main: ".lyrics-island";
  nav: ".settings-index";
  output: "#background-image-blur-value" | "#background-image-clarity-value" | "#background-transparency-value"
    | "#desktop-lyric-size-value" | "#detail-lyric-size-value" | "#lyric-offset-value" | "#play-mode-status"
    | "#sound-balance-value" | "#sound-master-gain-value" | "#sound-normalization-value"
    | "#sound-volume-leveling-value" | "#volume-percent";
  p: "#background-image-status" | "#backup-counts" | "#backup-error" | "#cover-fit-description"
    | "#folder-summary" | "#inactive-lyric-description" | "#interface-scale-status" | "#liquid-status"
    | "#lyric-calibration-error" | "#lyric-calibration-line" | "#lyric-filter-empty" | "#lyric-search-status"
    | "#lyric-search-target" | "#playlist-meta" | "#sleep-timer-status" | "#sound-delete-message"
    | "#sound-name-error" | "#sound-status" | "#text-enhancement-description" | ".file-unavailable"
    | ".lyrics-empty" | "header p";
  path: "#sound-eq-fill" | ".response-grid";
  polyline: "#sound-eq-line";
  section: "#playback-detail" | "#playlist-hero" | "#settings-panel" | ".lyrics-stage";
  select: "#cover-fit" | "#interface-scale" | "#library-sort" | "#lyric-search-provider"
    | "#sleep-timer-duration" | "#sound-preset" | "#sound-reference" | "#sound-restore-target";
  small: "#detail-edition" | "#detail-format" | "#sound-entry-preset";
  span: ".play-count" | "#background-image-placeholder" | "#current-time" | "#desktop-next-lyric" | "#detail-album"
    | "#detail-queue-heading" | "#duration" | "#library-sort-value" | "#liquid-state"
    | "#listening-calendar-month-label" | "#listening-day-label" | "#listening-month-label"
    | "#listening-year-label" | "#lyric-audio-duration" | "#lyric-audio-position" | "#lyric-preview-kind"
    | "#now-album" | "#playlist-overview-count" | "#seek-marker" | "#seek-preview" | "#sidebar-sleep-time"
    | "#sound-audition-hint" | "#sound-description" | "#sound-entry-status" | "#sound-response-value"
    | "#track-count" | ".desktop-karaoke-fill" | ".empty-state-icon" | ".heading-play-count"
    | ".lyric-status-message" | ".lyric-status-source" | ".nav-motion-trail" | ".playlist-kicker"
    | ".response-ticks span" | ".sort-label" | ".sort-value" | ".sound-frequency";
  strong: "#background-image-name" | "#desktop-lyric" | "#detail-artist" | "#detail-queue-count" | "#now-title"
    | "#selection-count";
}
type MedoElements = {
  [K in keyof MedoSelectors as MedoSelectors[K]]: K extends "element" ? HTMLElement : K extends keyof HTMLElementTagNameMap
    ? HTMLElementTagNameMap[K] : K extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[K] : never;
};
interface ParentNode {
  querySelector<S extends keyof MedoElements>(selector: S): MedoElements[S] | null;
  querySelectorAll<S extends keyof MedoElements>(selector: S): NodeListOf<MedoElements[S]>;
}
interface Element {
  closest<S extends keyof MedoElements>(selector: S): MedoElements[S] | null;
}
