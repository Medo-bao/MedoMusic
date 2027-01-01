// Own queue order, one-shot requests, play mode and shuffle history. Callers
// use track IDs: neither a rescan nor sorting the library changes their meaning.
const shuffleOrder = {
  members: new Set(), remaining: [], history: [], cursor: -1
};

function playbackTargetId() {
  return AppState.pendingTrackPlayback?.trackId ?? AppState.tracks[AppState.currentIndex]?.id;
}

function availableQueueIds(ids) {
  const positions = trackPositions();
  const result = new Set();
  for (const id of ids) if (positions.has(id)) result.add(id);
  return result;
}

/** @param {string[]} ids @param {string[]} [next] */
function replacePlaybackQueue(ids, next = []) {
  const members = availableQueueIds(ids);
  const scheduled = [...new Set(next)].filter(id => members.has(id));
  // Reconciling existing lists only removes invalid or duplicate entries.
  if (ids === AppState.playbackQueueIds && next === AppState.playNextIds &&
      members.size === ids.length && scheduled.length === next.length) return;
  AppState.playbackQueueIds = [...members];
  AppState.playNextIds = scheduled;
  schedulePersist("queue");
}

function retainQueueMembers() {
  if (AppState.playbackQueueIds.length || AppState.playNextIds.length) {
    replacePlaybackQueue(AppState.playbackQueueIds, AppState.playNextIds);
  }
}

function prepareTrackQueue(id, preserve) {
  // External commands can address a track outside the current filter. A
  // selection must never replace the queue with unrelated search results.
  if (!preserve && AppState.currentView !== "now") {
    const visible = visibleTracks().map(track => track.id);
    if (visible.includes(id)) replacePlaybackQueue(visible);
  }
  if (!AppState.playbackQueueIds.includes(id)) {
    replacePlaybackQueue([id, ...AppState.playbackQueueIds], AppState.playNextIds);
  }
  consumePlayNext(id);
}

function consumePlayNext(id) {
  if (!AppState.playNextIds.includes(id)) return;
  AppState.playNextIds = AppState.playNextIds.filter(item => item !== id);
  schedulePersist("queue");
}

function moveQueueTrack(trackId, targetId) {
  const order = [...AppState.playbackQueueIds];
  const from = order.indexOf(trackId), to = order.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, trackId);
  replacePlaybackQueue(order, AppState.playNextIds);
  persist("queue");
}

function enqueueTracks(ids, playNext) {
  const currentId = playbackTargetId();
  const requested = availableQueueIds(ids);
  requested.delete(currentId);
  if (!requested.size) return 0;
  const remaining = AppState.playbackQueueIds.filter(id => !requested.has(id));
  if (currentId && !remaining.includes(currentId)) remaining.unshift(currentId);
  const insertAt = playNext ? remaining.indexOf(currentId) + 1 : remaining.length;
  const order = [...remaining.slice(0, insertAt), ...requested, ...remaining.slice(insertAt)];
  const next = AppState.playNextIds.filter(id => !requested.has(id));
  replacePlaybackQueue(order, playNext ? [...requested, ...next] : next);
  return requested.size;
}

// Prefer the successor at the removed slot, then the closest predecessor.
function dropQueueTrack(trackId) {
  const position = AppState.playbackQueueIds.indexOf(trackId);
  if (position < 0) return null;
  const available = trackPositions();
  const queue = AppState.playbackQueueIds.filter(id => id !== trackId && available.has(id));
  const successor = AppState.playbackQueueIds.slice(position + 1).find(id => id !== trackId && available.has(id));
  replacePlaybackQueue(queue, AppState.playNextIds);
  persist("queue");
  return { replacement: successor ?? queue.at(-1) };
}

function selectPlaybackMode(mode, announce = true) {
  if (!playbackModes.has(mode)) return false;
  if (mode !== AppState.playMode || mode === "shuffle") resetShuffle();
  AppState.playMode = mode;
  SettingsStore.set("medo.playMode", mode);
  AppEvents.emit("playback:mode", announce);
  return true;
}

function resetShuffle() {
  shuffleOrder.members.clear();
  shuffleOrder.remaining = [];
  shuffleOrder.history = [];
  shuffleOrder.cursor = -1;
}

function shuffleTrackIds(ids) {
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

function prepareShuffledQueue(ids, shuffleQueueOrder) {
  const order = shuffleTrackIds([...ids]);
  const first = order[0];
  replacePlaybackQueue(shuffleQueueOrder ? order : ids);
  selectPlaybackMode("shuffle", false);
  shuffleOrder.members = new Set(ids);
  shuffleOrder.history = [first];
  shuffleOrder.cursor = 0;
  shuffleOrder.remaining = order.slice(1).reverse();
  return first;
}

function nextShuffledId(ids, currentId, direction) {
  // Only membership changes start a new draw. Reordering the same queue preserves history.
  if (ids.length !== shuffleOrder.members.size || ids.some(id => !shuffleOrder.members.has(id))) {
    shuffleOrder.members = new Set(ids);
    shuffleOrder.history = shuffleOrder.members.has(currentId) ? [currentId] : [];
    shuffleOrder.cursor = shuffleOrder.history.length - 1;
    shuffleOrder.remaining = shuffleTrackIds(ids.filter(id => id !== currentId));
  }
  if (shuffleOrder.members.has(currentId) && shuffleOrder.history[shuffleOrder.cursor] !== currentId) {
    shuffleOrder.history.length = shuffleOrder.cursor + 1;
    shuffleOrder.history.push(currentId);
    shuffleOrder.cursor++;
    shuffleOrder.remaining = shuffleOrder.remaining.filter(id => id !== currentId);
  }
  if (direction < 0 && shuffleOrder.cursor > 0) {
    return shuffleOrder.history[--shuffleOrder.cursor];
  }
  const scheduled = direction > 0 && AppState.playNextIds.find(id => id !== currentId && shuffleOrder.members.has(id));
  if (!scheduled && direction > 0 && shuffleOrder.cursor < shuffleOrder.history.length - 1) {
    return shuffleOrder.history[++shuffleOrder.cursor];
  }
  if (!scheduled && !shuffleOrder.remaining.length) {
    shuffleOrder.remaining = shuffleTrackIds(ids.filter(id => id !== currentId));
    shuffleOrder.history = shuffleOrder.members.has(currentId) ? [currentId] : [];
    shuffleOrder.cursor = shuffleOrder.history.length - 1;
  }
  const nextId = scheduled || shuffleOrder.remaining.pop();
  if (scheduled) shuffleOrder.remaining = shuffleOrder.remaining.filter(id => id !== scheduled);
  shuffleOrder.history.length = shuffleOrder.cursor + 1;
  shuffleOrder.history.push(nextId);
  shuffleOrder.cursor++;
  return nextId;
}
