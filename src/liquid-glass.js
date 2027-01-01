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
  const saved = loadJson(key, { enabled: toggle.defaultChecked });
  toggle.checked = typeof saved.enabled === "boolean" ? saved.enabled : toggle.defaultChecked;
  for (const slider of sliders) {
    const value = saved[slider.name];
    if (Number.isFinite(value)) slider.valueAsNumber = value; // Native range clamps to min/max.
  }

  // Half-resolution map in CSS pixels. R/G encode the inward ray, B is
  // the clear bevel. Only the perimeter needs samples, even on a wide bar.
  function edgeMap(width, height, radius) {
    const canvas = document.createElement("canvas");
    const w = canvas.width = Math.ceil(width / 2);
    const h = canvas.height = Math.ceil(height / 2);
    const r = Math.min(width / 2, height / 2, radius);
    const bevel = Math.min(16, r * .78);
    const ctx = canvas.getContext("2d");
    const map = ctx.createImageData(w, h);
    const pixels = map.data;
    for (let y = 0; y < h; y++) {
      const dy = (y + .5) * height / h - height / 2;
      const v = Math.max(0, Math.abs(dy) - height / 2 + r);
      for (let x = 0; x < w; x++) {
        const dx = (x + .5) * width / w - width / 2;
        const u = Math.max(0, Math.abs(dx) - width / 2 + r);
        if (!u && !v) {
          x = Math.max(x, Math.floor((width - r) * w / width) - 1);
          continue;
        }
        const distance = Math.sqrt(u * u + v * v);
        const t = Math.min(1, 1 - (r - distance) / bevel);
        if (t <= 0) continue;
        // A curved shoulder, bending into glass (index 1.48). Keep the
        // grazing angle finite at the outermost pixel of the rounded clip.
        const sine = .98 * t;
        const bend = Math.tan(Math.asin(sine) - Math.asin(sine / 1.48));
        const offset = 154 * bend / distance;
        const i = (y * w + x) * 4;
        pixels[i] = 128 - Math.sign(dx) * u * offset;
        pixels[i + 1] = 128 - Math.sign(dy) * v * offset;
        pixels[i + 2] = 255 * t * t * (3 - 2 * t);
        pixels[i + 3] = 255;
      }
    }
    ctx.putImageData(map, 0, 0);
    return canvas.toDataURL();
  }

  // The sidebar and player render into non-interactive panes inside their hosts.
  const panels = new Map();
  for (const panel of document.querySelectorAll("[data-lens]")) {
    panels.set(panel.classList.contains("liquid-pane") ? panel.parentElement : panel, panel);
  }
  const lenses = new Map();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";

  // Use the original backdrop for refraction and a separate frosted centre.
  // The mask fades the two branches together without filtering the controls.
  function createLens(panel) {
    const filter = document.createElementNS(svg.namespaceURI, "filter");
    filter.id = "liquid-" + panel.dataset.lens;
    filter.setAttribute("color-interpolation-filters", "sRGB");
    for (const attr of ["x", "y"]) filter.setAttribute(attr, "0");
    for (const attr of ["width", "height"]) filter.setAttribute(attr, "100%");
    filter.innerHTML = `
      <feImage preserveAspectRatio="none" result="edge"/>
      <feGaussianBlur in="SourceGraphic" edgeMode="duplicate" result="frost"/>
      <feDisplacementMap in="SourceGraphic" in2="edge" xChannelSelector="R" yChannelSelector="G" result="bent"/>
      <feColorMatrix in="edge" result="mask"/>
      <feComposite in="bent" in2="mask" operator="in" result="rim"/>
      <feMerge><feMergeNode in="frost"/><feMergeNode in="rim"/></feMerge>`;
    svg.append(filter);
    const [image, blur, displacement, mask] = filter.children;
    return { image, blur, displacement, mask, url: "url(#" + filter.id + ")", width: 0, height: 0, timer: 0 };
  }

  const resize = new ResizeObserver(entries => {
    for (const {target, borderBoxSize} of entries) {
      const lens = lenses.get(target);
      if (!lens) continue;
      clearTimeout(lens.timer);
      const {inlineSize: width, blockSize: height} = borderBoxSize[0];
      if (!width || !height) continue;
      const panel = /** @type {HTMLElement} */ (target);
      if (width === lens.width && height === lens.height) {
        panel.style.setProperty("--lens-filter", lens.url);
        continue;
      }
      // Never stretch the old map during resize. A reversal cancels the
      // pending rebuild even when it returns to the original dimensions.
      panel.style.removeProperty("--lens-filter");
      lens.timer = setTimeout(() => {
        const radius = parseFloat(getComputedStyle(panel).borderTopLeftRadius);
        lens.image.setAttribute("width", width);
        lens.image.setAttribute("height", height);
        lens.image.setAttribute("href", edgeMap(width, height, radius));
        lens.width = width;
        lens.height = height;
        panel.style.setProperty("--lens-filter", lens.url);
      }, lens.width ? 80 : 0);
    }
  });

  function refraction(strength, blur) {
    if (!strength) {
      resize.disconnect();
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
      for (const panel of panels.values()) {
        lenses.set(panel, createLens(panel));
        resize.observe(panel, {box: "border-box"});
      }
    }
    for (const lens of lenses.values()) {
      lens.blur.setAttribute("stdDeviation", String(blur));
      lens.displacement.setAttribute("scale", String(strength * .5));
      lens.mask.setAttribute("values", "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 " + Math.min(1, strength / 65) + " 0 0");
    }
  }

  const blur = sliders.find(input => input.name === "blur");
  const bend = sliders.find(input => input.name === "refraction");
  const highlight = sliders.find(input => input.name === "highlight");

  // Keep the light local to the hovered pane. No idle animation loop, and
  // moving the pointer never changes filter parameters or redraws a map.
  let lightFrame = 0;
  let lightPanel, lightX, lightY;
  function paintLight() {
    lightFrame = 0;
    const rect = lightPanel.getBoundingClientRect();
    lightPanel.style.setProperty("--glint-x", Math.round(lightX - rect.left) + "px");
    lightPanel.style.setProperty("--glint-y", Math.round(lightY - rect.top) + "px");
  }
  function followLight(event) {
    if (!highlight.valueAsNumber || event.pointerType === "touch" || event.buttons || document.hidden) return;
    lightPanel = panels.get(event.currentTarget);
    lightX = event.clientX;
    lightY = event.clientY;
    if (!lightFrame) lightFrame = requestAnimationFrame(paintLight);
  }

  function updateSlider(slider, active) {
    const value = slider.valueAsNumber;
    const label = value + (slider === blur ? " px" : "%");
    slider.nextElementSibling.value = label;
    slider.setAttribute("aria-valuetext", label);
    updateRangeGradient(slider, value / slider.max);
    const property = "--liquid-" + slider.name;
    if (active) root.style.setProperty(property, slider === blur ? value + "px" : String(value / 100));
    else root.style.removeProperty(property);
  }

  function apply(changed = null) {
    const active = toggle.checked && !restricted.matches;
    if (!changed) {
      root.toggleAttribute("data-liquid-glass", active);
      controls.hidden = !active;
      document.querySelector("#liquid-state").textContent = toggle.checked ? "已开启" : "已关闭";
      status.textContent = toggle.checked && restricted.matches ? "系统已启用高对比度或减少透明效果，液态玻璃已暂停。" : "";
      cancelAnimationFrame(lightFrame);
      lightFrame = 0;
      for (const [host, panel] of panels) {
        if (active) host.addEventListener("pointermove", followLight, {passive: true});
        else {
          host.removeEventListener("pointermove", followLight);
          panel.style.removeProperty("--glint-x");
          panel.style.removeProperty("--glint-y");
        }
      }
    }
    for (const slider of changed ? [changed] : sliders) updateSlider(slider, active);
    if (!changed || changed === blur || changed === bend) refraction(active ? bend.valueAsNumber : 0, blur.valueAsNumber);
    reset.disabled = sliders.every(input => input.value === input.defaultValue);
  }

  function save() {
    const settings = {enabled: toggle.checked};
    for (const slider of sliders) settings[slider.name] = slider.valueAsNumber;
    SettingsStore.setJson(key, settings);
  }

  toggle.addEventListener("change", () => { apply(); save(); });
  for (const slider of sliders) {
    slider.addEventListener("input", () => apply(slider));
    slider.addEventListener("change", save);
  }
  reset.addEventListener("click", () => {
    for (const slider of sliders) slider.value = slider.defaultValue;
    apply();
    save();
  });
  restricted.addEventListener("change", () => apply());
  apply();
})();
