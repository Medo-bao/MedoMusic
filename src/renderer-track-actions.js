// Shared track selection, drag actions, properties and commands. Both the
// virtual list and the detail queue resolve IDs again after opening a menu.

let selectionActionsHideTimer = null;
let selectionActionsShowFrame = null;

AppEvents.on("catalog:reindexed", indexes => {
  for (const id of AppState.selectedTrackIds) if (!indexes.has(id)) AppState.selectedTrackIds.delete(id);
});

AppEvents.on("favorite:changed", (track, active) => {
  if (!active && pageRoute().view === "favorites") AppState.selectedTrackIds.delete(track.id);
});

document.querySelector("#select-all").addEventListener("click", () => {
  visibleTracks().forEach((track) => AppState.selectedTrackIds.add(track.id));
  AppEvents.emit("catalog:changed");
});

let selectionAnchorId = null;
AppEvents.on("selection:clear", clearTrackSelection);
function clearTrackSelection() {
  AppState.selectedTrackIds.clear();
  AppState.multiSelectionMode = false;
  selectionAnchorId = null;
}

function selectSong(trackId, event, checkbox = false) {
  const selected = AppState.selectedTrackIds;
  const additive = event.ctrlKey || event.metaKey;
  if (event.shiftKey && selected.has(selectionAnchorId)) {
    // The anchor may have scrolled out of the DOM. Use the current filtered order.
    const tracks = visibleTracks();
    const from = tracks.findIndex(item => item.id === selectionAnchorId);
    const to = tracks.findIndex(item => item.id === trackId);
    if (from >= 0 && to >= 0) {
      if (!additive) selected.clear();
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) selected.add(tracks[i].id);
      AppState.multiSelectionMode = true;
      syncSelectionState();
      return;
    }
  }
  if (!AppState.multiSelectionMode && !additive) selected.clear();
  AppState.multiSelectionMode ||= checkbox || additive || event.shiftKey;
  if (selected.has(trackId)) selected.delete(trackId);
  else selected.add(trackId);
  selectionAnchorId = selected.has(trackId) ? trackId : null;
  syncSelectionState();
}

function retainVisibleSelection(visible) {
  if (visible && AppState.selectedTrackIds.size) {
    const selected = new Set();
    for (const track of visible) if (AppState.selectedTrackIds.has(track.id)) selected.add(track.id);
    AppState.selectedTrackIds = selected;
  }
  if (!AppState.selectedTrackIds.size) clearTrackSelection();
}

function deselectPlayedTrack(id) {
  AppState.selectedTrackIds.delete(id);
  AppState.multiSelectionMode = false;
  syncSelectionState();
}

function syncSelectionState() {
  if (!AppState.selectedTrackIds.size) AppState.multiSelectionMode = false;
  syncSelectionToolbar();
  document.querySelectorAll(".track-row").forEach((row) => {
    const selected = AppState.selectedTrackIds.has(row.dataset.trackId);
    row.classList.toggle("selected", selected);
    row.querySelector(".row-leading").setAttribute("aria-pressed", String(selected));
  });
}

// An already visible toolbar fades with the page. A pending reveal must not
// start behind the lyrics. The selection itself survives the round trip.
AppEvents.on("detail:visibility", open => {
  if (open ? selectionActionsShowFrame !== null : AppState.multiSelectionMode) syncSelectionToolbar();
});

function syncSelectionToolbar() {
  document.querySelector("#back-button").disabled =
    AppState.currentView === "library" && !AppState.currentPlaylist && !AppState.currentCollection && !AppState.selectedTrackIds.size;
  const visible = AppState.multiSelectionMode && AppState.currentView !== "settings" && AppState.currentView !== "player";
  const main = document.querySelector("main");
  main.classList.toggle("selection-mode", visible);
  document.querySelector("#selection-count").textContent = `已选择 ${AppState.selectedTrackIds.size} 首`;
  for (const id of ["play-selected", "next-selected", "append-selected", "queue-selected", "remove-selected"]) {
    const button = document.getElementById(id);
    if (button instanceof HTMLButtonElement) button.disabled = AppState.selectedTrackIds.size === 0;
  }
  updatePlaylistSaveControls();
  document.querySelector("#remove-selected").hidden = !AppState.playlists.some(playlist => playlist.name === AppState.currentPlaylist);
  const actions = document.querySelector("#selection-actions");
  clearTimeout(selectionActionsHideTimer);
  cancelAnimationFrame(selectionActionsShowFrame);
  selectionActionsShowFrame = null;
  actions.inert = !visible;
  if (visible) {
    actions.hidden = false;
    if (actions.classList.contains("visible")) return;
    selectionActionsShowFrame = requestAnimationFrame(() => {
      selectionActionsShowFrame = null;
      actions.classList.add("visible");
    });
    return;
  }
  actions.classList.remove("visible");
  if (AppState.currentView === "player" || AppState.currentView === "settings") {
    actions.hidden = true;
    return;
  }
  if (actions.hidden) return;
  selectionActionsHideTimer = setTimeout(() => {
    if (!actions.classList.contains("visible")) actions.hidden = true;
  }, 220);
}

/**
 * @param {HTMLElement} source
 * @param {{ kind: string, scroller: string, row: string, speed: number,
 *   begin: () => HTMLElement, end: (target: HTMLElement | null) => void,
 *   marker?: (target: HTMLElement) => string, requireMove?: boolean,
 *   canStart?: (event: PointerEvent) => boolean }} options
 */
function bindListDrag(source, options) {
  let dragged = false;
  source.addEventListener("click", event => {
    // Block the click generated by this drag, never the user's next press.
    if (dragged && event.detail) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  source.addEventListener("pointerdown", down => {
    if (down.button !== 0 || !down.isPrimary) return;
    dragged = false;
    if (options.canStart && !options.canStart(down)) return;
    const { pointerId, clientX, clientY } = down;
    const activeClass = options.kind + "-drag-active";
    const readyAt = performance.now() + 220;
    let timer, motion, observer;
    const { signal, cancel } = watchPointerEnd(source, pointerId, release => {
      clearTimeout(timer);
      if (!motion) return;
      observer.disconnect();
      document.body.classList.remove(activeClass);
      source.classList.remove("dragging", "drag-ready");
      options.end(motion.finish(release));
    });
    function begin() {
      if (!source.isConnected || !source.matches(":active")) return cancel();
      source.setPointerCapture(pointerId);
      dragged = true;
      source.classList.add("drag-ready");
      document.body.classList.add(activeClass);
      motion = followListDrag(source, options.begin(), clientX, clientY, options);
      observer = new MutationObserver(() => { if (!source.isConnected) cancel(); });
      observer.observe(source.parentElement, { childList: true });
    }
    if (!options.requireMove) timer = setTimeout(begin, 320);
    source.addEventListener("pointermove", event => {
      if (event.pointerId !== pointerId) return;
      if (!(event.buttons & 1)) return cancel();
      if (!motion) {
        if (!options.requireMove || Math.hypot(event.clientX - clientX, event.clientY - clientY) < 6) return;
        if (performance.now() < readyAt) return cancel();
        begin();
        if (!motion) return;
      }
      event.preventDefault();
      source.classList.add("dragging");
      motion.move(event);
    }, { signal });
    source.addEventListener("pointerleave", event => {
      if (!motion && event.pointerId === pointerId) cancel();
    }, { signal });
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }, { capture: true, signal });
  });
}

function followListDrag(source, preview, x, y, { scroller, row, speed, marker = (_target) => "drag-over" }) {
  const surface = document.querySelector(scroller);
  let highlighted = null;
  let highlightClass;
  let frame = null;
  let previousTime = 0;
  let subpixel = 0;
  let moved = false;
  const positionPreview = () => { preview.style.translate = `${x + 14}px ${y + 12}px`; };
  const targetAt = (clientX, clientY) => {
    const target = document.elementFromPoint(clientX, clientY)?.closest(row);
    return target && target !== source && surface.contains(target) ? target : null;
  };
  const paint = time => {
    frame = null;
    if (!source.isConnected) {
      highlighted?.classList.remove(highlightClass);
      preview.remove();
      return;
    }
    const bounds = surface.getBoundingClientRect();
    const edge = Math.min(112, Math.max(44, bounds.height * .2), bounds.height / 2);
    const depth = edge ? Math.min(1, Math.max(0, (bounds.top + edge - y) / edge, (y - bounds.bottom + edge) / edge)) : 0;
    const velocity = depth ? (y < bounds.top + edge ? -1 : 1) * speed * (.08 + .92 * depth ** 2) : 0;
    const canScroll = velocity < 0 ? surface.scrollTop > 0 : velocity > 0 && surface.scrollTop < surface.scrollHeight - surface.clientHeight - .5;
    if (canScroll) {
      const elapsed = previousTime ? Math.min(40, time - previousTime) : 1000 / 60;
      const distance = velocity * elapsed / 1000 + subpixel;
      const pixels = Math.trunc(distance);
      subpixel = distance - pixels;
      if (pixels) surface.scrollTop += pixels;
      frame = requestAnimationFrame(paint);
    } else {
      subpixel = 0;
    }
    previousTime = canScroll ? time : 0;
    const target = targetAt(x, y);
    if (target !== highlighted) {
      highlighted?.classList.remove(highlightClass);
      if (target) {
        highlightClass = marker(target);
        target.classList.add(highlightClass);
      }
      highlighted = target;
    }
    positionPreview();
  };
  positionPreview();
  document.body.append(preview);
  return {
    move(event) {
      moved = true;
      x = event.clientX;
      y = event.clientY;
      if (frame === null) frame = requestAnimationFrame(paint);
    },
    finish(event) {
      if (frame !== null) cancelAnimationFrame(frame);
      highlighted?.classList.remove(highlightClass);
      preview.remove();
      return moved && source.isConnected && event ? targetAt(event.clientX, event.clientY) : null;
    }
  };
}

function canReorderTracks() {
  return Boolean(AppState.currentPlaylist) || (AppState.currentCollection?.type !== "albums" && !showingPlayRanking());
}

function reorderTrack(draggedId, targetId) {
  if (!draggedId || draggedId === targetId || !canReorderTracks()) return;
  const visible = new Map(visibleTracks().map(track => [track.id, track]));
  if (!visible.has(draggedId) || !visible.has(targetId)) return;
  const ordered = [...visible.keys()].filter(id => id !== draggedId);
  ordered.splice(ordered.indexOf(targetId), 0, draggedId);
  // A filtered drag only owns the slots occupied by the matching songs.
  const reorderSlots = ids => {
    let slot = 0;
    return ids.map(id => visible.has(id) ? ordered[slot++] : id);
  };
  if (AppState.currentPlaylist) {
    reorderPlaylistTracks(AppState.currentPlaylist, reorderSlots);
  } else if (AppState.currentView === "now") {
    replacePlaybackQueue(reorderSlots(AppState.playbackQueueIds), AppState.playNextIds);
    persist("queue");
  } else if (AppState.currentView === "recent") {
    reorderRecent(reorderSlots(AppState.recent));
  } else if (AppState.currentView === "favorites") {
    reorderFavorites(reorderSlots(favoriteTrackIds()));
    return;
  } else {
    reorderLibraryTracks(visible, ordered);
    return;
  }
  AppEvents.emit("catalog:changed");
}

function editTrackInfo(track) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "track-info-dialog";
    dialog.setAttribute("aria-label", "编辑歌曲信息");
    dialog.innerHTML = `
      <form novalidate>
        <header class="dialog-heading"><img alt=""><div><h2>编辑歌曲信息</h2><p></p></div></header>
        <label><span>歌曲标题</span><input name="title" aria-describedby="track-title-error" required></label>
        <p id="track-title-error" role="alert"></p>
        <label><span>歌手</span><input name="artist"></label>
        <label><span>专辑</span><input name="album"></label>
        <footer><button type="button" data-action="cancel">取消</button><button type="submit" class="primary">保存</button></footer>
      </form>`;
    let value = null;
    dialog.addEventListener("close", () => { removeAfterFade(dialog); resolve(value); }, { once: true });
    dialog.querySelector("header img").src = track.cover || AppState.missingArt;
    const fileName = track.path?.split(/[\\/]/).pop() || track.title || "";
    dialog.querySelector("header p").title = dialog.querySelector("header p").textContent = fileName;
    const titleInput = dialog.querySelector('[name="title"]');
    const message = dialog.querySelector("#track-title-error");
    titleInput.value = track.title || "";
    dialog.querySelector('[name="artist"]').value = track.artist || "";
    dialog.querySelector('[name="album"]').value = track.album || "";
    titleInput.addEventListener("input", () => {
      titleInput.removeAttribute("aria-invalid");
      message.textContent = "";
    });
    dialog.querySelector('[data-action="cancel"]').onclick = () => dialog.close();
    const form = dialog.querySelector("form");
    form.onsubmit = event => {
      event.preventDefault();
      const title = titleInput.value.trim();
      if (!title) {
        message.textContent = "请输入歌曲标题";
        titleInput.setAttribute("aria-invalid", "true");
        titleInput.focus();
        return;
      }
      const data = new FormData(form);
      value = { title, artist: String(data.get("artist") || "").trim(), album: String(data.get("album") || "").trim() };
      dialog.close();
    };
    showTransientDialog(dialog);
    titleInput.focus();
    titleInput.select();
  });
}

function showTrackPropertiesDialog(track) {
  const dialog = document.createElement("dialog");
  dialog.className = "track-properties-dialog";
  dialog.setAttribute("aria-label", "歌曲属性");
  dialog.innerHTML = `
    <section>
      <header class="dialog-heading"><img alt=""><div><h2>歌曲属性</h2><p></p></div></header>
      <dl class="audio-properties"></dl>
      <p class="file-unavailable" role="status" hidden>文件暂时无法读取，当前显示音乐库已有信息。</p>
      <dl class="file-properties"></dl>
      <footer><button type="button">确定</button></footer>
    </section>`;
  const summary = dialog.querySelector("header p");
  const addField = (list, label, value = "读取中…") => {
    const pair = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    pair.append(term, description);
    list.append(pair);
    return description;
  };
  const audio = dialog.querySelector(".audio-properties");
  const file = dialog.querySelector(".file-properties");
  const format = addField(audio, "文件类型", String(track.format || "未知").toUpperCase());
  const duration = addField(audio, "时长");
  const bitrate = addField(audio, "比特率");
  const sampleRate = addField(audio, "采样率");
  const name = addField(file, "文件名", track.path?.split(/[\\/]/).pop() || track.title);
  const size = addField(file, "大小");
  const depth = addField(file, "位深");
  const modified = addField(file, "修改时间");
  const location = addField(file, "位置", track.path || "未知");
  location.className = "path";
  const updateAudio = (pending = "未知") => {
    dialog.querySelector("header img").src = track.cover || AppState.missingArt;
    summary.title = summary.textContent = `${track.title} · ${track.artist || "未知艺术家"}`;
    duration.textContent = track.duration > 0 ? formatTime(track.duration) : pending;
    bitrate.textContent = track.bitrate ? `${Math.round(track.bitrate / 1000)} kbps` : pending;
    sampleRate.textContent = track.sampleRate ? `${track.sampleRate / 1000} kHz` : pending;
    depth.textContent = track.bitsPerSample ? `${track.bitsPerSample} bit` : pending;
  };
  file.setAttribute("aria-busy", "true");
  if (!track.metadataLoaded) audio.setAttribute("aria-busy", "true");
  updateAudio(track.metadataLoaded ? "未知" : "读取中…");
  dialog.querySelector("button").onclick = () => dialog.close();
  dialog.addEventListener("close", () => removeAfterFade(dialog), { once: true });
  showTransientDialog(dialog);
  dialog.querySelector("button").focus();

  // Show cached tags immediately. A slow drive must never reopen a dismissed window.
  window.medo.showTrackProperties(track.path).catch(() => null).then(properties => {
    if (!dialog.open) return;
    file.removeAttribute("aria-busy");
    dialog.querySelector(".file-unavailable").hidden = Boolean(properties);
    const bytes = properties?.size;
    size.textContent = !Number.isFinite(bytes) || bytes < 0 ? "未知" : bytes < 1024 ? `${bytes} 字节` :
      bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 ** 2).toFixed(2)} MB`;
    modified.textContent = properties?.modifiedAt ? new Date(properties.modifiedAt).toLocaleString() : "未知";
    if (properties?.extension) format.textContent = properties.extension;
    if (properties?.name) name.textContent = properties.name;
    if (properties?.path && properties.path !== track.path) location.textContent = properties.path;
  });
  if (!track.metadataLoaded) loadMetadata(track, dialog).then(() => {
    if (!dialog.open) return;
    audio.removeAttribute("aria-busy");
    updateAudio();
  });
}

/** @param {string} trackId @param {MouseEvent | KeyboardEvent} event @param {((focusId: string | null) => void) | null} [onQueueChange] */
async function showTrackContextMenu(trackId, event, onQueueChange = null) {
  event.preventDefault();
  const inQueue = Boolean(onQueueChange);
  const track = trackById(trackId);
  if (!track) return;
  const playlistName = AppState.currentPlaylist;
  const result = await window.MedoMenus.track({
    canSave: !track.transient,
    playlists: AppState.playlists.map((item) => item.name),
    currentPlaylist: playlistName,
    inQueue,
    isCurrent: trackId === playbackTargetId(),
    favorite: AppState.favorites.has(trackId)
  }, event);
  if (!result || (inQueue && (AppState.currentView !== "player" || !AppState.playbackQueueIds.includes(trackId)))) return;

  const currentTrackIndex = trackIndexById(trackId);
  const currentTrack = AppState.tracks[currentTrackIndex];
  if (!currentTrack) return;
  if (result.action === "play") {
    playTrack(currentTrackIndex, inQueue);
  } else if (result.action === "play-next" || result.action === "add-to-queue") {
    const queued = !inQueue && new Set(AppState.playbackQueueIds);
    const queueWasEmpty = queued && (!queued.size || !AppState.tracks.some(item => queued.has(item.id)));
    const playNext = result.action === "play-next";
    const added = enqueueTracks([trackId], playNext);
    showActionFeedback(!added ? "所选歌曲已是当前播放歌曲" :
      playNext ? "已安排为下一首播放" : "已添加到正在播放");
    schedulePersist(["queue", "playback"]);
    onQueueChange?.(event.type === "keydown" ? trackId : null);
    if (queueWasEmpty && added) playTrack(currentTrackIndex, true);
  } else if (result.action === "toggle-favorite") {
    toggleFavorite(trackId);
  } else if (result.action === "remove-from-queue") {
    await removeTrackFromPlaybackQueue(trackId);
  } else if (result.action === "create-playlist") {
    await createPlaylistWithTracks([trackId]);
  } else if (result.action === "add-to-playlist") {
    const playlist = AppState.playlists.find((item) => item.name === result.playlist);
    if (!playlist || !canSavePlaylistTracks([currentTrack])) return;
    const included = playlistMemberIds(playlist).includes(trackId);
    showActionFeedback(included ? "歌曲已在该歌单中" : `已添加到“${playlist.name}”`);
    if (!included) {
      if (!addTracksToPlaylist(playlist, [trackId])) return;
      persist(["tracks", "playlists"]);
      AppEvents.emit("playlists:changed");
    }
  } else if (result.action === "remove-from-playlist") {
    const playlist = AppState.playlists.find((item) => item.name === playlistName);
    if (playlist) removePlaylistMembers(playlist, new Set([trackId]));
  } else if (result.action === "remove-from-library") {
    if (!await confirmAction("删除歌曲", `从 MedoMusic 音乐库中删除“${currentTrack.title}”？\n不会删除本地音频文件。`)) return;
    removeLibraryTrack(trackId);
  } else if (result.action === "show-album") {
    clearTrackSelection();
    setPage("library", { sort: "albums", collection: {
      type: "albums", name: currentTrack.album || "未知专辑", albumArtist: albumArtistName(currentTrack),
      anchorId: trackId, format: albumCollectionFormat(currentTrack)
    } });
    AppEvents.emit("catalog:changed", "navigate");
  } else if (result.action === "edit-info") {
    const edits = await editTrackInfo(currentTrack);
    if (!edits) return;
    if (!applyTrackInfoEdit(trackId, edits)) return;
    showActionFeedback("歌曲信息已更新");
  } else if (result.action === "properties") {
    showTrackPropertiesDialog(currentTrack);
  } else if (result.action === "open-location") {
    const opened = await window.medo.showTrackInFolder(currentTrack.path);
    if (!opened) showPlaybackError(currentTrack, "无法打开歌曲所在位置");
  } else if (result.action === "select") {
    clearTrackSelection();
    AppState.selectedTrackIds.add(trackId);
    selectionAnchorId = trackId;
    syncSelectionState();
  }
}
