function collectionCardKey(name, artist, format) {
  return JSON.stringify([name, (artist || "").toLowerCase(), format || null]);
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

const surfaceAnimations = new WeakMap();
function revealSurface(element, { from = "translateY(9px)", delay = 0, duration = 220 } = {}) {
  if (AppState.backgroundMode || !element?.getClientRects().length) return;
  const previous = surfaceAnimations.get(element);
  const style = getComputedStyle(element);
  if (style.visibility === "hidden") return;
  const live = previous && { opacity: style.opacity, transform: style.transform };
  previous?.cancel();
  const animation = element.animate(
    [live || { opacity: .54, transform: from }, { opacity: style.opacity, transform: style.transform }],
    { duration, delay: live ? 0 : delay, fill: "backwards", easing: "cubic-bezier(.2,.82,.22,1)" }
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

// Navigation uses the live page. Only a departing title and a shared cover need an overlay.
const pageMotion = (() => {
  const main = document.querySelector("main");
  const layer = document.querySelector(".page-motion-layer");
  const light = layer.querySelector(".page-motion-light");
  const trail = document.querySelector(".nav-motion-trail");
  const running = new Map();
  const sections = ["library", "recent", "now", "favorites", "playlists", "settings"];
  const tabs = ["songs", "artists", "albums"];
  const easing = "cubic-bezier(.22,1,.36,1)";
  const hasGlass = () => document.documentElement.hasAttribute("data-liquid-glass");
  let flight = null;
  let oldTitle = null;

  function intersects(rect, viewport) {
    return rect.width > 0 && rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom &&
      rect.right > viewport.left && rect.left < viewport.right;
  }

  function artworkPair(from, to) {
    const entering = Boolean(to.playlist || to.collection);
    const detail = entering ? to : from, overview = entering ? from : to;
    if (overview.playlist || overview.collection) return null;
    let selector;
    if (detail.playlist && overview.view === "playlists") {
      selector = '.playlist-overview-item[data-playlist-name="' + CSS.escape(detail.playlist) + '"] img';
    } else if (detail.collection && overview.view === detail.view && overview.sort === detail.collection.type) {
      const { name, albumArtist, format } = detail.collection;
      selector = '[data-collection-key="' + CSS.escape(collectionCardKey(name, albumArtist, format)) + '"] img';
    } else return null;
    return { selector, source: entering ? selector : "#playlist-art", target: entering ? "#playlist-art" : selector };
  }

  function coverUrl(element) {
    const image = element?.matches("img") ? element : element?.querySelector("img[src]");
    // currentSrc can still point to the preceding album until the next paint.
    return image?.getAttribute("src") ? image.src : "";
  }

  function finishFlight() {
    if (!flight) return;
    const { image, target, animation } = flight;
    flight = null;
    target.classList.remove("page-art-in-flight");
    animation.cancel();
    image.remove();
  }

  const sidebar = document.querySelector(".sidebar");
  let sidebarMotion = [];
  function finishSidebar() {
    for (const animation of sidebarMotion) animation.cancel();
    sidebarMotion = [];
    sidebar.style.removeProperty("width");
    document.documentElement.classList.remove("sidebar-animating");
  }

  function toggleSidebar(change) {
    const glass = hasGlass();
    const surface = sidebarMotion[0]?.effect.target;
    const shift = surface && surface !== main ? parseFloat(getComputedStyle(surface).translate) || 0 : 0;
    const from = glass ? sidebar.getBoundingClientRect().width : main.getBoundingClientRect().left + shift;
    stop();
    change();
    if (AppState.backgroundMode) return;
    const end = main.getBoundingClientRect().left;
    const delta = from - end;
    if (Math.abs(delta) < 1) return;
    const motion = [];
    if (glass) {
      // Move the shared boundary. Clipping the navigation isolates its
      // backdrop, and translating the whole list pushes its far edge offscreen.
      document.documentElement.classList.add("sidebar-animating");
      /** @type {KeyframeAnimationOptions} */
      const timing = { duration: Math.min(285, 145 + Math.abs(delta) * .82), easing: "cubic-bezier(.25,.78,.25,1)", fill: "both" };
      const columns = width => width + "px minmax(0, 1fr)";
      motion.push(sidebar.parentElement.animate({ gridTemplateColumns: [columns(from), columns(end)] }, timing));
      const batch = main.querySelector(".selection-actions");
      if (!batch.hidden) motion.push(batch.animate([{ translate: delta + "px 0" }, { translate: "none" }], timing));
    } else {
      const width = Math.max(AppState.sidebarWidth, from, end);
      /** @type {KeyframeAnimationOptions} */
      const timing = { duration: Math.min(245, 125 + Math.abs(delta) * .68), easing, fill: "both" };
      sidebar.style.width = width + "px";
      // Never transform a containing block of the fixed batch selection bar.
      const surfaces = main.classList.contains("selection-mode") ? [...main.children].filter(item => !item.hasAttribute("hidden")) : [main];
      for (const element of surfaces) motion.push(element.animate([
        { translate: delta + "px 0" }, { translate: "none" }
      ], timing));
      const crop = edge => `inset(0 ${Math.max(0, width - edge)}px 0 0)`;
      motion.push(sidebar.animate([{ clipPath: crop(from) }, { clipPath: crop(end) }], timing));
    }
    sidebarMotion = motion;
    motion[0].finished.then(() => { if (sidebarMotion === motion) finishSidebar(); }, () => {});
  }

  function stop() {
    finishSidebar();
    for (const animation of running.values()) animation.cancel();
    running.clear();
    oldTitle?.remove();
    oldTitle = null;
    finishFlight();
  }

  function heading() {
    return document.querySelector("#playlist-hero:not([hidden]) #playlist-name") || document.querySelector("#view-title");
  }

  function navCenter(page) {
    const selector = page.playlist ? '#playlist-list [data-playlist-name="' + CSS.escape(page.playlist) + '"]' :
      page.view === "favorites" ? ".playlist-favorites" : page.view === "playlists" ? "#playlists-overview" :
        '.nav-item[data-view="' + page.view + '"]';
    const button = document.querySelector(selector);
    if (!button || getComputedStyle(button).visibility === "hidden") return null;
    const bounds = button.getBoundingClientRect(), list = button.closest(".playlist-list");
    if (!bounds.height || (list && !intersects(bounds, list.getBoundingClientRect()))) return null;
    return bounds.top + bounds.height / 2;
  }

  function prepare(from, to, back) {
    const box = layer.getBoundingClientRect();
    const pair = artworkPair(from, to);
    const pivot = !from.playlist && !from.collection && !to.playlist && !to.collection &&
      from.view === to.view && from.sort !== to.sort;
    const horizontal = pivot || Boolean(pair || from.collection || to.collection || to.playlist || from.playlist);
    const rank = page => sections.indexOf(page.playlist ? "playlists" : page.view);
    const direction = back || (pair && (from.collection || from.playlist)) ? -1 : pivot ? Math.sign(tabs.indexOf(to.sort) - tabs.indexOf(from.sort)) :
      horizontal ? 1 : Math.sign(rank(to) - rank(from)) || 1;
    const motion = { from, to, pivot, x: horizontal ? direction * (pivot ? 22 : 32) : 0, y: horizontal ? 7 : 20 * direction };
    if (from.view !== to.view || from.playlist !== to.playlist) {
      const live = running.has(trail) && trail.getBoundingClientRect();
      motion.navStart = live ? live.top + live.height / 2 : navCenter(from);
    }
    if (pair) {
      const reuse = flight?.key === pair.selector;
      const element = reuse ? flight.image : main.querySelector(pair.source);
      const url = coverUrl(element), rect = element?.getBoundingClientRect();
      if (url && intersects(rect, box)) {
        motion.cover = { ...pair, url, rect, radius: getComputedStyle(element).borderRadius, image: reuse ? element : null };
      }
    }
    finishFlight();
    oldTitle?.remove();
    oldTitle = null;
    const title = heading(), rect = title.getBoundingClientRect();
    if (!pivot && !motion.cover && intersects(rect, box)) {
      const style = getComputedStyle(title);
      oldTitle = document.createElement("span");
      oldTitle.className = "page-departing-title";
      oldTitle.setAttribute("aria-hidden", "true");
      oldTitle.textContent = title.textContent;
      Object.assign(oldTitle.style, { left: rect.left - box.left + "px", top: rect.top - box.top + "px",
        width: rect.width + "px", height: rect.height + "px", whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap,
        fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
        lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, color: style.color, opacity: style.opacity });
      layer.append(oldTitle);
    }
    return motion;
  }

  function play(element, frames, duration, delay = 0) {
    running.get(element)?.cancel();
    const animation = element.animate(frames, { duration, delay, easing, fill: "backwards" });
    animation.id = "page-navigation";
    running.set(element, animation);
    animation.finished.then(() => {
      if (running.get(element) === animation) running.delete(element);
    }, () => { if (running.get(element) === animation) running.delete(element); });
    return animation;
  }

  function arrive(element, x, y, delay = 0, scale = 1, opacity = .58) {
    if (!element || element.hidden) return;
    let start = { translate: x + "px " + y + "px", scale: String(scale), opacity };
    // A new title occupies the same node. Its outgoing text is already in the overlay.
    if (opacity !== 0 && running.has(element)) {
      const live = getComputedStyle(element);
      start = { translate: live.translate, scale: live.scale, opacity: Number(live.opacity) };
      delay = 0;
    }
    play(element, [start, { translate: "none", scale: "none", opacity: 1 }], hasGlass() ? 245 : 195, delay);
  }

  // Rows and cards are laid out in reading order. A restored deep scroll needs the visible
  // slice, even when there are thousands of albums or the list has a virtual leading buffer.
  function visibleItems(items, box, limit) {
    let low = 0, high = items.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (items[mid].getBoundingClientRect().bottom <= box.top) low = mid + 1;
      else high = mid;
    }
    const visible = [];
    for (let i = low; i < items.length && visible.length < limit; i++) {
      const rect = items[i].getBoundingClientRect();
      if (rect.top >= box.bottom) break;
      if (intersects(rect, box)) visible.push(items[i]);
    }
    return visible;
  }

  function fly(cover, box) {
    if (!cover) return null;
    const target = main.querySelector(cover.target);
    if (coverUrl(target) !== cover.url) return null;
    running.get(target)?.cancel();
    const art = target.matches("img") ? target : target.querySelector("img");
    art.loading = "eager";
    const end = target.getBoundingClientRect();
    if (!intersects(end, box)) return null;
    const image = cover.image || new Image();
    image.className = "page-art-flight";
    image.alt = "";
    if (!cover.image) image.src = cover.url;
    Object.assign(image.style, { left: end.left - box.left + "px", top: end.top - box.top + "px",
      width: end.width + "px", height: end.height + "px" });
    const radius = getComputedStyle(target).borderRadius;
    image.style.borderRadius = radius;
    layer.append(image);
    // A wide playlist tile becomes a square. Resize the isolated crop box so
    // object-fit is applied at every point, including a mid-flight reversal.
    const reshape = Math.abs(cover.rect.width / cover.rect.height - end.width / end.height) > .002;
    /** @type {Keyframe[]} */
    const frames = coverTravelFrames(cover.rect, end, reshape);
    frames[0].borderRadius = cover.radius;
    frames.at(-1).borderRadius = radius;
    const distance = Math.hypot(cover.rect.x - end.x, cover.rect.y - end.y, cover.rect.width - end.width);
    const duration = Math.min(325, 125 + Math.sqrt(distance) * 10);
    const animation = image.animate(frames, { duration, easing, fill: "both" });
    animation.id = "page-artwork";
    flight = { key: cover.selector, target, selector: cover.target, end, image, animation, scrollTop: main.scrollTop };
    target.classList.add("page-art-in-flight");
    animation.finished.then(() => { if (flight?.animation === animation) finishFlight(); }, () => {});
    return target;
  }

  function results(box, x, y, shared, delay = 8) {
    if (!AppState.emptyState.classList.contains("hidden")) {
      arrive(AppState.emptyState, x * .55, y * .55, delay, .982);
      return;
    }
    const grid = AppState.trackList.matches(".collection-grid, .playlist-overview-list");
    const items = visibleItems(AppState.trackList.children, box, grid ? Infinity : 12);
    // Read the complete viewport before starting any animations. A row lands
    // as a unit, regardless of column count, partial clipping or scroll depth.
    const tops = grid && items.map(item => item.offsetTop);
    let row = 0;
    items.forEach((item, i) => {
      if (grid && i && tops[i] !== tops[i - 1]) row++;
      if (shared && item.contains(shared)) return;
      const scale = item.matches(".track-row") ? 1 : .984;
      const stagger = grid ? Math.min(row, 3) * 28 : i * 5;
      arrive(item, x * .52, y * .55, delay + stagger, scale, grid ? .52 : .7);
    });
  }

  function enter(motion) {
    const glass = hasGlass();
    const previous = [...running.values()];
    const box = layer.getBoundingClientRect(), { from, to, x, y, pivot, navStart } = motion;
    const hero = document.querySelector("#playlist-hero");
    const surfaceChanged = from.view === "settings" || from.playlist || from.collection || !hero.hidden;
    const groups = to.view === "settings" && visibleItems(main.querySelectorAll(".settings-group"), box, 3);
    const end = navStart != null ? navCenter(to) : null;
    const trailTop = end != null ? end - trail.parentElement.getBoundingClientRect().top - 9 : 0;
    const shared = fly(motion.cover, box);
    if (!groups) {
      if (glass && !pivot && surfaceChanged) {
        arrive(main.querySelector(".liquid-sheet"), x * .35, y * .5, 0, 1, .78);
      }
      results(box, x, y, shared, pivot ? 0 : shared ? 42 : 24);
    }
    if (end != null && Math.abs(navStart - end) > 2) {
      const delta = navStart - end;
      const stretch = 1.25 + Math.min(.8, Math.abs(delta) / 300);
      trail.style.top = trailTop + "px";
      play(trail, [
        { opacity: .72, transform: `translateY(${delta}px)` },
        { offset: .48, opacity: 1, transform: `translateY(${delta * .3}px) scaleY(${stretch})` },
        { opacity: 0, transform: "none" }
      ], 220);
    }
    if (oldTitle) {
      const ghost = oldTitle;
      const animation = play(ghost, [{ opacity: ghost.style.opacity, transform: "none" },
        { opacity: 0, transform: "translate(" + (-x * .75) + "px," + (-y * .85) + "px)" }], 92);
      animation.finished.then(() => { ghost.remove(); if (oldTitle === ghost) oldTitle = null; }, () => {});
    }
    if (!pivot) {
      const titleDelay = shared && !hero.hidden ? 90 : oldTitle ? 44 : 0;
      if (!hero.hidden) {
        if (glass) arrive(hero, 0, 0, 0, 1, .72);
        if (!shared) arrive(document.querySelector("#playlist-art"), x * .55, y, 0, .945);
        arrive(document.querySelector(".playlist-kicker"), x * .4, y * .4, titleDelay, 1, shared ? 0 : .58);
        arrive(heading(), x, y * .7, titleDelay, 1, 0);
        arrive(document.querySelector("#playlist-meta"), x * .65, y, titleDelay + 10, 1, shared ? 0 : .58);
        arrive(hero.querySelector(".playlist-actions"), x * .4, y, titleDelay + 22, 1, shared ? 0 : .58);
      } else {
        arrive(heading(), x, y, titleDelay, 1, 0);
        arrive(document.querySelector(".page-header > :not(h1):not([hidden])"), x * .4, y * .55, 15);
        if (to.view !== "settings") {
          const targets = glass ? [".pivots", ".library-tools"] : [".pivot-bar"];
          for (const selector of targets) arrive(main.querySelector(selector), x * .35, y * .45, 12);
        }
      }
    }
    if (groups) {
      arrive(document.querySelector(".settings-index"), 0, 0, 10);
      groups.forEach((group, i) => arrive(group, 0, y * .55, 14 + i * 9, glass ? 1 : .99, .58));
    }
    if (!pivot && !glass) {
      play(light, [
        { opacity: 0, transform: "translate(" + (-x * 2) + "px," + (-y) + "px) scaleX(.86)" },
        { opacity: shared ? .72 : .32, offset: .34 },
        { opacity: 0, transform: "translate(" + (x * 2) + "px,0) scaleX(1.1)" }
      ], shared ? 280 : 205);
    }
    previous.forEach(animation => animation.cancel());
  }

  function checkFlight() {
    if (!flight) return;
    if (!flight.target.isConnected) {
      const replacement = main.querySelector(flight.selector);
      if (!replacement || coverUrl(replacement) !== flight.image.src) { finishFlight(); return; }
      const rect = replacement.getBoundingClientRect();
      if (Math.abs(rect.left - flight.end.left) > 2 || Math.abs(rect.top - flight.end.top) > 2) { finishFlight(); return; }
      flight.target.classList.remove("page-art-in-flight");
      flight.target = replacement;
      replacement.classList.add("page-art-in-flight");
    }
    if (main.scrollTop !== flight.scrollTop || coverUrl(flight.target) !== flight.image.src) finishFlight();
  }
  main.addEventListener("scroll", checkFlight, { passive: true });
  return { prepare, enter, stop, toggleSidebar, checkFlight, refresh() { results(layer.getBoundingClientRect(), 0, 7, null, 0); } };
})();
