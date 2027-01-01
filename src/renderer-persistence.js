// Project the live renderer state onto independent storage records. The
// underlying store can initialize and migrate records before AppState exists.

// An acknowledgement only applies to the latest snapshot for this key.
// Retrying one record must leave unrelated recovery and failure notices open.
AppEvents.on("profile:write", (_key, saved) => {
  if (!saved) {
    showProfileIssues();
    return;
  }
  const dialog = document.querySelector("#profile-warning");
  if (!dialog.open) return;
  if (profileIssues.size) showProfileIssues();
  else dialog.close();
});

function showProfileIssues() {
  if (!profileIssues.size) return;
  const dialog = document.querySelector("#profile-warning");
  const messages = {
    recovered: "已从本地备份恢复，请核对最近的更改。",
    restore: "换机恢复中断，正在显示恢复前的资料，相关更改暂时无法保存。请检查磁盘空间和目录权限，再重新启动播放器。",
    damaged: "记录损坏，原件已保留。已暂停相关写入，请导入备份或退出后修复原件。",
    unreadable: "资料无法读写，已暂停保存。请检查目录权限和可用空间，再重新启动。",
    backup: "自动备份失败，请检查目录权限和可用空间。",
    failed: "保存失败，请检查磁盘空间和目录权限。"
  };
  const message = document.getElementById("profile-message");
  message.textContent = Array.from(profileIssues,
    ([key, issue]) => (profileNames[key] || "应用设置") + " · " + messages[issue]).join("\n");
  const retry = document.getElementById("profile-retry");
  retry.hidden = !Array.from(profileIssues.values()).includes("failed");
  document.getElementById("profile-close").classList.toggle("primary", retry.hidden);
  retry.onclick = () => {
    // Retry only failed writes, using the newest value if playback has advanced.
    for (const [key, issue] of profileIssues) {
      if (issue !== "failed") continue;
      if (key === "medo.listeningStats") persistListeningTime();
      else retryProfileWrite(key);
    }
    if (Array.from(profileIssues.values()).includes("failed")) {
      showProfileIssues();
      message.textContent += "\n仍未保存，请检查后重试。";
    } else AppEvents.emit("feedback:show", "本地资料已重新保存");
  };
  if (!dialog.open) dialog.showModal();
  document.getElementById("profile-folder").onclick = () => window.medo.openProfileFolder();
  document.getElementById("profile-close").onclick = () => dialog.close();
  document.getElementById("profile-import").onclick = () => {
    dialog.close();
    document.getElementById("backup-import").click();
  };
}
if (typeof document !== "undefined") window.addEventListener("load", showProfileIssues, { once: true });

const persistedSections = ["tracks", "playlists", "folders", "favorites", "recent", "queue", "settings", "playback"];
const pendingPersistSections = new Set();
let persistTimer = null;

/** @param {string[]} sections */
function markPendingSections(sections) {
  for (const section of sections) pendingPersistSections.add(section);
  if (sections.some(section => section !== "playback")) AppEvents.emit("catalog:dirty");
}

/** @param {string | string[] | Event} [sections] */
function persist(sections = persistedSections) {
  // Flush outstanding edits and the live media clock on exit. Backups and
  // explicit persist() calls still request a complete snapshot.
  const unloading = typeof Event !== "undefined" && sections instanceof Event;
  markPendingSections(unloading ? ["playback"] : Array.isArray(sections) ? sections :
    (typeof sections === "string" ? [sections] : persistedSections));
  clearTimeout(persistTimer);
  persistTimer = null;
  persistNavigation();
  const changed = pendingPersistSections;
  if (changed.has("tracks") || changed.has("metadata")) {
    const storedTracks = [];
    for (const item of AppState.tracks) {
      if (item.transient) continue;
      if (Object.hasOwn(item, "transient")) {
        const { transient: _transient, ...track } = item;
        storedTracks.push(track);
      } else storedTracks.push(item);
    }
    writeStoredValue("medo.tracks", JSON.stringify(storedTracks));
  }
  if (changed.has("tracks")) writeStoredValue("medo.excludedLibraryPaths", JSON.stringify([...AppState.excludedLibraryPaths]));
  if (changed.has("playlists")) writeStoredValue("medo.playlists", JSON.stringify(AppState.playlists));
  if (changed.has("folders")) writeStoredValue("medo.musicFolders", JSON.stringify(AppState.musicFolders));
  if (changed.has("favorites")) {
    writeStoredValue("medo.favorites", JSON.stringify([...AppState.favorites]));
    writeStoredValue("medo.manualFavoriteOrder", String(AppState.manualFavoriteOrder));
  }
  if (changed.has("recent")) {
    writeStoredValue("medo.recent", JSON.stringify(AppState.recent));
    writeStoredValue("medo.playStats", JSON.stringify(AppState.playStats));
  }
  if (changed.has("queue")) {
    writeStoredValue("medo.playbackQueue", JSON.stringify(AppState.playbackQueueIds.filter(isLibraryTrackId)));
    writeStoredValue("medo.playNextIds", JSON.stringify(AppState.playNextIds.filter(isLibraryTrackId)));
  }
  if (changed.has("settings")) {
    writeStoredValue("medo.theme", AppState.theme);
    writeStoredValue("medo.displayMode", AppState.displayMode);
    writeStoredValue("medo.librarySort", AppState.librarySort);
    writeStoredValue("medo.recentSortByPlays", String(AppState.recentSortByPlays));
    writeStoredValue("medo.sidebarCollapsed", String(AppState.sidebarCollapsed));
    writeStoredValue("medo.playMode", AppState.playMode);
  }
  if (changed.has("playback")) persistPlaybackState();
  changed.clear();
  if (unloading) flushFileBackedStorage();
}

// The native clock is still empty (or at zero) while a saved source loads.
// Both shutdown and undo must retain the requested resume point in that gap.
function capturePlaybackPosition(mediaTime = AppState.audio.currentTime) {
  const pending = AppState.pendingTrackPlayback;
  if (pending?.restorePosition !== undefined) {
    return { track: trackById(pending.trackId), currentTime: pending.restorePosition };
  }
  return { track: AppState.tracks[AppState.currentIndex], currentTime: Number(mediaTime) || 0 };
}

function persistPlaybackState(mediaTime = AppState.audio.currentTime) {
  // The pending resume point is a storage value, never elapsed listening time.
  persistListeningTime(false, mediaTime);
  const { track, currentTime } = capturePlaybackPosition(mediaTime);
  const keep = track && !track.transient;
  writeStoredValue("medo.playbackState", JSON.stringify({
    trackId: keep ? track.id : null,
    currentTime: keep ? currentTime : 0,
    playing: Boolean(keep && AppState.audio.src && !AppState.audio.paused && !AppState.playbackPausePending),
    volume: AppState.desiredVolume,
    muted: AppState.playbackMuted
  }));
}

/** @param {string | string[]} [sections] */
function schedulePersist(sections = persistedSections) {
  const sectionList = typeof sections === "string" ? [sections] : sections;
  markPendingSections(sectionList);
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => persist([]), 300);
}

function persistNavigation() {
  writeStoredValue("medo.navigation", JSON.stringify(pageRoute()));
}
