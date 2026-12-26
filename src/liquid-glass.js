// Panel optics are local to the renderer. The window material still belongs to Windows.
(() => {
  const root = document.documentElement;
  const toggle = document.querySelector("#liquid-enabled");
  const controls = document.querySelector("#liquid-controls");
  const reset = document.querySelector("#liquid-reset");
  const status = document.querySelector("#liquid-status");
  const sliders = [...controls.querySelectorAll('input[type="range"]')];
  const restricted = matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)");
  const key = "medo.liquidGlass";
  const saved = loadJson(key, {});
  toggle.checked = saved.enabled === true;
  for (const slider of sliders) {
    const value = saved[slider.name];
    if (Number.isFinite(value)) slider.valueAsNumber = value; // Native range clamps to min/max.
  }

  // Red and green encode the inward normal of a rounded rectangle. The flat
  // center stays neutral. Make the small map only when the lens changes size.
  function edgeMap(width, height, radius) {
    const canvas = document.createElement("canvas");
    const w = canvas.width = Math.ceil(width / 2);
    const h = canvas.height = Math.ceil(height / 2);
    const r = Math.min(w, h, radius) / 2;
    const ctx = canvas.getContext("2d");
    const map = ctx.createImageData(w, h);
    const pixels = map.data;
    for (let y = 0; y < h; y++) {
      const dy = y + .5 - h / 2;
      const v = Math.max(0, Math.abs(dy) - h / 2 + r);
      for (let x = 0; x < w; x++) {
        const dx = x + .5 - w / 2;
        const u = Math.max(0, Math.abs(dx) - w / 2 + r);
        const distance = Math.sqrt(u * u + v * v);
        const slope = Math.max(0, 1 - Math.abs(r - distance) / 6);
        const normal = 124 * slope * slope / (distance || 1);
        const i = (y * w + x) * 4;
        pixels[i] = 128 - Math.sign(dx) * u * normal;
        pixels[i + 1] = 128 - Math.sign(dy) * v * normal;
        pixels[i + 3] = 255;
      }
    }
    ctx.putImageData(map, 0, 0);
    return canvas.toDataURL();
  }

  const lenses = new Map();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";
  function updateLensMap(target, lens, width, height) {
    if (!width || !height) return;
    lens.image.setAttribute("width", width);
    lens.image.setAttribute("height", height);
    if (lens.width === width && lens.height === height) return;
    clearTimeout(lens.timer);
    lens.timer = setTimeout(() => {
      const radius = parseFloat(getComputedStyle(target).borderTopLeftRadius);
      lens.image.setAttribute("href", edgeMap(width, height, radius));
      target.style.setProperty("--lens-filter", "url(#" + lens.filter.id + ")");
      lens.width = width;
      lens.height = height;
    }, lens.width ? 110 : 0);
  }

  const resize = new ResizeObserver(entries => {
    const animating = root.classList.contains("sidebar-animating");
    for (const {target, borderBoxSize} of entries) {
      const lens = lenses.get(target);
      if (!lens) continue;
      if (animating) {
        lens.pending = true;
        clearTimeout(lens.timer);
        continue;
      }
      const {inlineSize: width, blockSize: height} = borderBoxSize[0];
      updateLensMap(target, lens, width, height);
    }
  });

  const animationObserver = new MutationObserver(() => {
    if (root.classList.contains("sidebar-animating")) return;
    for (const [panel, lens] of lenses) {
      if (!lens.pending) continue;
      lens.pending = false;
      const rect = panel.getBoundingClientRect();
      updateLensMap(panel, lens, rect.width, rect.height);
    }
  });

  function refraction(strength) {
    if (!strength) {
      resize.disconnect();
      animationObserver.disconnect();
      for (const [panel, lens] of lenses) {
        clearTimeout(lens.timer);
        panel.style.removeProperty("--lens-filter");
      }
      lenses.clear();
      svg.replaceChildren();
      svg.remove();
      return;
    }
    if (!lenses.size) {
      document.body.append(svg);
      animationObserver.observe(root, { attributes: true, attributeFilter: ["class"] });
      for (const panel of document.querySelectorAll("[data-lens]")) {
        const filter = document.createElementNS(svg.namespaceURI, "filter");
        filter.id = "liquid-" + panel.dataset.lens;
        filter.setAttribute("color-interpolation-filters", "sRGB");
        for (const attr of ["x", "y"]) filter.setAttribute(attr, "0");
        for (const attr of ["width", "height"]) filter.setAttribute(attr, "100%");
        filter.innerHTML = '<feImage preserveAspectRatio="none" result="edge"/>' +
          '<feDisplacementMap in="SourceGraphic" in2="edge" xChannelSelector="R" yChannelSelector="G"/>';
        svg.append(filter);
        lenses.set(panel, {filter, image: filter.firstElementChild, displacement: filter.lastElementChild, pending: false});
        resize.observe(panel, {box: "border-box"});
      }
    }
    for (const {displacement} of lenses.values()) displacement.setAttribute("scale", String(strength * .64));
  }

  function updateSlider(slider, active) {
    const value = slider.valueAsNumber;
    const label = value + (slider.name === "blur" ? " px" : "%");
    slider.nextElementSibling.value = label;
    slider.setAttribute("aria-valuetext", label);
    updateRangeGradient(slider, value / slider.max);
    if (slider.name === "refraction") {
      refraction(active ? value : 0);
    } else {
      const property = "--liquid-" + slider.name;
      if (active) root.style.setProperty(property, slider.name === "blur" ? value + "px" : value / 100);
      else root.style.removeProperty(property);
    }
    reset.disabled = sliders.every(input => input.value === input.defaultValue);
  }

  function apply() {
    const active = toggle.checked && !restricted.matches;
    root.toggleAttribute("data-liquid-glass", active);
    controls.hidden = !active;
    document.querySelector("#liquid-state").textContent = toggle.checked ? "已开启" : "已关闭";
    status.textContent = toggle.checked && restricted.matches ? "系统已启用高对比度或减少透明效果，液态玻璃已暂停。" : "";
    for (const slider of sliders) updateSlider(slider, active);
  }

  function save() {
    const settings = {enabled: toggle.checked};
    for (const slider of sliders) settings[slider.name] = slider.valueAsNumber;
    try {
      writeStoredValue(key, JSON.stringify(settings));
      if (!restricted.matches) status.textContent = "";
    } catch {
      status.textContent = "无法保存液态玻璃设置，请检查可用存储空间。";
    }
  }

  toggle.addEventListener("change", () => { apply(); save(); });
  for (const slider of sliders) {
    slider.addEventListener("input", () => updateSlider(slider, !controls.hidden));
    slider.addEventListener("change", save);
  }
  reset.addEventListener("click", () => {
    for (const slider of sliders) slider.value = slider.defaultValue;
    apply();
    save();
  });
  restricted.addEventListener("change", apply);
  apply();
})();
