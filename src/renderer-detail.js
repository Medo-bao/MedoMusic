// Playback detail panel, artwork crossfade/atmosphere, cover-flight transitions, and queue drawer.
let playbackTransitionId = 0;

AppEvents.on("queue:removed", (trackId, replacement) => {
  const focused = document.activeElement?.closest("#detail-queue-list .queue-item")?.dataset.trackId === trackId;
  renderPlaybackDetail();
  if (focused) {
    const neighbor = document.querySelector(`#detail-queue-list .queue-item[data-track-id="${CSS.escape(replacement ?? "")}"]`);
    (neighbor || AppState.detailQueueToggle).focus({ preventScroll: true });
  }
});

const detailTravelDuration = 320;
let detailTransition = null;
let pendingDetailClose = null;
let coverFlight = null;
let detailCoverBlend = null;
const compactPlaybackDetail = window.matchMedia("(max-width: 1050px)");
let detailTrackVisible = true;
let wideDetailQueueVisible = true;
let detailQueueDrawerOpen = false;
let draggedQueueTrackId = null;
let detailQueueRenderFrame = null;
let refreshQueueWindow = null;
let pendingQueueEntry = null;
let detailQueueActiveTrackId = null;
let detailQueueActiveIndex = -1;
const detailQueueRows = new Map();
const rhythm = window.MedoAppearance.createRhythm();
const coverAtmosphere = window.MedoAppearance.create({
  getCurrentCover: () => AppState.tracks[AppState.currentIndex]?.cover || AppState.missingArt,
  missingArt: AppState.missingArt
});

// Idle prepainting belongs to the detail surface. The lyrics controller
// measures only its own text and never creates queue rows or cover layers.
AppEvents.on("lyrics:stored", prepareLyricLayout);

// Measure a newly loaded song during idle time, outside the cover transition.
// A skip, hidden window or an immediate open always wins over pending work.
let idleLyrics = null;
let detailPrepared = false;
let preparingDetailFor = null;

function markDetailPrepared() {
  detailPrepared = true;
  preparingDetailFor = null;
}

function cancelDetailPreparation() {
  cancelIdleCallback(idleLyrics);
  idleLyrics = null;
  preparingDetailFor = null;
}

// Chromium skips rasterization for opacity:0. A fully transparent filter lets
// each panel paint once while inert, with separate idle turns for the GPU.
function prepareDetailPaint(track) {
  const detail = document.querySelector("#playback-detail");
  const panels = ["lyrics", "queue", "artwork"];
  preparingDetailFor = track;
  const prepareNext = () => {
    if (preparingDetailFor !== track) return;
    if (detailPrepared || AppState.backgroundMode || document.hidden || AppState.currentView === "player" || detailTransition ||
        AppState.tracks[AppState.currentIndex] !== track || !detail.inert ||
        document.body.matches(".track-drag-active, .playlist-drag-active") ||
        document.querySelector("dialog[open]")) {
      preparingDetailFor = null;
      return;
    }
    detail.dataset.prepare = panels.shift();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      delete detail.dataset.prepare;
      if (preparingDetailFor !== track) return;
      if (panels.length) requestIdleCallback(prepareNext);
      else {
        detailPrepared = true;
        preparingDetailFor = null;
      }
    }));
  };
  // Start on the first idle frame. Waiting for the mini-cover animation to
  // finish puts all three cold paints on the user's first click.
  prepareNext();
}

function prepareLyricLayout(track) {
  if (AppState.tracks[AppState.currentIndex] !== track || AppState.currentView === "player" || AppState.backgroundMode) return;
  const lyrics = AppState.lyricsCache.get(track.id);
  if ((detailPrepared || preparingDetailFor === track) && (!lyrics?.lines?.length || AppState.renderedLyricsState?.[1] === lyrics)) return;
  cancelIdleCallback(idleLyrics);
  idleLyrics = requestIdleCallback(() => {
    idleLyrics = null;
    if (AppState.tracks[AppState.currentIndex] !== track || AppState.currentView === "player" || AppState.backgroundMode || detailTransition ||
        AppState.lyricsCache.get(track.id) !== lyrics || AppState.lyricInspectionActive) return;
    if (!detailPrepared && preparingDetailFor !== track) {
      renderDetailLabels(track);
      renderDetailQueue(track, true, null);
      prepareDetailPaint(track);
    }
    measureLyricLayout(track, lyrics);
  });
}

let playbackVisualFrame = null;
function syncPlaybackVisuals() {
  const active = AppState.currentView === "player" && !AppState.backgroundMode && playbackAdvancing();
  if (!active || !detailTrackVisible) rhythm.stop();
  if (active && playbackVisualFrame === null) playbackVisualFrame = requestAnimationFrame(drawPlaybackVisuals);
  if (!active && playbackVisualFrame !== null) {
    cancelAnimationFrame(playbackVisualFrame);
    playbackVisualFrame = null;
  }
}

function drawPlaybackVisuals(now) {
  playbackVisualFrame = null;
  if (AppState.currentView !== "player" || AppState.backgroundMode || !playbackAdvancing()) {
    rhythm.stop();
    return;
  }
  updateLyricsAtTime(true);
  if (detailTrackVisible) rhythm.draw(AppState.outputFadeGain, now);
  else rhythm.stop();
  playbackVisualFrame = requestAnimationFrame(drawPlaybackVisuals);
}

AppEvents.on("playback:clock", name => {
  syncPlaybackVisuals();
  if (name !== "pause" && name !== "emptied" && !AppState.pendingTrackPlayback) updateLyricsAtTime();
});

function updateMiniCoverState() {
  const button = document.querySelector("#open-playback-detail");
  const available = Boolean(AppState.tracks[AppState.currentIndex]);
  const expanded = AppState.currentView === "player";
  button.disabled = !available;
  button.setAttribute("aria-label", available ? (expanded ? "返回上一页" : "打开歌词页") : "请先选择歌曲");
  button.setAttribute("aria-expanded", String(expanded));
}

function updateNowPlaying(track) {
  updateMiniCoverState();
  const title = document.querySelector("#now-title");
  const artist = document.querySelector("#now-album");
  const artistName = track.artist || "未知艺术家";
  if (title.textContent !== track.title || artist.textContent !== artistName) {
    title.textContent = title.title = track.title;
    artist.textContent = artist.title = artistName;
    revealSurface(title.parentElement, { from: "translateY(7px)", duration: 230 });
  }
  const cover = document.querySelector("#mini-cover");
  const nextCover = track.cover || AppState.missingArt;
  if (cover.getAttribute("src") !== nextCover) {
    cover.src = nextCover;
    revealSurface(cover, { from: "scale(.93)", duration: 230 });
  }
  updateFavoriteButton();
  updateMediaSession(track);
  applyCoverTheme(nextCover);
  if (AppState.currentView === "player") renderPlaybackDetail();
  else prepareLyricLayout(track);
}

function detailFormat(track) {
  const parts = [track.format];
  if (track.bitsPerSample) parts.push(`${track.bitsPerSample}bit`);
  if (track.sampleRate) parts.push(`${(track.sampleRate / 1000).toFixed(1)}kHz`);
  if (track.bitrate) parts.push(`${Math.round(track.bitrate / 1000)}kbps`);
  return parts.filter(Boolean).join(" · ");
}

function finishDetailCoverBlend() {
  if (!detailCoverBlend) return;
  const { layer, incoming, outgoing } = detailCoverBlend;
  detailCoverBlend = null;
  incoming.cancel();
  outgoing.cancel();
  layer.remove();
}

// Capture the visible mix only when a second switch interrupts a cover fade.
function snapshotCoverBlend(image, blend) {
  const canvas = document.createElement("canvas");
  const size = Math.min(1024, Math.max(1, Math.ceil(image.clientWidth * window.devicePixelRatio)));
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.globalCompositeOperation = "lighter";
  for (const source of [image, blend.layer]) {
    const w = source.naturalWidth ?? source.width;
    const h = source.naturalHeight ?? source.height;
    if (!w || !h) continue;
    const ratio = AppState.coverFit === "contain" ? Math.min(size / w, size / h) : Math.max(size / w, size / h);
    const width = AppState.coverFit === "fill" ? size : w * ratio;
    const height = AppState.coverFit === "fill" ? size : h * ratio;
    const style = getComputedStyle(source);
    ctx.globalAlpha = Number(style.opacity);
    ctx.filter = style.filter;
    ctx.drawImage(source, (size - width) / 2, (size - height) / 2, width, height);
  }
  return canvas;
}

function changeDetailArtwork(image, resolved) {
  let layer = null;
  if (!coverFlight && !AppState.backgroundMode && AppState.currentView === "player" && detailTrackVisible && image.clientWidth) {
    if (detailCoverBlend) layer = snapshotCoverBlend(image, detailCoverBlend);
    if (!layer && image.complete && image.naturalWidth) layer = image.cloneNode(false);
  }
  finishDetailCoverBlend();
  image.src = resolved;
  if (!layer) return;
  layer.removeAttribute("id");
  layer.className = "outgoing-cover";
  layer.setAttribute("aria-hidden", "true");
  image.after(layer);
  const timing = { duration: 255, easing: "cubic-bezier(.32,.08,.2,1)", fill: "both" };
  const incoming = image.animate([{ opacity: 0 }, { opacity: 1 }], timing);
  const outgoing = layer.animate([{ opacity: 1 }, { opacity: 0 }], timing);
  detailCoverBlend = { layer, incoming, outgoing };
  outgoing.finished.then(() => {
    if (detailCoverBlend?.outgoing === outgoing) finishDetailCoverBlend();
  }).catch(() => {});
}

async function applyCoverTheme(cover) {
  const available = await coverAtmosphere.setCover(cover);
  if ((AppState.tracks[AppState.currentIndex]?.cover || AppState.missingArt) !== cover) return;
  const resolved = available ? cover : AppState.missingArt;
  if (coverFlight && coverFlight.artwork.getAttribute("src") !== resolved) {
    coverFlight.artwork.src = resolved;
  }
  const detail = document.getElementById("detail-cover");
  const mini = document.querySelector("#mini-cover");
  if (detail.getAttribute("src") !== resolved) changeDetailArtwork(detail, resolved);
  if (mini.getAttribute("src") !== resolved) mini.src = resolved;
}

function attachQueueDrag(button, trackId) {
  bindListDrag(button, {
    kind: "queue", scroller: "#detail-queue-list", row: ".queue-item", speed: 2880,
    // The queue inserts at the original target index after removal.
    marker: target => Number(target.dataset.index) > Number(button.dataset.index) ? "drag-after" : "drag-over",
    begin() {
      draggedQueueTrackId = trackId;
      const preview = button.cloneNode(true);
      preview.className = "queue-drag-preview";
      preview.style.removeProperty("top");
      preview.inert = true;
      navigator.vibrate?.(20);
      return preview;
    },
    end(target) {
      draggedQueueTrackId = null;
      if (target) moveQueueTrack(trackId, target.dataset.trackId);
      renderPlaybackDetail();
    }
  });
}

function renderDetailTitle(title) {
  const heading = document.querySelector("#detail-title");
  const edition = document.querySelector("#detail-edition");
  // Estimate the two-line heading budget without forcing a layout on every queue update.
  const isLong = text => text.replace(/[^\x00-\xff]/gu, "xx").length > 26;
  const suffix = isLong(title) && title.match(/（[^（）]+）$|\([^()]+\)$|【[^【】]+】$|\[[^\[\]]+\]$/u);
  const main = suffix?.index ? title.slice(0, suffix.index).trimEnd() : title;
  if (heading.title === title && heading.textContent === main) return;
  heading.textContent = main;
  heading.title = title;
  heading.classList.toggle("long-title", isLong(main));
  edition.hidden = main === title;
  edition.textContent = edition.title = edition.hidden ? "" : suffix[0];
}

function renderDetailLabels(track) {
  renderDetailTitle(track.title || "未知歌曲");
  const artistLabel = document.querySelector("#detail-artist");
  const albumLabel = document.querySelector("#detail-album");
  const formatLabel = document.querySelector("#detail-format");
  for (const [label, text] of [[artistLabel, track.artist || "未知艺术家"],
    [albumLabel, track.album || "未知专辑"], [formatLabel, detailFormat(track)]]) {
    if (label.textContent !== text) label.textContent = label.title = text;
  }
}

function renderPlaybackDetail(focusQueueId = null, entering = false) {
  cancelAnimationFrame(pendingQueueEntry);
  pendingQueueEntry = null;
  updatePlaylistSaveControls();
  const track = AppState.tracks[AppState.currentIndex];
  if (!track) return;
  [
    document.querySelector("#lyric-translation-toggle"),
    document.querySelector("#toggle-detail-track"),
    document.querySelector("#toggle-detail-queue")
  ].forEach((button) => {
    button.style.removeProperty("opacity");
    button.style.removeProperty("transform");
    button.style.removeProperty("visibility");
  });
  document.querySelector("#toggle-detail-track").hidden = false;
  document.querySelector("#toggle-detail-queue").hidden = false;
  const cover = track.cover || AppState.missingArt;
  applyCoverTheme(cover);
  renderDetailLabels(track);
  markDetailPrepared();
  const trackChanged = detailQueueActiveTrackId !== track.id;
  if (trackChanged && detailQueueActiveTrackId && !entering && !detailTransition) {
    revealSurface(document.querySelector("#detail-title"), { from: "translateY(8px)", duration: 220 });
    revealSurface(document.querySelector(".detail-credits"), { from: "translateY(6px)", delay: 20, duration: 220 });
  }
  renderLyrics(track);
  ensureLyrics(track);

  // The queue is transparent during the first part of the cover flight.
  // Let the cover paint first, then index the queue before its reveal.
  if (entering && !AppState.backgroundMode && !detailTransition && focusQueueId === null) {
    const transitionId = playbackTransitionId;
    pendingQueueEntry = requestAnimationFrame(() => {
      pendingQueueEntry = requestAnimationFrame(() => {
        pendingQueueEntry = null;
        if (AppState.currentView === "player" && transitionId === playbackTransitionId && track === AppState.tracks[AppState.currentIndex]) {
          renderDetailQueue(track, trackChanged, null);
        }
      });
    });
  } else {
    renderDetailQueue(track, trackChanged, focusQueueId);
  }
}

const queueList = document.querySelector("#detail-queue-list");
function scheduleQueueWindow() {
  if (detailQueueRenderFrame !== null || !refreshQueueWindow || AppState.currentView !== "player") return;
  detailQueueRenderFrame = requestAnimationFrame(() => {
    detailQueueRenderFrame = null;
    refreshQueueWindow();
  });
}
queueList.addEventListener("scroll", scheduleQueueWindow, { passive: true });
new ResizeObserver(scheduleQueueWindow).observe(queueList);

function renderDetailQueue(track, trackChanged, focusQueueId) {
  const queue = AppState.playbackQueueIds.map(trackById).filter(Boolean);
  const queueCount = document.querySelector("#detail-queue-count");
  if (queueCount.title !== `${queue.length} 首歌曲`) {
    queueCount.title = `${queue.length} 首歌曲`;
    queueCount.innerHTML = `${queue.length}<span> 首歌曲</span>`;
  }
  const container = queueList;
  const heading = document.querySelector("#detail-queue-heading");
  const locate = document.querySelector("#queue-locate");
  locate.title = `定位当前歌曲 · ${track.title}`;
  locate.setAttribute("aria-label", locate.title);
  cancelAnimationFrame(detailQueueRenderFrame);
  detailQueueRenderFrame = null;
  const queueRowHeight = 64;
  const queueWindowChunk = 3;
  const queueCanvas = /** @type {HTMLElement} */ (container.firstElementChild);
  queueCanvas.style.height = `${queue.length * queueRowHeight}px`;
  queueCanvas.style.setProperty("--queue-digits", String(String(queue.length).length));
  const activeQueueIndex = queue.findIndex((item) => item.id === track.id);
  const rowTop = activeQueueIndex * queueRowHeight;
  const padding = parseFloat(getComputedStyle(container).paddingBlockStart);
  const queueHeight = () => Math.max(0, container.clientHeight - padding * 2);
  let windowStart = -1, windowEnd = -1;
  const renderQueueWindow = ({ refresh = false, focusIndex = -1 } = {}) => {
    const height = queueHeight();
    if (focusIndex >= 0) {
      const top = focusIndex * queueRowHeight;
      if (top < container.scrollTop) container.scrollTop = top;
      else if (top + queueRowHeight > container.scrollTop + height) container.scrollTop = top + queueRowHeight - height;
    }
    const scrollTop = container.scrollTop;
    const direction = activeQueueIndex < 0 || !height ? "" : rowTop + queueRowHeight <= scrollTop ? "above" :
      rowTop >= scrollTop + height ? "below" : "";
    if (locate.dataset.direction !== direction) {
      locate.dataset.direction = direction;
      locate.hidden = !direction;
      heading.hidden = Boolean(direction);
    }
    // Keep the viewport covered even at the last pixel before a chunk swap.
    const queueWindowSize = Math.max(20, Math.ceil(height / queueRowHeight) + queueWindowChunk * 3);
    const requestedStart = (Math.floor(scrollTop / (queueRowHeight * queueWindowChunk)) - 1) * queueWindowChunk;
    const start = Math.max(0, Math.min(requestedStart, queue.length - queueWindowSize));
    const end = Math.min(queue.length, start + queueWindowSize);
    if (!refresh && windowStart === start && windowEnd === end && (focusIndex < 0 || detailQueueRows.size <= queueWindowSize)) {
      if (focusIndex >= 0) detailQueueRows.get(focusIndex)?.focus({ preventScroll: true });
      return;
    }
    windowStart = start;
    windowEnd = end;
    for (const [index, button] of detailQueueRows) {
      if (button.dataset.trackId === queue[index]?.id &&
          ((index >= start && index < end) || button.dataset.trackId === draggedQueueTrackId ||
            (focusIndex < 0 && (button.contains(document.activeElement) || button.matches(":active"))))) continue;
      button.remove();
      detailQueueRows.delete(index);
    }
    queue.slice(start, end).forEach((item, offset) => {
      const index = start + offset;
      let button = detailQueueRows.get(index);
      if (!button) {
        button = document.createElement("button");
        button.className = "queue-item";
        button.dataset.trackId = item.id;
        button.dataset.index = index;
        button.setAttribute("aria-keyshortcuts", "Shift+F10");
        button.style.top = `${index * queueRowHeight}px`;
        button.innerHTML = '<span class="queue-index"></span><span class="queue-copy"><strong></strong><small></small></span>';
        button.querySelector(".queue-index").textContent = index + 1;
        button.addEventListener("click", () => playTrack(trackIndexById(item.id), true));
        button.addEventListener("contextmenu", event => {
          event.preventDefault();
          if (!draggedQueueTrackId && event.pointerType !== "touch") showTrackContextMenu(item.id, event, renderPlaybackDetail);
        });
        button.addEventListener("keydown", (event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            if (!draggedQueueTrackId) showTrackContextMenu(item.id, event, renderPlaybackDetail);
          }
        });
        attachQueueDrag(button, item.id);
        const next = Math.min(...[...detailQueueRows.keys()].filter(key => key > index));
        queueCanvas.insertBefore(button, detailQueueRows.get(next) || null);
        detailQueueRows.set(index, button);
      }
      const title = button.querySelector("strong");
      const artist = button.querySelector("small");
      if (title.textContent !== item.title) title.textContent = item.title;
      if (artist.textContent !== (item.artist || "未知艺术家")) artist.textContent = item.artist || "未知艺术家";
      button.title = `${item.title} · ${artist.textContent}`;
    });
    for (const button of detailQueueRows.values()) {
      const active = button.dataset.trackId === track.id;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
    if (focusIndex >= 0) detailQueueRows.get(focusIndex)?.focus({ preventScroll: true });
  };
  const oldTop = detailQueueActiveIndex * queueRowHeight;
  const viewport = queueHeight();
  const canSlide = trackChanged && !detailTransition && isDetailQueueVisible() && !AppState.backgroundMode && detailQueueActiveIndex >= 0 &&
    oldTop + queueRowHeight > container.scrollTop && oldTop < container.scrollTop + viewport &&
    Math.abs(activeQueueIndex - detailQueueActiveIndex) <= 3;
  if (detailQueueActiveIndex !== activeQueueIndex) {
    queueCanvas.classList.toggle("moving-current", canSlide && activeQueueIndex >= 0);
    queueCanvas.classList.toggle("has-current", activeQueueIndex >= 0);
    queueCanvas.style.setProperty("--queue-current-y", `${Math.max(0, rowTop)}px`);
    detailQueueActiveIndex = activeQueueIndex;
  }
  detailQueueActiveTrackId = track.id;
  if (trackChanged && activeQueueIndex >= 0 && (rowTop < container.scrollTop || rowTop + queueRowHeight > container.scrollTop + viewport)) {
    container.scrollTo({ top: rowTop - (viewport - queueRowHeight) / 2, behavior: canSlide ? "smooth" : "instant" });
  }
  refreshQueueWindow = renderQueueWindow;
  renderQueueWindow({ refresh: true, focusIndex: focusQueueId === null ? -1 : queue.findIndex(item => item.id === focusQueueId) });
  locate.onclick = () => {
    if (activeQueueIndex < 0) return;
    container.scrollTop = rowTop - (queueHeight() - queueRowHeight) / 2;
    renderQueueWindow({ focusIndex: activeQueueIndex });
    const current = detailQueueRows.get(activeQueueIndex);
    if (current) revealSurface(current.querySelector(".queue-copy"), { from: "translateX(-5px)", duration: 190 });
  };
  container.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest(".queue-item");
    if (!button || draggedQueueTrackId) return;
    const index = Number(button.dataset.index);
    const page = Math.max(1, Math.floor(queueHeight() / queueRowHeight) - 1);
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, PageUp: index - page,
      PageDown: index + page, Home: 0, End: queue.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    renderQueueWindow({ focusIndex: Math.max(0, Math.min(queue.length - 1, next)) });
  };
}

function stopCoverFlight() {
  if (!coverFlight) return;
  const { surface, animation, frame, pulse } = coverFlight;
  coverFlight = null;
  animation.cancel();
  frame.prepend(pulse);
  surface.remove();
  document.body.classList.remove("cover-in-transit");
}

function directDetailMotion(animation, entering, fresh = false) {
  const duration = animation.effect.getTiming().duration;
  const rate = entering ? 1 : -1.28;
  if (fresh) {
    animation.playbackRate = rate;
    animation.currentTime = entering ? 0 : duration;
  }
  const atTarget = entering ? animation.currentTime >= duration : animation.currentTime <= 0;
  if (atTarget) {
    animation.playbackRate = rate;
    animation.finish();
  } else {
    animation.updatePlaybackRate(rate);
    animation.play();
  }
}

function playCoverFlight(flight, entering, fresh = false) {
  flight.entering = entering;
  directDetailMotion(flight.animation, entering, fresh);
  flight.animation.finished.then(() => {
    if (coverFlight === flight && flight.entering === entering && flight.animation.playState === "finished") stopCoverFlight();
  }).catch(() => {});
}

function animateDetailCover(entering, miniStart) {
  const mini = document.querySelector("#mini-cover");
  const detail = document.querySelector("#detail-cover");
  const frame = detail.closest(".detail-cover-frame");
  const small = miniStart || mini.getBoundingClientRect();
  const large = frame.getBoundingClientRect();
  const end = entering ? large : small;
  if (AppState.backgroundMode || !detailTrackVisible || getComputedStyle(detail).visibility === "hidden" ||
      !small.width || !small.height || !large.width || !large.height) {
    stopCoverFlight();
    return;
  }
  const surface = coverFlight?.surface || document.createElement("div");
  const artwork = coverFlight?.artwork || new Image();
  const pulse = coverFlight?.pulse || frame.querySelector(".detail-pulse");
  let near = small, far = large, duration = detailTravelDuration;
  if (coverFlight) {
    const previousEnd = entering ? coverFlight.far : coverFlight.near;
    if (["left", "top", "width", "height"].every(key => Math.abs(previousEnd[key] - end[key]) < .5)) {
      if (coverFlight.entering !== entering) {
        playCoverFlight(coverFlight, entering);
      }
      return;
    }
    // A hover, panel toggle or resize can move the destination during the flight.
    const live = surface.getBoundingClientRect();
    if (entering) near = live;
    else far = live;
    const full = Math.hypot(large.x - small.x, large.y - small.y, large.width - small.width);
    const remaining = Math.hypot(live.x - end.x, live.y - end.y, live.width - end.width);
    duration = Math.max(70, Math.round(duration * Math.sqrt(Math.min(1, remaining / Math.max(1, full)))));
    coverFlight.animation.cancel();
  } else {
    surface.className = "detail-cover-frame detail-cover-flight";
    surface.setAttribute("aria-hidden", "true");
    const face = document.createElement("div");
    face.className = "detail-cover-face";
    artwork.alt = "";
    artwork.src = mini.currentSrc || mini.src;
    face.append(artwork);
    // Carry the live audio glow with the artwork so it cannot pop in on landing.
    surface.append(pulse, face);
    if (!entering && detailCoverBlend) {
      const mix = snapshotCoverBlend(detail, detailCoverBlend);
      finishDetailCoverBlend();
      if (mix) {
        face.append(mix);
        mix.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 155, fill: "forwards" }).finished.then(() => mix.remove()).catch(() => {});
      }
    }
    document.body.append(surface);
    // Both halos start in the same paint on entry. Only a departing cover
    // needs to adopt the phase of a halo that is already running.
    if (!entering) {
      const frameHalo = frame.getAnimations({ subtree: true }).find(animation => animation instanceof CSSAnimation && animation.animationName === "cover-halo-breathe");
      const flightHalo = surface.getAnimations({ subtree: true }).find(animation => animation.animationName === "cover-halo-breathe");
      if (flightHalo && Number.isFinite(frameHalo?.currentTime)) flightHalo.currentTime = frameHalo.currentTime;
    }
  }
  Object.assign(surface.style, {
    left: `${far.left}px`, top: `${far.top}px`, width: `${far.width}px`, height: `${far.height}px`
  });
  document.body.classList.add("cover-in-transit");
  const animation = surface.animate(coverTravelFrames(near, far), {
    duration, fill: "both", easing: entering ? "cubic-bezier(.28,.68,.22,1)" : "cubic-bezier(.72,0,.67,.28)"
  });
  coverFlight = { near, far, surface, artwork, frame, pulse, animation, entering };
  playCoverFlight(coverFlight, entering, true);
}

function cancelDetailTransition() {
  if (!detailTransition) return;
  const animations = detailTransition;
  detailTransition = null;
  animations.forEach(animation => animation.cancel());
  document.body.classList.remove("detail-switching");
}

function animateDetailUnderlay(timing) {
  const main = document.querySelector("main");
  const sidebar = document.querySelector(".sidebar");
  if (!document.documentElement.hasAttribute("data-liquid-glass")) {
    return [
      main.animate([{ opacity: 1, transform: "none" }, { opacity: 0, offset: .44 },
        { opacity: 0, transform: "translateY(-9px) scale(.986)" }], timing),
      sidebar.animate([{ opacity: 1, transform: "none" }, { opacity: 0, offset: .42 },
        { opacity: 0, transform: "translateX(-18px)" }], timing)
    ];
  }

  // Fading main or the whole sidebar isolates every descendant backdrop.
  // Fade each pane with its contents on the same reversible cover timeline.
  const panels = [
    ...sidebar.querySelectorAll(":scope > :not(.sidebar-resizer, .nav-motion-trail)"),
    ...main.querySelectorAll(".page-header, .playlist-hero, .selection-actions")
  ];
  if (main.classList.contains("settings-open")) {
    panels.push(...main.querySelectorAll(".settings-index, .settings-group"));
  } else {
    panels.push(...main.querySelectorAll(".pivots, .library-tools, .liquid-sheet, #compact-track-heading, #track-list, #empty-state"));
  }
  const fade = [{ opacity: 1 }, { opacity: .7, offset: .18 }, { opacity: 0, offset: .44 }, { opacity: 0 }];
  const animations = panels.filter(panel => !panel.hasAttribute("hidden") && !panel.classList.contains("hidden"))
    .map(panel => panel.animate(fade, timing));
  if (!main.classList.contains("selection-mode")) {
    animations.push(main.animate([{ transform: "none" }, { transform: "translateY(-10px)" }], timing));
  }
  animations.push(sidebar.animate([{ transform: "none" }, { transform: "translateX(-14px)" }], timing));
  return animations;
}

function animatePlaybackDetail(entering, miniStart) {
  if (AppState.backgroundMode) {
    cancelDetailTransition();
    stopCoverFlight();
    return Promise.resolve();
  }
  animateDetailCover(entering, miniStart);
  const fresh = !detailTransition;
  if (fresh) {
    /** @type {KeyframeAnimationOptions} */
    const timing = { id: "detail-page-switch", duration: detailTravelDuration, fill: "both",
      easing: entering ? "cubic-bezier(.32,.65,.28,1)" : "cubic-bezier(.7,0,.68,.35)" };
    /** @type {Keyframe[]} */
    const fade = [{ opacity: 0 }, { opacity: .3, offset: .27 }, { opacity: 1 }];
    const animate = (selector, frames = fade) => document.querySelector(selector).animate(frames, timing);
    // Keep the text handoff on the reversible cover timeline, including a mid-flight reversal.
    const reveal = (offset, start, end) => [
      { opacity: 0, ...start }, { opacity: 0, offset }, { opacity: 1, ...end }
    ];
    detailTransition = [
      animate(".lyrics-stage", reveal(.44)),
      animate("#detail-backdrop"),
      animate(".detail-atmosphere"),
      ...animateDetailUnderlay(timing),
      animate("#detail-title", reveal(.44, { transform: "translateY(16px)" }, { transform: "none" })),
      animate(".detail-credits", reveal(.50, { translate: "0 12px" }, { translate: "none" })),
      // Leave clearance above the pinned status even on the first frame.
      animate(".lyrics-viewport", [{ transform: "translateY(8px)" }, { transform: "none" }])
    ];
    if (detailTrackVisible && !coverFlight) detailTransition.push(animate(".detail-track .detail-cover-frame"));
    if (isDetailQueueVisible()) {
      const queueFrames = compactPlaybackDetail.matches
        ? reveal(.52) : reveal(.52, { translate: "16px 0" }, { translate: "none" });
      detailTransition.push(animate(".detail-queue", queueFrames));
    }
    for (const button of document.querySelectorAll(".player-right .detail-panel-toggle, #lyric-translation-toggle:not([hidden])")) {
      detailTransition.push(button.animate([{ opacity: 0, translate: "0 5px" }, { opacity: 1, translate: "none" }], timing));
    }
  }
  const animations = detailTransition;
  const transitionId = playbackTransitionId;
  animations.forEach(animation => directDetailMotion(animation, entering, fresh));
  return animations[0].finished.catch(() => {}).then(() => {
    if (transitionId === playbackTransitionId && detailTransition === animations) cancelDetailTransition();
  });
}

function openPlaybackDetail() {
  if (!AppState.tracks[AppState.currentIndex]) return;
  if (AppState.currentView === "player") return;
  cancelDetailPreparation();
  delete document.querySelector("#playback-detail").dataset.prepare;
  ++playbackTransitionId;
  pendingDetailClose = null;
  pageMotion.stop();
  closePageMenus();
  const miniStart = document.querySelector("#mini-cover").getBoundingClientRect();
  setPlayerView(true);
  suspendLyricPresentation();
  document.querySelector("main").classList.remove("playback-detail-closing");
  document.body.classList.remove("playback-detail-exiting");
  if (document.activeElement?.closest("main,.sidebar")) {
    document.querySelector("#open-playback-detail").focus({ preventScroll: true });
  }
  // Keep the outgoing page visible throughout layout and the shared cover flight.
  if (!AppState.backgroundMode) document.body.classList.add("detail-switching");
  AppEvents.emit("detail:visibility", true);
  // Resolve the cached rows at the current playback time during the initial
  // layout. Only the stage fades in, even after several lines elapsed offscreen.
  if (!detailTransition) lyricsLines.classList.add("positioning");
  try {
    renderPlaybackDetail(null, true);
    animatePlaybackDetail(true, miniStart);
  } finally {
    lyricsLines.classList.remove("positioning");
  }
}

function closePlaybackDetail() {
  if (AppState.currentView !== "player") return pendingDetailClose || Promise.resolve();
  cancelAnimationFrame(pendingQueueEntry);
  pendingQueueEntry = null;
  closePageMenus();
  const transitionId = ++playbackTransitionId;
  const main = document.querySelector("main");
  main.classList.add("playback-detail-closing");
  if (document.activeElement?.closest("#playback-detail,.detail-panel-toggle,#lyric-translation-toggle,#back-button")) {
    document.querySelector("#open-playback-detail").focus({ preventScroll: true });
  }
  setPlayerView(false);
  document.body.classList.add("playback-detail-exiting");
  if (!AppState.backgroundMode) document.body.classList.add("detail-switching");
  AppEvents.emit("catalog:changed", "return-from-player");
  pendingDetailClose = animatePlaybackDetail(false).then(() => {
    if (transitionId !== playbackTransitionId) return;
    pendingDetailClose = null;
    main.classList.remove("playback-detail-closing");
    document.body.classList.remove("playback-detail-exiting");
    AppEvents.emit("detail:visibility", false);
    persist("playback");
  });
  return pendingDetailClose;
}

function updateDetailPanelVisibility(button, visible, hiddenClass) {
  // Keep the same line in view as a narrower column wraps preceding lyrics.
  const canReflow = AppState.currentView === "player" && document.body.classList.contains(hiddenClass) === visible;
  preserveLyricAnchorDuringReflow(canReflow, () => {
    document.body.classList.toggle(hiddenClass, !visible);
    button.classList.toggle("active", visible);
    button.setAttribute("aria-pressed", String(visible));
  });
}

function finishDetailPanelMotion(surfaces) {
  for (const element of surfaces) {
    element.getAnimations().filter(animation => animation.id === "detail-panel-toggle").forEach(animation => animation.cancel());
    element.style.removeProperty("width");
  }
}

function animateDetailPanelToggle(button, visible, hiddenClass) {
  const surfaces = [...document.querySelector(".detail-layout").children]
    .filter(element => element instanceof HTMLElement)
    .filter(element => !compactPlaybackDetail.matches || element !== detailQueuePanel);
  const before = new Map();
  for (const element of surfaces) {
    const style = getComputedStyle(element);
    before.set(element, {
      rect: element.getBoundingClientRect(), width: element.offsetWidth,
      opacity: Number(style.opacity), visible: style.visibility !== "hidden"
    });
  }
  finishDetailPanelMotion(surfaces);
  updateDetailPanelVisibility(button, visible, hiddenClass);
  if (!detailTrackVisible) stopCoverFlight();
  if (AppState.backgroundMode) return;
  animatePlayerToolButton(button);
  const leaving = new Set(surfaces.filter(element => getComputedStyle(element).visibility === "hidden" && before.get(element).visible));
  for (const element of leaving) element.style.width = `${before.get(element).width}px`;
  if (coverFlight) animateDetailCover(AppState.currentView === "player");
  // Read the final layout once before animating any of the three panels.
  const targets = surfaces.filter(element => leaving.has(element) || getComputedStyle(element).visibility !== "hidden")
    .map(element => ({ element, after: element.getBoundingClientRect() }));
  targets.forEach(({ element, after }) => {
    const previous = before.get(element);
    const outgoing = leaving.has(element);
    const direction = element.classList.contains("detail-track") ? -1 : 1;
    const centered = element.classList.contains("lyrics-stage");
    const deltaX = previous.visible
      ? previous.rect.left - after.left + (centered ? (previous.rect.width - after.width) / 2 : 0)
      : direction * 22;
    const deltaY = previous.visible ? previous.rect.top - after.top : 0;
    if (!outgoing && previous.opacity === 1 && Math.abs(deltaX) < .5 && Math.abs(deltaY) < .5) return;
    const animation = element.animate([
      { transform: `translate(${deltaX}px, ${deltaY}px)`,
        opacity: previous.opacity, visibility: "visible" },
      { transform: outgoing ? `translate(${deltaX + direction * 22}px, ${deltaY}px)` : "none",
        opacity: outgoing ? 0 : 1, visibility: "visible" }
    ], { id: "detail-panel-toggle", duration: outgoing ? 165 : 235, easing: "cubic-bezier(.32,.72,0,1)" });
    animation.finished.then(() => {
      if (outgoing) element.style.removeProperty("width");
    }).catch(() => {});
  });
}

document.querySelector("#toggle-detail-track").addEventListener("click", () => {
  detailTrackVisible = !detailTrackVisible;
  const button = document.querySelector("#toggle-detail-track");
  animateDetailPanelToggle(button, detailTrackVisible, "detail-track-hidden");
});
const detailQueuePanel = document.querySelector("#detail-queue");
const closeDetailQueueButton = document.querySelector("#close-detail-queue");

function isDetailQueueVisible() {
  return compactPlaybackDetail.matches ? detailQueueDrawerOpen : wideDetailQueueVisible;
}

function syncDetailQueue(animate = false) {
  const visible = isDetailQueueVisible();
  const compact = compactPlaybackDetail.matches;
  const focused = document.activeElement;
  if ((!visible && detailQueuePanel.contains(focused)) || (!compact && focused === closeDetailQueueButton)) {
    AppState.detailQueueToggle.focus({ preventScroll: true });
  }
  closeDetailQueueButton.hidden = !compact;
  if (animate && !compact) {
    animateDetailPanelToggle(AppState.detailQueueToggle, visible, "detail-queue-hidden");
  } else {
    updateDetailPanelVisibility(AppState.detailQueueToggle, visible, "detail-queue-hidden");
    if (animate) animatePlayerToolButton(AppState.detailQueueToggle);
  }
  detailQueuePanel.inert = !visible;
  AppState.detailQueueToggle.setAttribute("aria-expanded", String(visible));
}

function closeDetailQueueDrawer() {
  detailQueueDrawerOpen = false;
  syncDetailQueue();
}

AppState.detailQueueToggle.addEventListener("click", (event) => {
  if (compactPlaybackDetail.matches) detailQueueDrawerOpen = !detailQueueDrawerOpen;
  else wideDetailQueueVisible = !wideDetailQueueVisible;
  syncDetailQueue(true);
  if (compactPlaybackDetail.matches && detailQueueDrawerOpen && event.detail === 0) {
    closeDetailQueueButton.focus({ preventScroll: true });
  }
});
closeDetailQueueButton.addEventListener("click", closeDetailQueueDrawer);
compactPlaybackDetail.addEventListener("change", () => {
  finishDetailPanelMotion(document.querySelector(".detail-layout").children);
  syncDetailQueue();
});

function cancelDetailVisuals() {
  cancelDetailTransition();
  stopCoverFlight();
  finishDetailCoverBlend();
}

function finishDetailAtmosphere() {
  coverAtmosphere.finish();
}

function setHeroAtmosphere(cover) {
  coverAtmosphere.setHero(cover);
}

function getPendingDetailClose() {
  return pendingDetailClose;
}

function isCompactPlaybackDetail() {
  return compactPlaybackDetail.matches;
}

function isDetailQueueDrawerOpen() {
  return detailQueueDrawerOpen;
}

function pauseDetailMotionForBackground() {
  stopCoverFlight();
  finishDetailCoverBlend();
  clearLyricTrails();
  detailTransition?.forEach(animation => animation.finish());
  coverAtmosphere.finish();
}

function handleDetailResize() {
  if (coverFlight) animateDetailCover(AppState.currentView === "player");
}
