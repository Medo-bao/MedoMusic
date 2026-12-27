// Playback detail panel, artwork crossfade/atmosphere, cover-flight transitions, and queue drawer.
const surfaceAnimations = new WeakMap();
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
let suppressQueueClickUntil = 0;
let detailQueueRenderFrame = null;
let pendingQueueEntry = null;
let detailQueueActiveTrackId = null;
let detailQueueActiveIndex = -1;
const detailQueueRows = new Map();
const rhythm = window.MedoAppearance.createRhythm();
const coverAtmosphere = window.MedoAppearance.create({
  getCurrentCover: () => AppState.tracks[AppState.currentIndex]?.cover || AppState.missingArt,
  missingArt: AppState.missingArt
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
    const ratio = coverFit === "contain" ? Math.min(size / w, size / h) : Math.max(size / w, size / h);
    const width = coverFit === "fill" ? size : w * ratio;
    const height = coverFit === "fill" ? size : h * ratio;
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
  const mini = document.getElementById("mini-cover");
  if (detail.getAttribute("src") !== resolved) changeDetailArtwork(detail, resolved);
  if (mini.getAttribute("src") !== resolved) mini.src = resolved;
}

function attachQueueDrag(button, trackId) {
  let longPressTimer = null;
  let pointerId = null;
  let motion = null;

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || pointerId !== null) return;
    pointerId = event.pointerId;
    longPressTimer = setTimeout(() => {
      if (!button.isConnected || pointerId === null || !button.matches(":active")) return;
      draggedQueueTrackId = trackId;
      button.classList.add("drag-ready");
      button.setPointerCapture(pointerId);
      const preview = button.cloneNode(true);
      preview.className = "queue-drag-preview";
      // The virtual row's absolute offset must not move the pointer preview.
      preview.style.removeProperty("top");
      preview.inert = true;
      motion = followListDrag(button, preview, event.clientX, event.clientY, {
        scroller: "#detail-queue-list", row: ".queue-item", speed: 2880,
        // The queue inserts at the original target index after removal.
        marker: target => Number(target.dataset.index) > Number(button.dataset.index) ? "drag-after" : "drag-over"
      });
      document.body.classList.add("queue-drag-active");
      navigator.vibrate?.(20);
    }, 320);
  });
  button.addEventListener("pointermove", (event) => {
    if (draggedQueueTrackId !== trackId || event.pointerId !== pointerId) return;
    event.preventDefault();
    button.classList.add("dragging");
    motion?.move(event);
  });
  button.addEventListener("pointerleave", () => {
    if (!motion) { clearTimeout(longPressTimer); pointerId = null; }
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
    button.addEventListener(eventName, (event) => {
      if (event.pointerId !== pointerId) return;
      pointerId = null;
      clearTimeout(longPressTimer);
      if (motion) {
        const dropTargetId = motion.finish(event)?.dataset.trackId;
        motion = null;
        suppressQueueClickUntil = Date.now() + 350;
        if (eventName === "pointerup" && dropTargetId && dropTargetId !== trackId) {
          const from = AppState.playbackQueueIds.indexOf(trackId);
          const to = AppState.playbackQueueIds.indexOf(dropTargetId);
          if (from >= 0 && to >= 0) {
            AppState.playbackQueueIds.splice(from, 1);
            AppState.playbackQueueIds.splice(to, 0, trackId);
            persist(["queue", "playback"]);
          }
        }
        draggedQueueTrackId = null;
        button.classList.remove("dragging", "drag-ready");
        document.body.classList.remove("queue-drag-active");
        renderPlaybackDetail();
      }
    });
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

function renderDetailQueue(track, trackChanged, focusQueueId) {
  const tracksById = new Map(AppState.tracks.map((item) => [item.id, item]));
  const queue = AppState.playbackQueueIds.map((id) => tracksById.get(id)).filter(Boolean);
  const queueCount = document.querySelector("#detail-queue-count");
  if (queueCount.title !== `${queue.length} 首歌曲`) {
    queueCount.title = `${queue.length} 首歌曲`;
    queueCount.innerHTML = `${queue.length}<span> 首歌曲</span>`;
  }
  const container = document.querySelector("#detail-queue-list");
  cancelAnimationFrame(detailQueueRenderFrame);
  detailQueueRenderFrame = null;
  const queueRowHeight = 64;
  const queueWindowSize = 20;
  const queueWindowChunk = 5;
  const queueCanvas = container.firstElementChild;
  queueCanvas.style.height = `${queue.length * queueRowHeight}px`;
  queueCanvas.style.setProperty("--queue-digits", String(queue.length).length);
  const queueHeight = () => container.clientHeight - parseFloat(getComputedStyle(container).paddingBlockStart) * 2;
  const renderQueueWindow = ({ refresh = false, focusIndex = -1 } = {}) => {
    if (focusIndex >= 0) {
      const top = focusIndex * queueRowHeight;
      const height = queueHeight();
      if (top < container.scrollTop) container.scrollTop = top;
      else if (top + queueRowHeight > container.scrollTop + height) container.scrollTop = top + queueRowHeight - height;
    }
    const requestedStart = Math.floor((Math.floor(container.scrollTop / queueRowHeight) - queueWindowChunk) / queueWindowChunk) * queueWindowChunk;
    const start = Math.max(0, Math.min(requestedStart, Math.max(0, queue.length - queueWindowSize)));
    if (!refresh && Number(container.dataset.windowStart) === start && (focusIndex < 0 || detailQueueRows.size <= queueWindowSize)) {
      if (focusIndex >= 0) detailQueueRows.get(focusIndex)?.focus({ preventScroll: true });
      return;
    }
    container.dataset.windowStart = String(start);
    for (const [index, button] of detailQueueRows) {
      if (button.dataset.trackId === queue[index]?.id &&
          ((index >= start && index < start + queueWindowSize) || button.dataset.trackId === draggedQueueTrackId ||
            (focusIndex < 0 && (button.contains(document.activeElement) || button.matches(":active"))))) continue;
      button.remove();
      detailQueueRows.delete(index);
    }
    queue.slice(start, start + queueWindowSize).forEach((item, offset) => {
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
        button.addEventListener("click", () => {
          if (Date.now() < suppressQueueClickUntil) return;
          playTrack(AppState.tracks.findIndex((candidate) => candidate.id === item.id), true);
        });
        button.addEventListener("contextmenu", (event) => showTrackContextMenu(item.id, event, true));
        button.addEventListener("keydown", (event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            showTrackContextMenu(item.id, event, true);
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
  const activeQueueIndex = queue.findIndex((item) => item.id === track.id);
  const rowTop = activeQueueIndex * queueRowHeight;
  const oldTop = detailQueueActiveIndex * queueRowHeight;
  const viewport = container.clientHeight;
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
  renderQueueWindow({ refresh: true, focusIndex: focusQueueId === null ? -1 : queue.findIndex(item => item.id === focusQueueId) });
  container.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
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
  container.onscroll = () => {
    if (detailQueueRenderFrame) return;
    detailQueueRenderFrame = requestAnimationFrame(() => {
      detailQueueRenderFrame = null;
      renderQueueWindow();
    });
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

function coverTravelFrames(small, large, reshape = false) {
  const dx = small.left + small.width / 2 - large.left - large.width / 2;
  const dy = small.top + small.height / 2 - large.top - large.height / 2;
  const distance = Math.hypot(dx, dy);
  const bend = Math.min(26, distance * .06) / (distance || 1);
  return [0, .25, .5, .75, 1].map(offset => {
    const left = 1 - offset;
    const arc = 4 * offset * left * bend;
    const x = dx * left + dy * arc;
    const y = dy * left - dx * arc;
    const sx = offset + left * small.width / large.width;
    const sy = offset + left * small.height / large.height;
    if (reshape) {
      const width = large.width * sx, height = large.height * sy;
      return { offset, width: width + "px", height: height + "px",
        transform: `translate(${x + (large.width - width) / 2}px, ${y + (large.height - height) / 2}px)` };
    }
    return { offset, transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})` };
  });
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
    if (!entering && !AppState.reduceMotion.matches) {
      const frameHalo = frame.getAnimations({ subtree: true }).find(animation => animation.animationName === "cover-halo-breathe");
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
  const fade = [{ opacity: 1 }, { opacity: .76, offset: .22 }, { opacity: 0, offset: .6 }, { opacity: 0 }];
  const animations = panels.filter(panel => !panel.hidden && !panel.classList.contains("hidden"))
    .map(panel => panel.animate(fade, timing));
  if (!AppState.reduceMotion.matches) {
    if (!main.classList.contains("selection-mode")) {
      animations.push(main.animate([{ transform: "none" }, { transform: "translateY(-10px)" }], timing));
    }
    animations.push(sidebar.animate([{ transform: "none" }, { transform: "translateX(-14px)" }], timing));
  }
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
    const timing = { id: "detail-page-switch", duration: detailTravelDuration, fill: "both",
      easing: entering ? "cubic-bezier(.32,.65,.28,1)" : "cubic-bezier(.7,0,.68,.35)" };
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
      animate("#detail-title", reveal(.42, { transform: "translateY(16px)" }, { transform: "none" })),
      animate(".detail-credits", reveal(.50, { translate: "0 12px" }, { translate: "none" })),
      animate(".lyrics-viewport", [{ transform: "translateY(12px)" }, { transform: "none" }])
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
  AppState.viewBeforePlayer = AppState.currentView;
  AppState.currentView = "player";
  suspendLyricPresentation();
  document.querySelector("main").classList.remove("playback-detail-closing");
  document.body.classList.remove("playback-detail-exiting");
  if (document.activeElement?.closest("main,.sidebar")) {
    document.querySelector("#open-playback-detail").focus({ preventScroll: true });
  }
  // Keep the outgoing page visible throughout layout and the shared cover flight.
  if (!AppState.backgroundMode) document.body.classList.add("detail-switching");
  applyViewShellState();
  document.querySelector("#back-button").disabled = false;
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
  AppState.currentView = AppState.viewBeforePlayer;
  document.body.classList.add("playback-detail-exiting");
  if (!AppState.backgroundMode) document.body.classList.add("detail-switching");
  render("return-from-player");
  pendingDetailClose = animatePlaybackDetail(false).then(() => {
    if (transitionId !== playbackTransitionId) return;
    pendingDetailClose = null;
    main.classList.remove("playback-detail-closing");
    document.body.classList.remove("playback-detail-exiting");
    applyViewShellState();
    persist("playback");
  });
  return pendingDetailClose;
}

function revealSurface(element, { from = "translateY(9px)", delay = 0, duration = 220 } = {}) {
  if (AppState.backgroundMode || !element?.getClientRects().length) return;
  const previous = surfaceAnimations.get(element);
  const style = getComputedStyle(element);
  if (style.visibility === "hidden") return;
  const reduce = AppState.reduceMotion.matches;
  const live = previous && { opacity: style.opacity, transform: style.transform };
  previous?.cancel();
  const animation = element.animate(
    reduce
      ? [{ opacity: live ? live.opacity : .72 }, { opacity: style.opacity }]
      : [live || { opacity: .54, transform: from }, { opacity: style.opacity, transform: style.transform }],
    { duration: reduce ? Math.min(110, duration) : duration, delay: reduce || live ? 0 : delay, fill: "backwards", easing: "cubic-bezier(.2,.82,.22,1)" }
  );
  surfaceAnimations.set(element, animation);
  animation.finished.then(() => {
    if (surfaceAnimations.get(element) === animation) surfaceAnimations.delete(element);
  }).catch(() => {});
}

function animateContentChange() {
  if (!AppState.backgroundMode) pageMotion.refresh();
}

const transportAnimations = new WeakMap();
function animatePlayerToolButton(button) {
  if (AppState.backgroundMode || !button?.isConnected || button.disabled) return;
  const from = getComputedStyle(button).transform;
  const previous = transportAnimations.get(button);
  previous?.motion.cancel();
  previous?.ring?.cancel();
  const resting = getComputedStyle(button).transform;
  const direction = button.id === "next-button" ? 1 : button.id === "previous-button" ? -1 : 0;
  const liked = button.matches(".row-favorite.active, .heart-button.active");
  const motion = button.animate([
    { transform: from },
    { transform: direction ? `translateX(${direction * 3}px) scale(.96)` : "scale(.94)", offset: .22 },
    { transform: direction ? `translateX(${-direction}px)` : liked ? "translateY(-2px) scale(1.13)" : "scale(1.025)", offset: .54 },
    { transform: resting }
  ], { duration: liked ? 232 : 144, easing: "cubic-bezier(.25,.72,.28,1)" });
  const ring = liked && button.animate([
    { opacity: 0, transform: "scale(.55)" }, { opacity: .8, offset: .25 },
    { opacity: 0, transform: "scale(1.28)" }
  ], { pseudoElement: "::after", duration: 242, easing: "ease-out" });
  transportAnimations.set(button, { motion, ring: ring || null });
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
  const surfaces = [...document.querySelector(".detail-layout").children].filter(element =>
    !compactPlaybackDetail.matches || element !== detailQueuePanel);
  const before = new Map(surfaces.map((element) => [element, {
    rect: element.getBoundingClientRect(), width: element.offsetWidth, opacity: Number(getComputedStyle(element).opacity),
    visible: getComputedStyle(element).visibility !== "hidden"
  }]));
  finishDetailPanelMotion(surfaces);
  updateDetailPanelVisibility(button, visible, hiddenClass);
  if (!detailTrackVisible) stopCoverFlight();
  if (AppState.backgroundMode) return;
  animatePlayerToolButton(button);
  const leaving = new Set(surfaces.filter(element => getComputedStyle(element).visibility === "hidden" && before.get(element).visible));
  for (const element of leaving) element.style.width = `${before.get(element).width}px`;
  if (coverFlight) animateDetailCover(AppState.currentView === "player");
  if (AppState.reduceMotion.matches) {
    surfaces.forEach((element) => {
      const previous = before.get(element);
      const outgoing = leaving.has(element);
      if (!outgoing && getComputedStyle(element).visibility === "hidden") return;
      if (!outgoing && previous.visible && previous.opacity === 1) return;
      const animation = element.animate([
        { opacity: previous.opacity, visibility: "visible" },
        { opacity: outgoing ? 0 : 1, visibility: "visible" }
      ], { id: "detail-panel-toggle", duration: 100, easing: "ease-out" });
      animation.finished.then(() => {
        if (outgoing) element.style.removeProperty("width");
      }).catch(() => {});
    });
    return;
  }
  surfaces.forEach((element) => {
    const previous = before.get(element);
    const after = element.getBoundingClientRect();
    const outgoing = leaving.has(element);
    if (!outgoing && getComputedStyle(element).visibility === "hidden") return;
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

function getDraggedQueueTrackId() {
  return draggedQueueTrackId;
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
