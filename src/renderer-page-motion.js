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
    return image?.getAttribute("src") ? image.currentSrc || image.src : "";
  }

  function finishFlight() {
    if (!flight) return;
    const { image, target, animation } = flight;
    flight = null;
    target.classList.remove("page-art-in-flight");
    animation.cancel();
    image.remove();
  }

  function stop() {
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
    const motion = { to, pivot, x: horizontal ? direction * (pivot ? 22 : 32) : 0, y: horizontal ? 7 : 20 * direction };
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
    if (!pivot && intersects(rect, box)) {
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
    if (!element || !element.getClientRects().length) return;
    let start = { translate: x + "px " + y + "px", scale: String(scale), opacity };
    if (running.has(element)) {
      const live = getComputedStyle(element);
      start = { translate: live.translate, scale: live.scale, opacity: live.opacity };
      delay = 0;
    }
    play(element, [start, { translate: "none", scale: "none", opacity: 1 }], 195, delay);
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
    const frames = coverTravelFrames(cover.rect, end);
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
    if (!emptyState.classList.contains("hidden")) {
      arrive(emptyState, x * .55, y * .55, delay, .982);
      return;
    }
    const items = visibleItems(trackList.children, box, 6);
    items.forEach((item, i) => {
      if (shared && item.contains(shared)) return;
      const scale = item.matches(".track-row") ? 1 : .984;
      arrive(item, x * .52, y * .55, delay + i * 6, scale, .7);
    });
  }

  function enter(motion) {
    const previous = [...running.values()];
    const box = layer.getBoundingClientRect(), { to, x, y, pivot } = motion;
    const shared = fly(motion.cover, box);
    if (motion.navStart != null) {
      const end = navCenter(to);
      if (end != null && Math.abs(motion.navStart - end) > 2) {
        const delta = motion.navStart - end;
        trail.style.top = (end - trail.parentElement.getBoundingClientRect().top - 9) + "px";
        play(trail, [
          { opacity: .65, transform: "translateY(" + delta + "px)" },
          { offset: .48, opacity: 1, transform: "translateY(" + (delta * .3) + "px) scaleY(1.55)" },
          { opacity: 0, transform: "none" }
        ], 210);
      }
    }
    if (oldTitle) {
      const ghost = oldTitle;
      const animation = play(ghost, [{ opacity: ghost.style.opacity, transform: "none" },
        { opacity: 0, transform: "translate(" + (-x * .75) + "px," + (-y * .85) + "px)" }], 105);
      animation.finished.then(() => { ghost.remove(); if (oldTitle === ghost) oldTitle = null; }, () => {});
    }
    if (!pivot) {
      const hero = document.querySelector("#playlist-hero");
      const titleDelay = oldTitle ? 28 : 0;
      if (!hero.hidden) {
        if (!shared) arrive(document.querySelector("#playlist-art"), x * .55, y, 0, .945);
        arrive(document.querySelector(".playlist-kicker"), x * .4, y * .4);
        arrive(heading(), x, y * .7, titleDelay, 1, 0);
        arrive(document.querySelector("#playlist-meta"), x * .65, y, titleDelay + 10);
        arrive(hero.querySelector(".playlist-actions"), x * .4, y, titleDelay + 22);
      } else {
        arrive(heading(), x, y, titleDelay, 1, 0);
        arrive(document.querySelector(".page-header > :not(h1):not([hidden])"), x * .4, y * .55, 15);
        if (to.view !== "settings") arrive(document.querySelector(".pivot-bar"), x * .35, y * .45, 12);
      }
    }
    if (to.view === "settings") {
      arrive(document.querySelector(".settings-index"), 0, 0, 10);
      const groups = visibleItems(main.querySelectorAll(".settings-group"), box, 3);
      groups.forEach((group, i) => arrive(group, 0, y * .55, 14 + i * 9, .99));
    } else results(box, x, y, shared, pivot ? 0 : shared ? 42 : 24);
    if (!pivot) {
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
  return { prepare, enter, stop, checkFlight, refresh() { results(layer.getBoundingClientRect(), 0, 7, null, 0); } };
})();
