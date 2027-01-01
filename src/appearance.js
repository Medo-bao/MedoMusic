/* Small cropped bitmaps keep transitions cheap, including when a rapid
   skip interrupts a crossfade. Audio only drives the decorative layer. */
window.MedoAppearance = {
  createRhythm() {
    const canvas = document.querySelector('.detail-spectrum');
    const pulse = document.querySelector('.detail-pulse');
    const context = canvas.getContext('2d');
    const levels = new Float32Array(32);
    const peaks = new Float32Array(levels.length);
    const sampleInterval = 1000 / 60;
    let input = null, analyser = null, data = null, bins = null;
    let last = 0, nextSample = 0, envelope = 0, bass = 0, ink = null;
    function stop() {
      if (!input) return;
      input.disconnect(analyser);
      input = null;
      levels.fill(0);
      last = nextSample = envelope = bass = 0;
      canvas.classList.remove('live');
      pulse.style.opacity = '0';
    }
    function draw(source, now) {
      if (input && input !== source) stop();
      if (!source || !context || !source.context.createAnalyser) return;
      if (!input) {
        // A passive tap after the fade and DSP. Never connect it to the speakers.
        if (!analyser || analyser.context !== source.context) {
          analyser = source.context.createAnalyser();
          analyser.fftSize = 2048;
          analyser.smoothingTimeConstant = .48;
          analyser.minDecibels = -88;
          analyser.maxDecibels = -12;
          data = new Uint8Array(analyser.frequencyBinCount);
          const resolution = source.context.sampleRate / analyser.fftSize;
          bins = Array.from({ length: levels.length + 1 }, (_, i) =>
            Math.min(data.length, Math.max(i + 1, Math.round(45 * Math.pow(320, i / levels.length) / resolution))));
        }
        source.connect(analyser);
        input = source;
        canvas.classList.add('live');
      }
      const root = document.documentElement;
      const key = root.style.getPropertyValue('--accent') + root.style.getPropertyValue('--accent-secondary');
      if (key !== ink) {
        const style = getComputedStyle(canvas);
        const gradient = context.createLinearGradient(0, 0, canvas.width, 0);
        gradient.addColorStop(0, style.getPropertyValue('--accent').trim());
        gradient.addColorStop(1, style.getPropertyValue('--accent-secondary').trim());
        context.fillStyle = gradient;
        ink = key;
      }
      // Sample the analyser at 60 Hz, then ease the bars and halo on every display frame.
      if (now + .5 >= nextSample) {
        nextSample = (now - nextSample > sampleInterval ? now : nextSample) + sampleInterval;
        analyser.getByteFrequencyData(data);
        bass = 0;
        for (let i = 0; i < peaks.length; i++) {
          let peak = 0;
          for (let k = bins[i]; k < bins[i + 1]; k++) peak = Math.max(peak, data[k]);
          peaks[i] = (peak / 255) ** 2;
          if (i < 5) bass = Math.max(bass, peaks[i]);
        }
      }
      const dt = last ? Math.min(80, now - last) : sampleInterval;
      last = now;
      const attack = 1 - Math.exp(-dt / 32), release = 1 - Math.exp(-dt / 130);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.beginPath();
      for (let i = 0; i < levels.length; i++) {
        levels[i] += (peaks[i] - levels[i]) * (peaks[i] > levels[i] ? attack : release);
        const height = 3 + levels[i] * 40;
        context.roundRect(i * 10 + 2, (44 - height) / 2, 6, height, 3);
      }
      context.fill();
      envelope += (bass - envelope) * (1 - Math.exp(-dt / (bass > envelope ? 45 : 230)));
      pulse.style.opacity = (envelope * .55).toFixed(3);
      pulse.style.transform = `scale(${(1 + envelope * .18).toFixed(3)})`;
    }
    return { draw, stop };
  },

  create({ getCurrentCover, missingArt }) {
    const root = document.documentElement;
    const base = document.querySelector('.detail-artwork-base');
    const incoming = document.querySelector('.detail-artwork-incoming');
    const cache = new Map();
    const hero = document.querySelector('#playlist-hero');
    let heroCover = null;
    let requested = null;
    let request = Promise.resolve(false);
    let generation = 0;
    let transition = null;
    let front = null;
    let behind = null;
    const canvas = () => Object.assign(document.createElement('canvas'), { width: 96, height: 96 });
    const neutral = canvas();
    neutral.getContext('2d').fillStyle = '#89919c';
    neutral.getContext('2d').fillRect(0, 0, 96, 96);
    const fallback = { bitmap: neutral, url: neutral.toDataURL(), color: null, available: false };

    function finish() {
      if (!front) return;
      transition?.cancel();
      transition = null;
      behind = front;
      base.style.backgroundImage = `url("${front.url}")`;
      incoming.style.opacity = '0';
      incoming.style.backgroundImage = 'none';
    }

    function present(next) {
      // Flatten the visible blend before replacing its target. Exactly two DOM
      // layers survive rapid skips; there is no jump to an unfinished target.
      if (transition && behind && front) {
        const snapshot = canvas();
        const context = snapshot.getContext('2d');
        context.drawImage(behind.bitmap, 0, 0);
        context.globalAlpha = Number(getComputedStyle(incoming).opacity);
        context.drawImage(front.bitmap, 0, 0);
        transition.cancel();
        transition = null;
        behind = { bitmap: snapshot, url: snapshot.toDataURL() };
        base.style.backgroundImage = `url("${behind.url}")`;
      }
      const animate = Boolean(front) && !document.hidden && !document.body.classList.contains('background-mode') &&
        document.body.classList.contains('playback-detail-active') && getComputedStyle(incoming.parentElement).display !== 'none';
      front = next;
      root.style.setProperty('--cover-tone', next.color ? `rgb(${next.color.join(' ')})` : 'var(--ambient-fallback)');
      root.style.setProperty('--cover-highlight', next.highlight ? `rgb(${next.highlight.join(' ')})` : 'var(--accent-secondary)');
      root.style.setProperty('--detail-theme', 'var(--cover-tone)');
      if (next.color) root.style.setProperty('--detail-theme-rgb', next.color.join(', '));
      else root.style.removeProperty('--detail-theme-rgb');
      if (!animate) { finish(); return; }
      incoming.style.backgroundImage = `url("${next.url}")`;
      incoming.style.opacity = '0';
      const animation = incoming.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 380, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards'
      });
      transition = animation;
      animation.finished.then(() => { if (transition === animation) finish(); }).catch(() => {});
    }

    // Select a populated hue and a distinct companion instead of averaging
    // opposing colors into grey. Uncolored covers use the user's theme.
    function palette(pixels) {
      const buckets = Array.from({ length: 12 }, () => ({ sum: [0, 0, 0], weight: 0 }));
      for (let i = 0; i < pixels.length; i += 16) {
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        const high = Math.max(r, g, b), low = Math.min(r, g, b);
        const range = high - low, lightness = (high + low) / 2;
        if (range < 16 || lightness < 24 || lightness > 235) continue;
        const hue = high === r ? (g - b) / range : high === g ? 2 + (b - r) / range : 4 + (r - g) / range;
        const bucket = buckets[(Math.round(hue * 2) + 12) % 12];
        const weight = range * (1 - Math.abs(lightness - 128) / 150);
        bucket.sum[0] += r * weight;
        bucket.sum[1] += g * weight;
        bucket.sum[2] += b * weight;
        bucket.weight += weight;
      }
      const primary = buckets.reduce((a, b) => a.weight >= b.weight ? a : b);
      if (!primary.weight) return { color: null, highlight: null };
      const index = buckets.indexOf(primary);
      let secondary = null, best = 0;
      buckets.forEach((bucket, i) => {
        const distance = Math.min(Math.abs(i - index), 12 - Math.abs(i - index));
        if (distance < 2 || bucket.weight < primary.weight * .045) return;
        const score = bucket.weight * distance;
        if (score > best) { best = score; secondary = bucket; }
      });
      const tone = bucket => bucket && bucket.sum.map(channel => Math.round(32 + .76 * channel / bucket.weight));
      return { color: tone(primary), highlight: tone(secondary) };
    }

    async function setHero(cover) {
      if (cover === heroCover) return;
      heroCover = cover;
      hero.style.removeProperty('--hero-tone');
      hero.style.removeProperty('--hero-highlight');
      if (!cover) return;
      const result = await decode(cover).catch(() => fallback);
      if (cover !== heroCover || !result.color) return;
      hero.style.setProperty('--hero-tone', `rgb(${result.color.join(' ')})`);
      if (result.highlight) hero.style.setProperty('--hero-highlight', `rgb(${result.highlight.join(' ')})`);
    }

    async function decode(cover) {
      if (!cover || cover === missingArt) return fallback;
      if (cache.has(cover)) return cache.get(cover);
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.src = cover;
      await image.decode();
      try {
        const bitmap = canvas();
        const context = bitmap.getContext('2d', { willReadFrequently: true });
        context.fillStyle = '#89919c';
        context.fillRect(0, 0, 96, 96);
        const side = Math.min(image.naturalWidth, image.naturalHeight);
        context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 96, 96);
        const pixels = context.getImageData(0, 0, 96, 96).data;
        const colors = palette(pixels);
        // Blur the small bitmap once. The whole-window transition only blends two textures.
        const softened = canvas();
        // Exporting this tiny bitmap immediately should not wait for GPU readback.
        const tone = softened.getContext('2d', { willReadFrequently: true });
        tone.drawImage(neutral, 0, 0);
        tone.filter = 'blur(12px) saturate(.86)';
        tone.drawImage(bitmap, -24, -24, 144, 144);
        const result = { bitmap: softened, url: softened.toDataURL(), ...colors, available: true };
        cache.set(cover, result);
        if (cache.size > 96) cache.delete(cache.keys().next().value);
        return result;
      } catch {
        // A decoded image is still valid artwork when canvas sampling/export
        // fails. Only the atmosphere falls back; keep the original cover visible.
        return { ...fallback, available: true };
      }
    }

    function setCover(cover = missingArt) {
      cover ||= missingArt;
      if (cover === requested) return request;
      requested = cover;
      const token = ++generation;
      request = decode(cover).catch(() => fallback).then(result => {
        if (token === generation && (getCurrentCover() || missingArt) === cover) present(result);
        return result.available;
      });
      return request;
    }
    present(fallback);
    return { setCover, setHero, finish };
  }
};
