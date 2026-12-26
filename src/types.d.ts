// Shared domain models, IPC bridge contract, and renderer service interfaces
// checked via `tsc -p tsconfig.json` (allowJs + checkJs + noEmit).

interface Track {
  id: string;
  path: string;
  url?: string;
  title: string;
  artist?: string | null;
  album?: string | null;
  albumArtist?: string | null;
  discNumber?: number | null;
  trackNumber?: number | null;
  format?: string;
  playlists?: string[];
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
  time: number;
  end?: number;
  text: string;
  translation?: string;
  words?: LyricWord[];
  info?: boolean;
}

interface LyricTimeline {
  synced: boolean;
  lines: LyricLine[];
  source?: string | null;
  manual?: boolean;
  retryAt?: number;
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

interface AppEventsApi {
  on(event: string, handler: (...args: any[]) => void): () => void;
  off(event: string, handler: (...args: any[]) => void): void;
  once(event: string, handler: (...args: any[]) => void): () => void;
  emit(event: string, ...args: any[]): void;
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

interface MedoApi {
  soundWorkletUrl?: string;
  chooseFiles(): Promise<Track[]>;
  chooseFolder(): Promise<{ folder: string; tracks: Track[]; playlists: Playlist[]; skippedDirectories?: string[] } | null>;
  scanFolder(folder: string): Promise<{ folder: string; tracks: Track[]; playlists: Playlist[]; skippedDirectories?: string[] } | null>;
  setWatchedMusicFolders(folders: string[]): void;
  onLibraryFolderChanged(callback: (folder: string) => void): () => void;
  discoverDefaultLibrary(): Promise<{ folder: string | null; tracks: Track[]; playlists: Playlist[]; skippedDirectories?: string[] } | null>;
  choosePlaylist(): Promise<{ name: string; path: string; tracks: Track[] } | null>;
  exportPlaylist(name: string, tracks: Track[]): Promise<boolean>;
  exportBackup(values: Record<string, string | null>): Promise<boolean>;
  openBackup(): Promise<{ token: string; roots: string[]; tracks: number; playlists: number; favorites: number } | null>;
  mapBackupFolder(token: string, root: string, options?: { reset?: boolean; preview?: boolean }): Promise<any>;
  restoreBackup(token: string, previous: Record<string, string | null>): Promise<boolean>;
  cancelBackup(token: string): void;
  pendingBackup(): { token: string; storage: Record<string, string | null>; previous: Record<string, string | null> } | null;
  finishBackup(token: string, applied: boolean): boolean;
  automation?: boolean;
  readProfileStore(): Record<string, string | null> | null;
  writeProfileStore(key: string, value: string): void;
  writeProfileStoreSync(key: string, value: string): boolean;
  removeProfileStoreSync(key: string, restoring?: boolean): boolean;
  openProfileFolder(): void;
  onProfileWriteFailed(callback: (key: string) => void): void;
  flushProfileStoreSync(): boolean;
  chooseCover(): Promise<string | null>;
  getBackgroundImageSettings(): Promise<any>;
  chooseBackgroundImage(): Promise<any>;
  applyBackgroundImage(values: any): Promise<any>;
  setBackgroundImageSettings(values: any): Promise<any>;
  resetBackgroundImage(): Promise<any>;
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
  onLyricsWindowLine(callback: (payload: any) => void): void;
  onLyricsWindowLockState(callback: (locked: boolean) => void): void;
  onLyricsWindowCaptureMode(callback: (enabled: boolean) => void): void;
  onLyricsWindowPointerInside(callback: (inside: boolean) => void): void;
  onLyricsWindowSize(callback: (size: number) => void): void;
  onLyricsWindowVisibility(callback: (visible: boolean) => void): void;
  onOpenFiles(callback: (filePaths: string[]) => void): () => void;
  setTitleBarTheme(theme: string): void;
  getWindowMaterial(): Promise<string>;
  onWindowMaterial(callback: (material: string) => void): void;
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
  setGlobalShortcuts(settings: any): void;
  checkGlobalShortcut(type: string, accelerator: string): Promise<any>;
  setGlobalShortcut(type: string, accelerator: string): Promise<any>;
  onGlobalShortcutStatus(callback: (states: any[]) => void): () => void;
  onTrayCommand(callback: (payload: { command: string; value?: any }) => void): () => void;
  getAppInfo(): Promise<Record<string, string>>;
  checkForUpdates(options?: { automatic?: boolean }): Promise<any>;
  openUpdateRelease(url: string): Promise<boolean>;
  onMyFireflyCommand(callback: (payload: any) => void): () => void;
  respondToMyFirefly(payload: { id: string; ok: boolean; result?: any; error?: string }): void;
}

interface AppStateShape {
  audio: HTMLAudioElement;
  trackList: HTMLElement;
  emptyState: HTMLElement;
  volume: HTMLInputElement;
  detailQueueToggle: HTMLElement;
  lyricsStage: HTMLElement;
  manualLyricDialog: HTMLDialogElement;
  missingArt: string;
  reduceMotion: MediaQueryList;
  tracks: Track[];
  playlists: Playlist[];
  musicFolders: string[];
  excludedLibraryPaths: Set<string>;
  favorites: Set<string>;
  manualFavoriteOrder: boolean;
  recent: string[];
  playStats: Record<string, number>;
  metadataRequests: Map<string, Promise<any>>;
  automaticFolderScans: Map<string, any>;
  folderScanTickets: Map<string, number>;
  nextFolderScanTicket: number;
  libraryFolderRevision: number;
  selectedTrackIds: Set<string>;
  multiSelectionMode: boolean;
  persistTimer: ReturnType<typeof setTimeout> | null;
  currentView: string;
  viewBeforePlayer: string;
  currentPlaylist: string | null;
  playlistOverviewReturn: any;
  currentSort: string;
  librarySort: string;
  recentSortByPlays: boolean;
  currentCollection: { type: string; name: string } | null;
  query: string;
  searchTimer: ReturnType<typeof setTimeout> | null;
  underlayDirty: boolean;
  theme: string;
  displayMode: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  desktopLyricPrimaryColor: string;
  desktopLyricSecondaryColor: string;
  wordLyricsEnabled: boolean;
  backgroundMode: boolean;
  currentIndex: number;
  playMode: string;
  playbackQueueIds: string[];
  playNextIds: string[];
  shuffleRemainingIds: string[];
  shuffleHistoryIds: string[];
  shuffleHistoryIndex: number;
  shuffleQueueSignature: string;
  desiredVolume: number;
  playbackMuted: boolean;
  playbackFadeEnabled: boolean;
  playbackFadeEnvelope: any;
  playbackPausePending: boolean;
  playbackFadePauseTimer: ReturnType<typeof setTimeout> | null;
  playbackGeneration: number;
  pendingTrackPlayback: any;
  pendingTrackHistoryId: string | null;
  playbackFailedIds: Set<string>;
  lastPreviousRestartAt: number;
  lastPreviousRestartTrackId: string | null;
  restoredPlaybackState: Record<string, any>;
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
  listeningCalendarSignature: string;
  listeningCalendarRolloverTimer: ReturnType<typeof setTimeout> | null;
  listeningPickerYear: number;
  lyricsCache: Map<string, any>;
  activeLyricIndex: number | null;
  lyricInspectionActive: boolean;
  lyricInspectionRestoreTimer: ReturnType<typeof setTimeout> | null;
  lyricFollowAnimation: Animation | null;
  renderedLyricsState: any;
  renderedLyricElements: HTMLElement[];
  lastDesktopLyricsState: any;
  manualLyricsTrackId: string | null;
  manualLyricsTimeline: LyricLine[] | null;
}

interface Window {
  MedoProfileRecords: typeof import("./profile-records");
  medo: MedoApi;
  AppState: AppStateShape;
  AppEvents: AppEventsApi;
  SettingsStore: SettingsStoreApi;
  MedoAppearance?: any;
  MedoLyricSync?: any;
  MedoShortcutKeys?: any;
  MedoTtml?: any;
  MedoZhConvert?: any;
  MedoSound?: any;
  MedoDSP?: any;
  MedoMenus?: any;
}

declare var AppState: AppStateShape;
declare var AppEvents: AppEventsApi;
declare var SettingsStore: SettingsStoreApi;
declare var sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: any);
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, processorCtor: typeof AudioWorkletProcessor): void;

declare function removeStoredValue(key: string, restoring?: boolean): boolean;
declare function writeStoredValue(key: string, value: string, options?: { sync?: boolean, restoring?: boolean }): boolean;
declare function exportFileBackedStorage(): Record<string, string | null>;
declare function persist(scope?: string | string[]): void;
declare function mergedPlayCount(track: Track): number;
declare function playlistMemberIds(playlist: Playlist): string[];
declare function mergeTracks(incoming: Track[]): Track[];
declare function createPlaylistFromExtension(name: string, trackIds?: string[]): any;
declare function updatePlaylistFromExtension(name: string, payload?: any): any;
declare function deletePlaylistFromExtension(name: string): any;
declare function setTrackFavorite(track: Track, active: boolean): void;
declare function requestPlayback(): void;
declare function pausePlayback(): void;
declare function togglePlayback(): void;
declare function nextTrack(direction: number): void;
declare function ensureAudioProcessing(): void;
declare function applyOutputVolume(): void;
declare function updateVolumeDisplay(): void;
declare function setOutputMuted(muted: boolean): void;
declare function seekPlaybackTo(seconds: number): void;
declare function playTrack(index: number, autoOpen?: boolean): Promise<void>;
declare function updatePlayModeButton(): void;
