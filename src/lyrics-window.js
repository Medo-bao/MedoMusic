const island = document.querySelector(".lyrics-island");
const current = document.querySelector("#desktop-lyric");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const next = document.querySelector("#desktop-next-lyric");
let lyricSize = Math.min(64, Math.max(16, Number(localStorage.getItem("medo.desktopLyricSize")) || 34));
let dragPointerId = null;
let lastScreenX = 0;
let lastScreenY = 0;
let activeWords = [];
let clockFrame = null;
let lyricClock = null;
let lyricLayoutFrame = null;
let lastRequestedHeight = 0;
let lastRequestedWidth = 0;
let hasRenderedLyrics = false;
let displayedLine = null;
let departingLyric = null;

const measureBox = document.createElement("div");
measureBox.className = "lyric-measure";
measureBox.inert = true;
const measureLines = [document.createElement("span"), document.createElement("span")];
measureBox.append(...measureLines);
document.body.append(measureBox);

function measureLyricWidths() {
  const styles = [current, next].map(line => {
    const style = getComputedStyle(line);
    return { font: style.font, letterSpacing: style.letterSpacing, text: line.dataset.text ?? line.textContent };
  });
  styles.forEach(({ font, letterSpacing, text }, i) => {
    const span = measureLines[i];
    if (span.style.font !== font) span.style.font = font;
    if (span.style.letterSpacing !== letterSpacing) span.style.letterSpacing = letterSpacing;
    if (span.textContent !== text) span.textContent = text;
  });
  return measureLines.map(span => Math.ceil(span.getBoundingClientRect().width));
}

function updateLyricLayout() {
  if (lyricLayoutFrame === null) lyricLayoutFrame = requestAnimationFrame(fitLyricLayout);
}

function fitLyricLayout() {
  cancelAnimationFrame(lyricLayoutFrame);
  lyricLayoutFrame = null;
  const islandStyle = getComputedStyle(island);
  const verticalPadding = parseFloat(islandStyle.paddingTop) + parseFloat(islandStyle.paddingBottom);
  const horizontalPadding = parseFloat(islandStyle.paddingLeft) + parseFloat(islandStyle.paddingRight);
  document.documentElement.style.removeProperty("--desktop-current-fit-size");
  document.documentElement.style.removeProperty("--desktop-next-fit-size");
  if (document.body.classList.contains("capture-mode")) {
    const availableWidth = Math.max(1, island.clientWidth - horizontalPadding - 8);
    for (const line of [current, next]) {
      // offsetWidth is the unscaled line, including its karaoke layers.
      const scale = Math.min(1, availableWidth / Math.max(1, line.offsetWidth));
      line.style.setProperty("--capture-line-scale", String(scale));
    }
    return;
  }
  const [naturalCurrentWidth, naturalNextWidth] = measureLyricWidths();
  const availableTextWidth = Math.max(1, window.innerWidth - horizontalPadding - 8);
  let currentFitSize = Math.max(11, lyricSize * Math.min(1, availableTextWidth / Math.max(1, naturalCurrentWidth)));
  const nextBaseSize = Math.max(13, Math.round(lyricSize * .58));
  const nextFitSize = Math.max(11, nextBaseSize * Math.min(1, availableTextWidth / Math.max(1, naturalNextWidth)));
  document.documentElement.style.setProperty("--desktop-current-fit-size", `${currentFitSize}px`);
  document.documentElement.style.setProperty("--desktop-next-fit-size", `${nextFitSize}px`);
  if (current.scrollWidth > current.clientWidth) {
    currentFitSize = Math.max(10, currentFitSize * current.clientWidth / current.scrollWidth * .995);
    document.documentElement.style.setProperty("--desktop-current-fit-size", `${currentFitSize}px`);
  }
  if (next.scrollWidth > next.clientWidth) {
    const correctedNextSize = Math.max(10, nextFitSize * next.clientWidth / next.scrollWidth * .995);
    document.documentElement.style.setProperty("--desktop-next-fit-size", `${correctedNextSize}px`);
  }
  const currentHeight = current.offsetHeight;
  const nextHeight = next.offsetHeight;
  const preferredGap = Math.max(6, Math.min(14, Math.round(lyricSize * .18)));
  const availableGap = island.clientHeight - verticalPadding - currentHeight - nextHeight;
  const gap = Math.max(3, Math.min(preferredGap, availableGap));
  island.style.setProperty("--desktop-lyric-gap", `${gap}px`);
  const requiredHeight = currentHeight + nextHeight + preferredGap + verticalPadding + 4;
  if (requiredHeight > window.innerHeight + 1 && requiredHeight !== lastRequestedHeight) {
    lastRequestedHeight = requiredHeight;
    window.medo.fitLyricsWindowHeight(requiredHeight);
  }
  const requiredWidth = Math.max(680, Math.max(naturalCurrentWidth, naturalNextWidth) + horizontalPadding + 8);
  if (requiredWidth !== lastRequestedWidth) {
    lastRequestedWidth = requiredWidth;
    window.medo.fitLyricsWindowWidth(requiredWidth);
  }
}

function applyLyricSize() {
  document.documentElement.style.setProperty("--desktop-lyric-size", `${lyricSize}px`);
  document.documentElement.style.setProperty("--desktop-next-size", `${Math.max(13, Math.round(lyricSize * .58))}px`);
  localStorage.setItem("medo.desktopLyricSize", String(lyricSize));
  updateLyricLayout();
}

function removeDepartingLyric() {
  if (!departingLyric) return;
  for (const animation of departingLyric.getAnimations()) animation.cancel();
  departingLyric.remove();
  departingLyric = null;
}

function fadeDepartingLyric() {
  removeDepartingLyric();
  const style = getComputedStyle(current);
  const start = { opacity: Number(style.opacity), transform: style.transform };
  const copy = current.cloneNode(true);
  copy.removeAttribute("id");
  copy.removeAttribute("aria-live");
  copy.setAttribute("aria-hidden", "true");
  copy.className = "departing-lyric";
  // Freeze the rendered size and karaoke fill while the live rows refit.
  copy.style.top = `${current.offsetTop}px`;
  copy.style.width = `${current.offsetWidth}px`;
  copy.style.fontSize = style.fontSize;
  const fill = current.querySelector(".desktop-karaoke-fill");
  if (fill) copy.querySelector(".desktop-karaoke-fill").style.clipPath = getComputedStyle(fill).clipPath;
  island.prepend(copy);
  departingLyric = copy;
  const carriedTransform = start.transform === "none" ? "" : start.transform;
  const motion = copy.animate([start, { opacity: 0, transform: `translateY(-8px) ${carriedTransform}` }], {
    duration: 155, easing: "ease-out", fill: "both"
  });
  motion.onfinish = () => {
    if (departingLyric === copy) removeDepartingLyric();
  };
}

function previewPose() {
  const rect = next.getBoundingClientRect();
  const style = getComputedStyle(next);
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
    fontSize: parseFloat(style.fontSize), opacity: Number(style.opacity) };
}

function animateLyricChange(line, preview = null, followsPreview = false) {
  const running = line.getAnimations().find(animation => animation.id === "desktop-line-in");
  const style = getComputedStyle(line);
  const live = running && { opacity: Number(style.opacity), transform: style.transform };
  running?.cancel();
  const opacity = Number(style.opacity);
  let start = live || { opacity: opacity * .38, transform: line === current ? "translateY(8px)" : "translateY(5px)" };
  if (preview) {
    const rect = line.getBoundingClientRect();
    const x = preview.x - rect.left - rect.width / 2, y = preview.y - rect.top - rect.height / 2;
    const scale = preview.fontSize / parseFloat(style.fontSize);
    start = { opacity: preview.opacity, transform: `translate(${x}px, ${y}px) scale(${scale})` };
  } else if (followsPreview) {
    start = { opacity: 0, transform: "translateY(5px)" };
  }
  if (reducedMotion.matches) start = { opacity: start.opacity, transform: "none" };
  line.animate([start, { opacity, transform: "none" }], {
    id: "desktop-line-in", duration: reducedMotion.matches ? 105 : preview ? 230 : line === current ? 180 : 165,
    delay: followsPreview ? 22 : 0, fill: "backwards", easing: "cubic-bezier(.2,.85,.22,1)"
  });
}

function stopLyricAnimations() {
  for (const line of [current, next]) {
    for (const motion of line.getAnimations()) if (motion.id === "desktop-line-in") motion.cancel();
  }
  removeDepartingLyric();
}

function renderKaraokeText(element, text, enabled) {
  element.replaceChildren();
  if (!enabled) {
    element.textContent = text;
    return;
  }
  const base = document.createElement("span");
  base.className = "desktop-karaoke-base";
  base.textContent = text;
  const fill = document.createElement("span");
  fill.className = "desktop-karaoke-fill";
  fill.setAttribute("aria-hidden", "true");
  fill.textContent = text;
  element.append(base, fill);
}

function updateWordProgress(position) {
  if (!activeWords.length) return;
  const value = MedoLyricSync.wordProgress(activeWords, position).toFixed(3) + "%";
  if (current.style.getPropertyValue("--line-progress") !== value) current.style.setProperty("--line-progress", value);
  if (next.classList.contains("translation-karaoke") && next.style.getPropertyValue("--line-progress") !== value) next.style.setProperty("--line-progress", value);
}

function drawDesktopProgress() {
  clockFrame = null;
  if (document.hidden || !lyricClock || !activeWords.length) return;
  const elapsed = Math.max(0, (performance.timeOrigin + performance.now() - lyricClock.time) / 1000);
  // Stop extrapolating if the audio renderer stops sending timeupdates.
  updateWordProgress(lyricClock.position + Math.min(.55, elapsed) * lyricClock.rate);
  if (lyricClock.rate && elapsed < .55) clockFrame = requestAnimationFrame(drawDesktopProgress);
}

function syncDesktopProgress(payload) {
  cancelAnimationFrame(clockFrame);
  lyricClock = { position: Number(payload.position) || 0,
    time: payload.clockTime ?? performance.timeOrigin + performance.now(),
    rate: payload.playing && payload.advancing && !payload.seeking ? payload.playbackRate : 0 };
  drawDesktopProgress();
}

applyLyricSize();
window.medo.onLyricsWindowLine((payload = {}) => {
  if (typeof payload.playing === "boolean") {
    if (!payload.playing && !document.body.classList.contains("paused")) stopLyricAnimations();
    document.body.classList.toggle("paused", !payload.playing);
  }
  if (payload.positionOnly) { syncDesktopProgress(payload); return; }
  if (typeof payload.noLyrics === "boolean") document.body.classList.toggle("no-lyrics", payload.noLyrics);
  if (payload.primary) document.documentElement.style.setProperty("--lyric-primary", payload.primary);
  if (payload.secondary) document.documentElement.style.setProperty("--lyric-secondary", payload.secondary);
  if (payload.colorsOnly) return;
  const nextCurrent = payload.current || payload.title || "暂无歌词";
  // Priority for the second row: background vocal duet line, then the existing
  // translation, then the upcoming lyric line.
  const nextLine = payload.subline || payload.currentTranslation || payload.next ||
    [payload.artist, payload.album].filter(Boolean).join(" · ") || "MedoMusic";
  activeWords = Array.isArray(payload.words) ? payload.words : [];
  const wordMode = activeWords.length ? "word" : "line";
  const role = payload.subline ? "vocal" : payload.currentTranslation ? "translation" : "next";
  const translationKaraoke = role === "translation" && wordMode === "word";
  const timed = typeof payload.trackId === "string" && Number.isInteger(payload.lineIndex) && payload.lineIndex >= 0 && Boolean(payload.current);
  const sameTrack = timed && displayedLine?.trackId === payload.trackId;
  const consecutive = sameTrack && !payload.seeking && payload.lineIndex === displayedLine.index + 1;
  const changedIndex = timed && (!sameTrack || displayedLine.index !== payload.lineIndex);
  const newCurrent = current.dataset.text !== nextCurrent || changedIndex;
  const currentChanged = newCurrent || current.dataset.wordMode !== wordMode;
  const nextChanged = next.dataset.text !== nextLine || next.dataset.lineRole !== role
    || next.classList.contains("translation-karaoke") !== translationKaraoke;
  const animate = hasRenderedLyrics && !payload.restoring && !document.hidden
    && !document.body.matches(".capture-mode, .paused, .no-lyrics, .locked.pointer-inside");
  if (!animate || (displayedLine && (!sameTrack || (changedIndex && !consecutive)))) stopLyricAnimations();
  // Only the previous upcoming lyric can travel into the primary slot.
  // Translations, backing vocals, metadata and seeks have their own arrivals.
  const preview = animate && consecutive && displayedLine.preview === nextCurrent ? previewPose() : null;
  if (animate && consecutive && !reducedMotion.matches) fadeDepartingLyric();
  if (currentChanged) {
    current.dataset.text = nextCurrent;
    current.dataset.wordMode = wordMode;
    renderKaraokeText(current, nextCurrent, activeWords.length > 0);
  }
  if (nextChanged) {
    next.dataset.text = nextLine;
    next.dataset.lineRole = role;
    next.classList.toggle("current-translation", role === "translation");
    next.classList.toggle("translation-karaoke", translationKaraoke);
    next.classList.toggle("background-vocal", role === "vocal");
    renderKaraokeText(next, nextLine, translationKaraoke);
  }
  if (preview) fitLyricLayout();
  else if (currentChanged || nextChanged) updateLyricLayout();
  if (animate && newCurrent) animateLyricChange(current, preview);
  if (animate && (nextChanged || preview)) animateLyricChange(next, null, Boolean(preview));
  displayedLine = timed ? { trackId: payload.trackId, index: payload.lineIndex, preview: role === "next" ? payload.next : null } : null;
  syncDesktopProgress(payload);
  hasRenderedLyrics = true;
  document.body.classList.add("lyrics-ready");
});

window.medo.onLyricsWindowSize((size) => {
  lyricSize = Math.min(64, Math.max(16, Number(size) || 34));
  applyLyricSize();
});
window.medo.onLyricsWindowCaptureMode((enabled) => {
  document.body.classList.toggle("capture-mode", enabled);
  stopLyricAnimations();
  lastRequestedHeight = 0;
  lastRequestedWidth = 0;
  updateLyricLayout();
});
window.medo.onLyricsWindowLockState((locked) => {
  document.body.classList.toggle("locked", locked);
  if (locked) finishDrag();
  else document.body.classList.remove("pointer-inside");
});
window.medo.onLyricsWindowPointerInside((inside) => {
  document.body.classList.toggle("pointer-inside", inside && document.body.classList.contains("locked"));
  if (inside && document.body.matches(".locked:not(.capture-mode)")) stopLyricAnimations();
});

document.addEventListener("visibilitychange", () => {
  cancelAnimationFrame(clockFrame);
  if (document.hidden) stopLyricAnimations();
  else drawDesktopProgress();
});
new ResizeObserver(updateLyricLayout).observe(island);
document.fonts?.ready.then(updateLyricLayout);

island.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || dragPointerId !== null || document.body.classList.contains("locked")) return;
  dragPointerId = event.pointerId;
  lastScreenX = event.screenX;
  lastScreenY = event.screenY;
  island.setPointerCapture(event.pointerId);
  document.body.classList.add("dragging");
});
island.addEventListener("pointermove", (event) => {
  if (event.pointerId !== dragPointerId) return;
  const x = event.screenX - lastScreenX;
  const y = event.screenY - lastScreenY;
  lastScreenX = event.screenX;
  lastScreenY = event.screenY;
  if (x || y) window.medo.moveLyricsWindow({ x, y });
});
function finishDrag() {
  if (dragPointerId === null) return;
  const id = dragPointerId;
  dragPointerId = null;
  if (island.hasPointerCapture(id)) island.releasePointerCapture(id);
  document.body.classList.remove("dragging");
}
["pointerup", "pointercancel", "lostpointercapture"].forEach((eventName) => {
  island.addEventListener(eventName, (event) => {
    if (event.pointerId === dragPointerId) finishDrag();
  });
});
