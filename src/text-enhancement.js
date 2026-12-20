// Wallpaper contrast is local to the main window. Never sample the desktop or the lyric canvas.
(() => {
  const root = document.documentElement;
  const picture = document.querySelector("#glass-background img");
  const main = document.querySelector("main");
  const trackList = document.querySelector("#track-list");
  const lyrics = document.querySelector(".lyrics-stage");
  const group = document.querySelector("#text-enhancement");
  const options = [...group.querySelectorAll("button")];
  const description = document.querySelector("#text-enhancement-description");
  const restricted = matchMedia("(forced-colors: active), (prefers-contrast: more), (prefers-reduced-transparency: reduce)");
  const key = "medo.textEnhancement";
  const help = description.textContent;
  let mode = "light";
  let sample, timer;
  const regions = [];
  // The second value is the neutral panel tint without liquid glass. Bare
  // labels use the picture directly, even when glass panels are enabled.
  function region(selector, tint = null) {
    for (const node of document.querySelectorAll(selector)) regions.push({node, tint});
  }
  region(".global-back, .window-control, #view-title, .page-count, .recent-listening-summary, .pivots, #detail-title, .detail-credits");
  region(".side-top, .side-search, .sidebar nav, .playlist-favorite-slot, .playlist-title, .playlist-list, #settings-button", .28);
  region(".library-tools", 0);
  region(".playlist-overview, .detail-queue", .52);
  region(".content-area", .34);
  region(".settings-group", .32);
  region(".song-info, .player-center, .player-right", .50);
  region(".lyrics-stage");

  function thumbnail() {
    if (!picture.complete || !picture.naturalWidth) return null;
    const margin = parseFloat(picture.style.getPropertyValue("--background-overscan")) || 0;
    const id = [picture.currentSrc, innerWidth, innerHeight, margin].join("|");
    if (sample?.id === id) return sample;
    // Mirror object-fit: cover, including the extra pixels around a blurred image.
    const w = 96, h = 64;
    const canvas = Object.assign(document.createElement("canvas"), {width: w, height: h});
    const scale = Math.max((innerWidth + 2 * margin) / picture.naturalWidth,
      (innerHeight + 2 * margin) / picture.naturalHeight);
    const width = picture.naturalWidth * scale * w / innerWidth;
    const height = picture.naturalHeight * scale * h / innerHeight;
    try {
      const ctx = canvas.getContext("2d", {willReadFrequently: true});
      ctx.imageSmoothingQuality = "medium";
      if (margin) ctx.filter = "blur(" + (margin / 3 * w / innerWidth) + "px)";
      ctx.drawImage(picture, (w - width) / 2, (h - height) / 2, width, height);
      sample = {id, w, h, data: ctx.getImageData(0, 0, w, h).data};
    } catch (error) {
      console.warn("Background sampling unavailable, using theme ink.", error);
      sample = {id};
    }
    return sample;
  }

  function analyze() {
    const lightTheme = root.dataset.theme === "light";
    const fallback = lightTheme ? "dark" : "light";
    const image = thumbnail();
    if (!image?.data) return () => null;
    const {channels, luminance, contrast, colors, adjustContrast} = themeInkPalette();
    const css = getComputedStyle(root);
    const base = channels(css.getPropertyValue("--material-base").trim());
    const secondary = luminance(channels(css.getPropertyValue("--secondary").trim()));
    const coverage = Number(css.getPropertyValue("--background-coverage"));
    const native = ["transparent", "blur", "acrylic"].includes(root.dataset.windowMaterial);
    const strength = native ? Math.max(.4, Math.min(1, coverage / .9)) : 1;
    const glass = root.hasAttribute("data-liquid-glass");
    const transmission = Number(css.getPropertyValue("--liquid-transparency"));
    const alpha = Number(picture.style.opacity);
    const {data, w, h} = image;
    const pane = main.getBoundingClientRect();
    const scroll = main.scrollTop;
    const bottom = document.querySelector(".player").getBoundingClientRect().top;
    const listTint = trackList.matches(".virtual-track-list, .collection-list");
    const palettes = new Map();
    // Unknown desktop contribution is neutral. At high transparency rely
    // more on a contrasting edge than on the image's measured luminance.
    const under = base.map(value => value * coverage + (native ? 128 : value) * (1 - coverage));

    return ({node, tint}) => {
      const lyricRegion = node === lyrics;
      if (lyricRegion && root.dataset.inactiveLyricMode !== "smart") return null;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      // Long scrolling panels get one stable palette for the visible viewport,
      // independent of which virtual rows are currently mounted.
      const scrolling = node.matches(".settings-group, .content-area");
      const offset = main.contains(node) ? scroll : 0;
      const top = scrolling ? pane.top : rect.top + offset;
      const end = scrolling ? bottom : rect.bottom + offset;
      const x0 = Math.max(0, Math.floor(rect.left * w / innerWidth));
      const x1 = Math.min(w, Math.ceil(rect.right * w / innerWidth));
      const y0 = Math.max(0, Math.floor(top * h / innerHeight));
      const y1 = Math.min(h, Math.ceil(end * h / innerHeight));
      if (x0 >= x1 || y0 >= y1) return null;
      if (node.matches(".content-area") && !listTint && !glass) tint = 0;
      const through = tint === null ? 1 : glass ? transmission : 1 - tint * strength;
      const area = [x0, x1, y0, y1, through].join(",");
      if (palettes.has(area)) return palettes.get(area);
      const surface = base.map((value, k) => value + (under[k] - value) * through);
      const opacity = through * alpha * coverage;
      const values = [];
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          const a = opacity * data[i + 3] / 255;
          values.push(luminance(surface.map((v, k) => v + (data[i + k] - base[k]) * a)));
        }
      }
      values.sort((a, b) => a - b);
      const low = values[Math.floor(values.length * .12)];
      const high = values[Math.floor(values.length * .88)];
      const middle = values[Math.floor(values.length / 2)];
      const previous = lyricRegion ? node.dataset.lyricInk : node.dataset.readingInk;
      // Use different switching thresholds in each direction to avoid oscillation.
      const dark = middle > (previous === "dark" ? .16 : previous === "light" ? .20 : .18);
      const tone = dark ? "dark" : "light";
      const limit = dark ? low : high;
      const ratio = contrast(dark ? 0 : 1, limit);
      const needsEdge = high - low > .22 || (native && coverage < .65) || ratio < 5;
      const edge = mode === "strong" || (mode === "medium" && needsEdge);
      const mixed = edge && ratio < 2.5 && high - low > .22;
      if (lyricRegion) return {tone, edge};
      if (mode === "medium" && tone === fallback && !edge && contrast(secondary, limit) >= 4.5) {
        palettes.set(area, null);
        return null;
      }
      // On a mixed surface, targeting the opposite extreme would flatten
      // both gradient stops to black or white. Let the outline carry the edge.
      const stops = colors.map(color => adjustContrast(color, dark ? 0 : 255, needsEdge ? middle : limit, needsEdge ? 3.5 : 4.5));
      const palette = {tone, edge, mixed, stops};
      palettes.set(area, palette);
      return palette;
    };
  }

  function paint(node, palette) {
    // Only inactive rows consume these values. The playing row, selected
    // words and karaoke fill keep the original theme even in strong mode.
    if (node === lyrics) {
      if (!palette) delete node.dataset.lyricInk;
      else if (node.dataset.lyricInk !== palette.tone) node.dataset.lyricInk = palette.tone;
      node.toggleAttribute("data-lyric-edge", Boolean(palette?.edge));
      return;
    }
    if (!palette && !node.hasAttribute("data-reading-ink")) return;
    if (!palette) delete node.dataset.readingInk;
    else if (node.dataset.readingInk !== palette.tone) node.dataset.readingInk = palette.tone;
    node.toggleAttribute("data-reading-edge", Boolean(palette?.edge));
    node.toggleAttribute("data-reading-mixed", Boolean(palette?.mixed));
    for (const [index, name] of ["--reading-start", "--reading-end"].entries()) {
      if (palette?.stops) node.style.setProperty(name, palette.stops[index]);
      else node.style.removeProperty(name);
    }
  }

  function active() {
    return mode !== "off" && root.dataset.glassBackground === "image" && !restricted.matches;
  }

  function refresh() {
    clearTimeout(timer);
    const enabled = active();
    const read = enabled ? analyze() : () => null;
    const results = regions.map(read);
    if (!enabled) {
      resize.disconnect();
      delete root.dataset.textEnhancement;
      sample = null;
    } else if (root.dataset.textEnhancement !== mode) {
      if (!root.dataset.textEnhancement) for (const {node} of regions) resize.observe(node);
      root.dataset.textEnhancement = mode;
    }
    regions.forEach(({node}, index) => paint(node, results[index]));
    const text = restricted.matches && mode !== "off"
      ? "系统已启用高对比度或减少透明效果，文字增强已暂停。" : help;
    if (description.textContent !== text) description.textContent = text;
  }

  function schedule() {
    if (!active()) {
      if (root.hasAttribute("data-text-enhancement")) refresh();
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(refresh, 90);
  }
  function select(value, save = false) {
    mode = options.some(option => option.value === value) ? value : "light";
    for (const option of options) {
      const checked = option.value === mode;
      option.classList.toggle("active", checked);
      option.setAttribute("aria-checked", String(checked));
      option.tabIndex = checked ? 0 : -1;
    }
    refresh();
    if (save) {
      try { writeStoredValue(key, mode); }
      catch { showActionFeedback("无法保存文字增强设置，请检查可用存储空间"); }
    }
  }

  for (const option of options) option.addEventListener("click", () => select(option.value, true));
  function moveSelection(event) {
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const i = buttons.indexOf(event.target);
    const next = {ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowDown: i + 1, Home: 0, End: buttons.length - 1}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const option = buttons[(next + buttons.length) % buttons.length];
    option.focus({preventScroll: true});
    option.click();
  }
  group.addEventListener("keydown", moveSelection);
  document.querySelector("#inactive-lyric-mode").addEventListener("keydown", moveSelection);
  // Newly visible views need their palette before first paint. Continuous
  // resizing and slider input can wait until the geometry settles.
  const hidden = new WeakSet();
  const resize = new ResizeObserver(entries => {
    let revealed = false;
    for (const {target, contentRect} of entries) {
      if (!contentRect.width || !contentRect.height) hidden.add(target);
      else if (hidden.delete(target)) revealed = true;
    }
    if (revealed) refresh();
    else schedule();
  });
  const observer = new MutationObserver(schedule);
  observer.observe(root, {attributeFilter: ["data-theme", "data-window-material", "data-glass-background", "data-liquid-glass", "data-inactive-lyric-mode", "style"]});
  observer.observe(picture, {attributeFilter: ["style"]});
  observer.observe(trackList, {attributeFilter: ["class"]});
  picture.addEventListener("load", () => { sample = null; if (active()) refresh(); });
  restricted.addEventListener("change", refresh);
  let saved;
  try { saved = localStorage.getItem(key); } catch { /* Use the default when storage is unavailable. */ }
  select(saved === "auto" ? "medium" : saved);
})();
