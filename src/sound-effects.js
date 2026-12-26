// SPDX-License-Identifier: LicenseRef-MITNC-1.0
/*
 * Original MedoMusic full-rate DSP stages:
 * 4x/2x polyphase half-band oversampled harmonic exciter, double-precision SVF EQ,
 * stereo room, stereo width and independent sample and true-peak protection.
 */
(function installSoundEffects(root) {
  const dsp = typeof module !== 'undefined' && module.exports ? require('./sound-core.js') : root.MedoDSP;
  const { bound, ControlRamp, masterGain, balanceGain } = dsp;

  // Odd polyphase branch of a half-band FIR. The other phase is a pure
  // delay. The two symmetric filters together delay by taps input samples.
  function halfBand(taps, windowFn = w => .42 + .5 * Math.cos(w) + .08 * Math.cos(2 * w)) {
    const h = new Float64Array(taps / 2);
    let sum = 0;
    for (let i = 0; i < h.length; i++) {
      const x = Math.PI * (i + .5 - taps / 2);
      const w = 2 * x / taps;
      sum += h[i] = Math.sin(x) / x * windowFn(w);
    }
    return h.map(v => v / (2 * sum));
  }
  // The outer transition band falls inside the audible octave at 44.1/48 kHz.
  // Compensate its group delay on the direct and audition paths.
  const narrowBand = halfBand(64), wideBand = halfBand(32), innerBand = halfBand(8);
  const outerBand = rate => rate >= 40000 && rate <= 48000 ? narrowBand : wideBand;

  // Odd fifth-order soft clip. The slope and curvature both reach zero
  // at the ends, so increasing drive cannot fold the transfer back on itself.
  function excite(sample) {
    const x = bound(sample, -2, 2), x2 = x * x;
    return x * (1 + x2 * (x2 / 80 - 1 / 6));
  }

  class HarmonicStage {
    constructor(filter, inner = null) {
      this.h = filter;
      this.h0 = filter[0]; this.h1 = filter[1]; this.h2 = filter[2]; this.h3 = filter[3];
      this.inner = inner;
      const n = filter.length * 2;
      this.up = new Float64Array(n);
      this.down = new Float64Array(n);
      this.even = new Float64Array(n / 2);
      this.pos = 0;
    }
    reset() {
      this.up.fill(0); this.down.fill(0); this.even.fill(0);
      this.pos = 0; this.inner?.reset();
    }
    filter(data, pos) {
      const mask = data.length - 1, h = this.h;
      let v = 0;
      for (let i = 0; i < h.length; i++)
        v += h[i] * (data[(pos - i) & mask] + data[(pos + 1 + i) & mask]);
      return v;
    }
    // The second half-band is always a four-pair terminal stage. Keep it
    // out of the recursive dispatch in the oversampled inner loop.
    terminal(x) {
      const p = this.pos, u = this.up, d = this.down, i = p & 3;
      u[p] = x;
      const odd = this.h0 * (u[p] + u[(p+1)&7]) + this.h1 * (u[(p-1)&7] + u[(p+2)&7])
        + this.h2 * (u[(p-2)&7] + u[(p+3)&7]) + this.h3 * (u[(p-3)&7] + u[(p+4)&7]);
      const filtered = this.h0 * (d[(p-1)&7] + d[p]) + this.h1 * (d[(p-2)&7] + d[(p+1)&7])
        + this.h2 * (d[(p-3)&7] + d[(p+2)&7]) + this.h3 * (d[(p-4)&7] + d[(p+3)&7]);
      const result = .5 * (this.even[i] + filtered);
      this.even[i] = excite(u[(p-4)&7]);
      d[p] = excite(odd);
      this.pos = (p + 1) & 7;
      return result;
    }
    process(x) {
      const n = this.h.length, mask = 2 * n - 1, pos = this.pos;
      this.up[pos] = x;
      const a = this.up[(pos - n) & mask], b = this.filter(this.up, pos);
      const index = pos & (n - 1);
      const result = .5 * (this.even[index] + this.filter(this.down, (pos - 1) & mask));
      this.even[index] = this.inner ? this.inner.terminal(a) : excite(a);
      this.down[pos] = this.inner ? this.inner.terminal(b) : excite(b);
      this.pos = (pos + 1) & mask;
      return result;
    }
  }

  // Exciter gain alone cannot predict the final treble after the room and
  // stereo shelves. Listen to that mix and attenuate only the noisy band.
  // This is part of clarity: a zero control leaves the mix unmodified.
  class DeEsser {
    constructor(rate) {
      // A single smooth shelf avoids digging a second narrow dip at 7 kHz
      // while leaving the top octave disproportionately bright.
      const g = Math.tan(Math.PI * Math.min(4750 / rate, .34));
      this.scale = 1 / (1 + g);
      this.step = 2 * g;
      // Keep the prediction interval near 21 us even at 96 and 192 kHz.
      this.lag = Math.max(1, Math.round(rate / 48000));
      this.recent = new Float64Array(2 * this.lag);
      this.older = new Float64Array(2 * this.lag);
      this.smooth = -Math.expm1(-1 / (.0012 * rate));
      this.attack = -Math.expm1(-1 / (.00055 * rate));
      this.release = -Math.expm1(-1 / (.025 * rate));
      this.reset();
    }
    reset() {
      this.recent.fill(0);
      this.older.fill(0);
      this.pos = this.lowL = this.lowR = 0;
      this.bandL = this.bandR = this.crossL = this.crossR = 0;
      this.power = this.change = this.reduction = 0;
    }
    process(left, right, control) {
      const { recent, older, scale, step, smooth, attack, release } = this;
      let { pos, lowL, lowR, power, bandL, bandR, change, crossL, crossR, reduction } = this;
      const average = right ? .5 : 1;
      const depth = .465 * control.target / (control.target + .2);
      for (let i = 0; i < left.length; i++) {
        const l = left[i], r = right ? right[i] : 0;
        const bl = (l - lowL) * scale, br = (r - lowR) * scale;
        lowL += step * bl;
        lowR += step * br;

        // For a sustained note, (x[n] + x[n-2d])/2 is a constant times
        // x[n-d]. Subtract its least-squares fit so a bright pitched note
        // doesn't trigger the same reduction as a consonant or cymbal.
        const ml = recent[pos], mr = recent[pos + 1];
        const dl = .5 * (bl + older[pos]) - ml;
        const dr = .5 * (br + older[pos + 1]) - mr;
        older[pos] = ml; older[pos + 1] = mr;
        recent[pos] = bl; recent[pos + 1] = br;
        pos += 2;
        if (pos === recent.length) pos = 0;
        // Fit each ear separately. Two stable notes panned apart have
        // different predictors. Share only the resulting attenuation.
        bandL += smooth * (ml * ml - bandL);
        crossL += smooth * (ml * dl - crossL);
        let predictable = crossL * crossL / (bandL + 1e-16);
        if (right) {
          bandR += smooth * (mr * mr - bandR);
          crossR += smooth * (mr * dr - crossR);
          predictable += crossR * crossR / (bandR + 1e-16);
        }
        change += smooth * (dl * dl + dr * dr - change);
        power += smooth * (l * l + r * r - power);
        // Ignore the noise floor. Reference the knee to the mix so a loud
        // passage alone does not cause a sustained high-frequency cut.
        const noise = Math.max(0, average * (change - predictable) - .000015);
        const target = noise / (noise + .00026 + .0035 * average * power);
        reduction += (target > reduction ? attack : release) * (target - reduction);
        // One envelope and one gain for the pair. Do not change master
        // gain, add a lookahead delay or join the two output limiters.
        let cut = depth * reduction;
        if (i < control.count) {
          const drive = control.at(i);
          cut = .465 * drive / (drive + .2) * reduction;
        }
        left[i] = l - cut * bl;
        if (right) right[i] = r - cut * br;
      }
      this.pos = pos;
      this.lowL = lowL; this.lowR = lowR;
      this.bandL = bandL; this.bandR = bandR;
      this.crossL = crossL; this.crossR = crossR;
      this.power = power; this.change = change; this.reduction = reduction;
    }
  }

  class MusicClarity {
    static delayFor(rate) {
      return outerBand(rate).length * 2 + (rate <= 48000 ? innerBand.length : 0);
    }
    constructor(rate) {
      // Two-integrator Butterworth high-pass at 1.8 kHz. Each ear has
      // independent double-precision history at the actual device rate.
      const g = Math.tan(Math.PI * Math.min(1800 / rate, .45));
      this.step = 2 * g;
      this.feedback = g + Math.SQRT2;
      this.scale = 1 / (1 + g * this.feedback);
      this.band = new Float64Array(2);
      this.low = new Float64Array(2);
      // The exciter returns the fundamental as well as harmonics. Isolate
      // sibilants on its send so bright consonants don't get a second boost.
      const w = 2 * Math.PI * Math.min(7300 / rate, .4);
      const alpha = Math.sin(w) / (2 * .68);
      this.sibilanceGain = alpha / (1 + alpha);
      this.sibilanceA1 = -2 * Math.cos(w) / (1 + alpha);
      this.sibilanceA2 = (1 - alpha) / (1 + alpha);
      this.sibilance = new Float64Array(4);
      this.integrate = -Math.expm1(-1 / (.0015 * rate));
      this.attack = -Math.expm1(-1 / (.002 * rate));
      this.release = -Math.expm1(-1 / (.035 * rate));
      this.power = this.reduction = 0;
      this.deEsser = new DeEsser(rate);
      this.stages = [0, 1].map(() => new HarmonicStage(outerBand(rate),
        rate <= 48000 ? new HarmonicStage(innerBand) : null));
    }
    reset() {
      this.band.fill(0);
      this.low.fill(0);
      this.sibilance.fill(0);
      this.deEsser.reset();
      this.power = this.reduction = 0;
      for (const stage of this.stages) stage.reset();
    }
    presence(input, channel) {
      const band = this.band[channel];
      const high = (input - this.low[channel] - this.feedback * band) * this.scale;
      this.band[channel] += this.step * high;
      this.low[channel] += .5 * this.step * (band + this.band[channel]);
      // Blend the band output into the exciter send. This gives the
      // presence range a gentle shelf instead of a dip below the crossover.
      return high + .325 * (band + this.band[channel]);
    }
    sibilant(presence, channel) {
      const i = channel * 2, state = this.sibilance;
      const send = this.sibilanceGain * presence;
      const sibilant = send + state[i];
      state[i] = state[i + 1] - this.sibilanceA1 * sibilant;
      state[i + 1] = -send - this.sibilanceA2 * sibilant;
      return sibilant;
    }
    process(left, right, delayL, delayR, index, control) {
      let { power, reduction } = this;
      const stageL = this.stages[0], stageR = this.stages[1];
      for (let i = 0; i < left.length; i++) {
        const l = left[i], r = right ? right[i] : 0;
        const pL = this.presence(l, 0), pR = right ? this.presence(r, 1) : 0;
        const sL = this.sibilant(pL, 0), sR = right ? this.sibilant(pR, 1) : 0;
        // Share one envelope across each pair, even for opposite polarity.
        // A bounded soft knee around -27 dBFS band RMS. A short linear
        // range with hard endpoints can make a louder consonant come out
        // quieter at high drive. The dry signal never passes through it.
        power += this.integrate * (Math.max(sL * sL, sR * sR) - power);
        const squared = power * power;
        const target = .9 * squared / (squared + .002 ** 2);
        reduction += (target > reduction ? this.attack : this.release) * (target - reduction);
        const drive = control.at(i);
        // At higher drive, spread some of the correction across the whole
        // exciter send. This keeps both shoulders of the sibilance band
        // connected instead of accentuating them as the centre backs off.
        const blend = .34 * drive * drive / (drive * drive + .4);
        const sendL = pL - reduction * (sL + blend * (pL - sL));
        left[i] = delayL[index] + .55 * stageL.process(sendL * drive);
        delayL[index] = l;
        if (right) {
          const sendR = pR - reduction * (sR + blend * (pR - sR));
          right[i] = delayR[index] + .55 * stageR.process(sendR * drive);
          delayR[index] = r;
        }
        if (++index === delayL.length) index = 0;
      }
      this.power = power;
      this.reduction = reduction;
    }
  }

  function dynamicsGain(percent) {
    const x = bound(percent, 0, 100) / 100;
    // Smooth early lift around 8%, with 6.2 dB of additional travel.
    // Normalizing the soft knee keeps the endpoint at +11.6 dB.
    const knee = .077 ** 2;
    const lift = (1 + knee) * x * x / (x * x + knee);
    return masterGain(5.4 * lift + 6.2 * x);
  }

  // Calibrated high-band side boost in dB. The mid shelf below responds
  // independently to the amount of stereo content in the recording.
  function widthBoost(percent) {
    const x = bound(percent, 0, 100);
    const db = x <= 14 ? 2.5255 * x / 14 : x <= 50
      ? 2.5255 + (7.2416 - 2.5255) * (x - 14) / 36
      : 7.2416 + (11.8747 - 7.2416) * (x - 50) / 50;
    return masterGain(db) - 1;
  }
  const fullWidth = widthBoost(100);

  // State-variable bell with double-precision integrators. At 192 kHz the
  // low bands lose accuracy if the pole coefficients are rounded to float32.
  const Q_RANGE = Object.freeze({min: .3, max: 8, default: Math.SQRT2});
  function bandQ(value) {
    // Restore the original octave bandwidth after an AudioParam float32 round trip.
    if (!Number.isFinite(value) || value === Math.fround(Q_RANGE.default)) return Q_RANGE.default;
    return bound(value, Q_RANGE.min, Q_RANGE.max);
  }

  class BellBand {
    constructor(rate, quality) {
      this.rate = rate;
      this.quality = quality;
      this.state = new Float64Array(16);
      this.level = new ControlRamp(rate);
      this.damping = new ControlRamp(rate);
      this.tuning = new ControlRamp(rate);
      this.amount = 0;
    }
    reset() { this.state.fill(0); this.level.reset(); this.damping.reset(); this.tuning.reset(); }
    set(frequency, db, quality = this.quality) {
      if (this.frequency === frequency && this.db === db && this.quality === quality) return;
      this.quality = quality;
      this.frequency = frequency;
      this.db = db;
      if (!db || !(frequency > 0 && frequency < this.rate / 2)) {
        // Keep the last filter valid until the wet signal has faded out.
        this.amount = 0;
        return;
      }
      const a = 10 ** (db / 40), g = Math.tan(Math.PI * frequency / this.rate);
      const k = 1 / (a * this.quality);
      this.g = g;
      this.k = k;
      this.a1 = 1 / (1 + g * (g + k));
      this.a2 = g * this.a1;
      this.a3 = g * this.a2;
      this.amount = k * (a * a - 1);
    }
    process(output, routing) {
      const channels = output.length, frames = output[0].length;
      const surround = channels === 6 || channels === 8;
      const level = this.level;
      level.prepare(this.amount, frames);
      if (!level.count && !this.amount) return;
      const a1 = this.a1, a2 = this.a2, a3 = this.a3, state = this.state;
      const damping = this.damping, tuning = this.tuning;
      damping.prepare(this.k, frames);
      // Glide the integrator coefficient with the gain and Q. A live center
      // edit otherwise retunes stored energy in a single sample.
      tuning.prepare(this.g, frames);
      const steady = !level.count && !damping.count && !tuning.count;
      const amt = level.target;
      for (let ch = 0; ch < channels; ch++) {
        if (routing === 'bass') {
          if (ch >= 2 && !(surround && ch === 3)) continue;
        } else if (surround && (ch === 3) !== (routing === 'lfe')) continue;
        const data = output[ch], index = ch * 2;
        let s1 = state[index], s2 = state[index + 1];
        if (steady) {
          for (let i = 0; i < frames; i++) {
            const x = data[i], v = x - s2;
            const band = a1 * s1 + a2 * v;
            const low = s2 + a2 * s1 + a3 * v;
            s1 = 2 * band - s1;
            s2 = 2 * low - s2;
            data[i] = x + amt * band;
          }
        } else {
          for (let i = 0; i < frames; i++) {
            const x = data[i], v = x - s2;
            const g = tuning.at(i);
            const coeff = 1 / (1 + g * (g + damping.at(i)));
            const band = coeff * (s1 + g * v);
            const low = s2 + g * band;
            s1 = 2 * band - s1;
            s2 = 2 * low - s2;
            data[i] = x + level.at(i) * band;
          }
        }
        state[index] = Math.abs(s1) < 1e-30 ? 0 : s1;
        state[index + 1] = Math.abs(s2) < 1e-30 ? 0 : s2;
      }
      if (!this.amount && !level.left) {
        this.state.fill(0);
        damping.reset();
        tuning.reset();
      }
    }
  }

  class MusicEqualizer {
    constructor(rate) {
      // Octave-spaced centers (31 Hz to 16 kHz). The edges of each band
      // are the geometric midpoints to its neighbors, so Q = sqrt(2).
      this.bands = Array.from({length: 10}, () => new BellBand(rate, Math.SQRT2));
      // Cover both the kick fundamental and upper bass without lifting DC.
      this.bass = new BellBand(rate, 1.6);
      this.left = new ControlRamp(rate);
      this.right = new ControlRamp(rate);
    }
    reset() {
      for (const band of this.bands) band.reset();
      this.bass.reset();
      this.left.reset();
      this.right.reset();
    }
    setBand(i, frequency, db, q) { this.bands[i].set(frequency, db, bandQ(q)); }
    process(output, settings) {
      for (let i = 0; i < this.bands.length; i++) this.bands[i].process(output, i < 2 ? 'lfe' : 'main');
      const db = settings.masterGain || 0;
      const pan = output.length === 2 ? settings.balance || 0 : 0;
      const frames = output[0].length;
      if (this.pan !== pan) {
        this.pan = pan;
        this.trim = balanceGain(pan);
      }
      if (this.db !== db) {
        this.db = db;
        this.master = masterGain(db);
      }
      this.left.prepare(this.master * this.trim.left, frames);
      this.right.prepare(this.master * this.trim.right, frames);
      for (let ch = 0; ch < output.length; ch++) {
        const gain = ch === 1 ? this.right : this.left;
        if (!gain.count && gain.target === 1) continue;
        const data = output[ch];
        if (!gain.count) {
          const g = gain.target;
          for (let i = 0; i < frames; i++) data[i] *= g;
        } else {
          for (let i = 0; i < frames; i++) data[i] *= gain.at(i);
        }
      }
    }
    processBass(output, settings) {
      this.bass.set(90, settings.bass || 0);
      this.bass.process(output, 'bass');
    }
  }

  // Drive the response preview from the same band coefficients as playback.
  function eqResponse(rate, centers, gains, q) {
    const eq = new MusicEqualizer(rate);
    centers.forEach((hz, i) => eq.setBand(i, hz, gains[i], q?.[i]));
    return frequency => {
      const t = Math.tan(Math.PI * frequency / rate);
      let power = 1;
      for (const b of eq.bands) {
        if (!b.amount) continue;
        const real = (b.g * b.g - t * t) ** 2;
        const v = b.g * t;
        power *= (real + ((b.k + b.amount) * v) ** 2) / (real + (b.k * v) ** 2);
      }
      return 10 * Math.log10(Math.max(power, 1e-16));
    };
  }

  // Short all-pass sections spread a transient before it enters the late
  // field. Each input has its own delays, including for pure side signals.
  class RoomDiffuser {
    constructor(length, gain) {
      this.line = new Float32Array(length);
      this.gain = gain;
      this.index = 0;
    }
    reset() { this.line.fill(0); this.index = 0; }
    process(input) {
      const output = this.line[this.index] - this.gain * input;
      this.line[this.index] = input + this.gain * output;
      if (++this.index === this.line.length) this.index = 0;
      return output;
    }
  }

  // Wet return only. Delay lengths stay fixed while editing the room so
  // the slider can change decay without retuning notes or splicing tails.
  class MusicReverb {
    constructor(rate) {
      const samples = ms => Math.max(1, Math.round(rate * ms / 1000));
      const pole = hz => 1 - Math.exp(-2 * Math.PI * hz / rate);
      this.highpass = pole(155);
      this.lowpass = pole(9800);
      this.damping = pole(5700);
      this.taps = [7.3, 11.9, 14.7, 18.2, 22.6, 27.9].map(samples);
      const size = 2 ** Math.ceil(Math.log2(samples(28) + 1));
      this.mask = size - 1;
      this.left = new Float32Array(size);
      this.right = new Float32Array(size);
      this.diffL1 = new RoomDiffuser(samples(2.31), .62);
      this.diffL2 = new RoomDiffuser(samples(4.37), -.53);
      this.diffR1 = new RoomDiffuser(samples(3.19), .62);
      this.diffR2 = new RoomDiffuser(samples(5.21), -.53);

      // Eight unequal feedback delays. The previous sample of the damped
      // return contributes one sample to each round trip. Interpolate loop
      // gains for nominal 0.42–1.75 s decay, always below unity.
      const lengths = [23.33, 27.17, 29.81, 32.63, 36.71, 39.41, 43.97, 49.13].map(samples);
      // One write cursor and contiguous storage for the eight returns.
      const stride = 2 ** Math.ceil(Math.log2(Math.max(...lengths)));
      this.lineMask = stride - 1;
      this.lines = new Float32Array(8 * stride);
      this.offsets = Int32Array.from(lengths, (_, i) => i * stride);
      this.lags = Int32Array.from(lengths, n => n - 1);
      this.short = Float64Array.from(lengths, n => .001 ** (n / (rate * .42)));
      this.range = Float64Array.from(lengths, (n, i) => .001 ** (n / (rate * 1.75)) - this.short[i]);
      this.filtered = new Float64Array(8);
      this.mix = new Float64Array(8);
      this.reset();
    }
    reset() {
      this.pos = this.bassL = this.bassR = this.toneL = this.toneR = 0;
      this.left.fill(0); this.right.fill(0);
      this.diffL1.reset(); this.diffL2.reset();
      this.diffR1.reset(); this.diffR2.reset();
      this.lines.fill(0);
      this.cursor = 0;
      this.filtered.fill(0);
    }
    processStereo(l, r, pair, level) {
      // Band-limit the room send only. Keep the first arrivals symmetric
      // for a centered source, with later, quieter cross-ear reflections.
      this.bassL += this.highpass * (l - this.bassL);
      this.bassR += this.highpass * (r - this.bassR);
      this.toneL += this.lowpass * (l - this.bassL - this.toneL);
      this.toneR += this.lowpass * (r - this.bassR - this.toneR);
      const a = this.left, b = this.right, p = this.pos, mask = this.mask, t = this.taps;
      a[p] = this.toneL; b[p] = this.toneR;
      this.pos = (p + 1) & mask;
      const i0 = (p - t[0]) & mask, i1 = (p - t[1]) & mask, i2 = (p - t[2]) & mask;
      const i3 = (p - t[3]) & mask, i4 = (p - t[4]) & mask, i5 = (p - t[5]) & mask;
      const earlyL = .32*a[i0] + .15*b[i1] - .18*a[i2] + .11*b[i3] + .13*a[i4] - .09*b[i5];
      const earlyR = .32*b[i0] + .15*a[i1] - .18*b[i2] + .11*a[i3] + .13*b[i4] - .09*a[i5];

      // Normalized 8x8 Hadamard feedback preserves energy before damping.
      // Two orthogonal rows also provide separate stereo return signals.
      const f = this.filtered, m = this.mix;
      const a0 = f[0]+f[1], a1 = f[0]-f[1], a2 = f[2]+f[3], a3 = f[2]-f[3];
      const a4 = f[4]+f[5], a5 = f[4]-f[5], a6 = f[6]+f[7], a7 = f[6]-f[7];
      const b0 = a0+a2, b1 = a1+a3, b2 = a0-a2, b3 = a1-a3;
      const b4 = a4+a6, b5 = a5+a7, b6 = a4-a6, b7 = a5-a7;
      m[0] = b0+b4; m[1] = b1+b5; m[2] = b2+b6; m[3] = b3+b7;
      m[4] = b0-b4; m[5] = b1-b5; m[6] = b2-b6; m[7] = b3-b7;
      const scale = Math.SQRT1_2 * .5;
      const late = scale * (.66 + .16 * level);
      pair[0] = earlyL + late * m[4];
      pair[1] = earlyR + late * m[7];

      const x = .5 * this.diffL2.process(this.diffL1.process(this.toneL));
      const y = .5 * this.diffR2.process(this.diffR1.process(this.toneR));
      const lines = this.lines, cursor = this.cursor, lineMask = this.lineMask;
      this.cursor = (cursor + 1) & lineMask;
      for (let i = 0; i < 8; i++) {
        const offset = this.offsets[i];
        const send = (i & 1) ? y : x;
        const gain = this.short[i] + level * this.range[i];
        f[i] += this.damping * (lines[offset + ((cursor - this.lags[i]) & lineMask)] - f[i]);
        lines[offset + cursor] = ((i & 2) ? -send : send) + gain * scale * m[i];
      }
    }
  }

  class StereoWidth {
    constructor(rate) {
      // Fixed Butterworth poles keep bass near unity even at full width.
      // The slider only changes the shelf mix, never the filter state.
      this.g = Math.tan(Math.PI * 300 / rate);
      this.k = this.g + Math.SQRT2;
      this.scale = 1 / (1 + this.g * this.k);
      this.smoothing = 1 - Math.exp(-1 / (.025 * rate));
      this.bodySmoothing = 1 - Math.exp(-1 / (.09 * rate));
      this.fade = 1 - Math.exp(-1 / (.008 * rate));
      this.reset();
    }
    reset() {
      this.bandL = this.bandR = this.lowL = this.lowR = 0;
      this.powerL = this.powerR = this.cross = this.weight = this.bodyPower = this.sideActivity = 0;
    }
    process(left, right, intensity, pair) {
      const g = this.g;
      const highL = (left - this.k * this.bandL - this.lowL) * this.scale;
      const highR = (right - this.k * this.bandR - this.lowR) * this.scale;
      const bandL = this.bandL + g * highL, bandR = this.bandR + g * highR;
      this.bandL += 2 * g * highL; this.bandR += 2 * g * highR;
      this.lowL += 2 * g * bandL; this.lowR += 2 * g * bandR;

      // Detect width in the affected band so a centered kick cannot mask
      // anti-phase treble. Distinguish independent stereo from a silent ear.
      this.powerL += this.smoothing * (highL * highL - this.powerL);
      this.powerR += this.smoothing * (highR * highR - this.powerR);
      this.cross += this.smoothing * (highL * highR - this.cross);
      const total = this.powerL + this.powerR;
      const power = total + 1e-18;
      const correlation = 2 * this.cross / power;
      const balance = 16 * Math.min(this.powerL, this.powerR) / power;
      // A modest setting can use more of a partially correlated mix. Keep
      // the full guard for aggressive boosts, hard pans and inverted stereo.
      const span = .55 + .35 * Math.min(1, intensity * .5);
      const x = Math.max(0, Math.min(1, balance, (correlation + .4) / span));
      this.weight += this.fade * (x * x * (3 - 2 * x) - this.weight);

      // A strong centered bass line masks the stereo field. Restore some
      // upper-band contrast only when there is room on the width control.
      // The phase guard above remains independent of the bass detector.
      const body = this.lowL + this.lowR;
      this.bodyPower += this.bodySmoothing * (.5 * body * body - this.bodyPower);
      const share = this.bodyPower / (this.bodyPower + power);
      const support = Math.min(.75, Math.max(0, (share - .1) * 1.2));
      const boost = intensity * (1 + support * (1 - intensity / fullWidth));
      const gain = boost * this.weight / (1 + boost * (1 - this.weight));
      // The side share is E[(L-R)^2] / (2*total). Fade in the mid cut
      // over the first 1/16 of stereo energy. Dual mono needs no cut.
      const activity = Math.max(0, Math.min(1, 8 * (total - 2 * this.cross) / power));
      this.sideActivity += this.fade * (activity - this.sideActivity);
      // Use the phase-guarded gain for both shelves. The mid cut starts
      // at a quarter of the side lift and reaches about 3 dB at full width.
      const cut = this.sideActivity * gain / (4 + 2 * gain);
      // For high-band gain G, combine low + sqrt(2G)*band + G*high.
      // Both shelves share the 300 Hz poles and leave the low end in place.
      const sideTilt = Math.SQRT2 * (Math.sqrt(1 + gain) - 1);
      const midTilt = Math.SQRT2 * (1 - Math.sqrt(1 - cut));
      const extra = .5 * (gain * (highL - highR) + sideTilt * (bandL - bandR));
      const trim = .5 * (cut * (highL + highR) + midTilt * (bandL + bandR));
      pair[0] = left + extra - trim;
      pair[1] = right - extra - trim;
    }
  }

  // Match the Float32 bus precision so sliding sums of overages return
  // to zero exactly, even on a long stream.
  const peakCeiling = Math.fround(masterGain(-.3));
  const peakDelay = rate => Math.max(1, Math.floor(.00075 * rate));
  const peakDecay = rate => Math.exp(-1 / (.01018 * rate));

  // Monotone queue of overages. The window includes both the incoming
  // frame and the one leaving the lookahead, across render boundaries.
  class PeakWindow {
    constructor(delay) {
      this.peaks = new Float32Array(delay + 1);
      this.times = new Float64Array(delay + 1);
      this.reset();
    }
    reset() { this.head = this.tail = 0; }
    excess(index, magnitude) {
      const { peaks, times } = this, size = peaks.length;
      let { head, tail } = this;
      if (head < tail && times[head % size] <= index - size) head++;
      if (magnitude > peakCeiling) {
        while (tail > head && peaks[(tail - 1) % size] <= magnitude) tail--;
        peaks[tail % size] = magnitude;
        times[tail++ % size] = index;
      }
      this.head = head; this.tail = tail;
      return head < tail ? peaks[head % size] - peakCeiling : 0;
    }
  }

  // The fast limiter always covers the current crest. Add a slower floor only
  // for repeated overload, where gain following individual bass cycles would
  // modulate the rest of the mix. Measure time in audio frames, not callbacks.
  class SustainedRelease {
    constructor(rate, truePeak = false) {
      this.stride = Math.max(1, Math.round(.002 * rate));
      this.lowpass = truePeak ? 0 : -Math.expm1(-2 * Math.PI * 180 / rate);
      this.attack = -Math.expm1(-1 / (.003 * rate));
      this.fastRelease = -Math.expm1(-1 / (.004 * rate));
      this.slowRelease = -Math.expm1(-1 / (.015 * rate));
      this.bassRelease = -Math.expm1(-1 / (.055 * rate));
      // One dated maximum per 2 ms. A falling edge can never restart a
      // hold. The oldest maximum expires even if quieter peaks continue.
      const history = truePeak ? 50 : 64;
      this.peaks = new PeakWindow(history - 1);
      // A kick can ride on top of an already overloaded bass line. Require
      // a comparable crest at least 10 ms earlier before deepening the slow
      // floor. Adjacent bins of the same attack do not confirm each other.
      this.pending = new Float32Array(5);
      this.support = new PeakWindow(history - this.pending.length - 1);
      this.energy = new Float64Array(50);
      this.bass = new Float64Array(50);
      this.activity = new Uint32Array(50);
      this.reset();
    }
    reset() {
      this.peaks.reset();
      this.pending.fill(0);
      this.support.reset();
      this.energy.fill(0);
      this.bass.fill(0);
      this.activity.fill(0);
      this.low = this.power = this.lowPower = this.hot = 0;
      this.sum = this.lowSum = this.totalHot = this.recentPower = 0;
      this.index = this.gap = this.hits = this.span = 0;
      this.peak = this.target = this.extra = 0;
      this.remaining = this.stride;
      this.release = this.fastRelease;
    }
    update() {
      const slot = this.index % this.energy.length;
      this.sum += this.power - this.energy[slot];
      this.lowSum += this.lowPower - this.bass[slot];
      this.totalHot += this.hot - this.activity[slot];
      this.energy[slot] = this.power;
      this.bass[slot] = this.lowPower;
      this.activity[slot] = this.hot;
      this.recentPower += .25 * (this.power - this.recentPower);
      const pin = this.index % this.pending.length;
      // Allow unequal bass crests to recur. Scale only the excess over the
      // ceiling so a slight overload cannot validate a much louder kick.
      const supported = peakCeiling + 1.8 * this.support.excess(this.index, this.pending[pin]);
      this.pending[pin] = this.peak;
      const maximum = this.peaks.excess(this.index++, Math.min(this.peak, supported));
      if (this.hot) {
        this.span = this.span ? Math.min(60, this.span + this.gap + 1) : 1;
        this.hits = Math.min(10, this.hits + 1);
        this.gap = 0;
      } else if (this.span) {
        this.gap++;
      }
      // Require separated evidence over at least 32 ms. Build up the
      // depth and recovery time gradually for longer, denser passages.
      const duration = bound((this.span - 16) / 32, 0, 1);
      const strength = duration * bound((this.hits - 4) / 5, 0, 1);
      const bassShare = this.lowSum / Math.max(this.sum, 1e-12);
      const low = bound((bassShare - .36) / .28, 0, 1) *
        bound(this.lowSum / (this.stride * this.energy.length * .05), 0, 1);
      // Sparse crests in ongoing bass may be separated by a complete
      // low-frequency cycle. Do not carry this history across a pause.
      const faded = this.gap > 3 && this.recentPower * this.energy.length < .1 * this.sum;
      const interval = 15 + 37 * low;
      if (faded || this.gap > 3 + (interval - 3) * strength) {
        this.target = 0;
        this.release = this.fastRelease + strength * (this.slowRelease - this.fastRelease);
        if (this.span && (faded || this.gap > interval)) {
          this.span = this.hits = this.gap = 0;
          this.peaks.reset();
          this.pending.fill(0);
          this.support.reset();
        }
      } else if (this.hot && strength > 0) {
        // Reserve the deepest smoothing for sustained bass. The last
        // guard sees only residual inter-sample overload and needs less.
        const duty = this.totalHot / (this.stride * this.activity.length);
        const depth = this.lowpass ? .35 + 4 * low * Math.min(1, Math.sqrt(duty / .022)) : .5;
        this.target = strength * Math.min(maximum, peakCeiling * (masterGain(depth) - 1));
        // Reduce modulation between unequal bass crests only while
        // overload persists. A fading note takes the shorter route above.
        this.release = this.slowRelease + low * strength * (this.bassRelease - this.slowRelease);
      }
      this.power = this.lowPower = this.hot = this.peak = 0;
      this.remaining = this.stride;
    }
    follow(sample, demand) {
      if (this.lowpass) {
        this.low += this.lowpass * (sample - this.low);
        this.power += sample * sample;
        this.lowPower += this.low * this.low;
      }
      // Ignore interpolation roundoff on a flat, already limited crest.
      // The fast detector still protects every overage, including this margin.
      if (demand > peakCeiling * 1.001) {
        this.peak = Math.max(this.peak, demand);
        this.hot++;
      }
      if (--this.remaining === 0) this.update();
      if (this.target > this.extra) {
        if (this.gap < 3) this.extra += this.attack * (this.target - this.extra);
      } else if (this.extra) {
        this.extra += this.release * (this.target - this.extra);
        if (this.extra < 1e-10) this.extra = 0;
      }
      return this.extra;
    }
  }

  function limited(sample, fast, extra) {
    const level = Math.max(fast, peakCeiling + extra);
    return level > peakCeiling ? sample * (peakCeiling / level) : sample;
  }

  // Only relax the deeper slow floor when both sides need it. Never turn
  // down the other channel or reduce either independent fast envelope.
  function limitPair(left, right, a, b) {
    for (let i = 0; i < left.length; i++) {
      const j = i * 2;
      let l = a[j + 1], r = b[j + 1];
      if (l && r) {
        const ease = Math.min(.09, .6 * Math.min(l, r, Math.max(0, Math.abs(l - r) - .025)));
        if (l > r) l -= ease;
        else r -= ease;
      }
      left[i] = limited(left[i], a[j], l);
      right[i] = limited(right[i], b[j], r);
    }
  }

  class PeakEnvelope {
    constructor(rate) {
      const delay = peakDelay(rate);
      this.delay = delay;
      this.decay = peakDecay(rate);
      this.sustain = new SustainedRelease(rate);
      // Leave margin below 20 Hz: at 44.1 kHz a 20 Hz half-cycle
      // alternates between 1102 and 1103 samples.
      this.maxHalfPeriod = Math.ceil(rate / (2 * 16));
      this.audio = new Float32Array(delay);
      this.history = new Float64Array(delay + 1);
      this.window = new PeakWindow(delay);
      this.reset();
    }
    reset() {
      this.audio.fill(0);
      this.history.fill(0);
      this.window.reset();
      this.index = this.sum = this.ramp = 0;
      this.lastCrossing = -Infinity;
      this.lastCrest = -Infinity;
      this.crestCos = this.crestPower = this.crestSample = 0;
      this.halfPeriod = this.bridge = this.hold = 0;
      this.negative = this.over = this.rising = false;
      this.previous = this.heldPeak = 0;
      this.envelope = peakCeiling;
      this.sustain.reset();
    }
    // Successive crests of a high tone can land at different fractions of
    // a sample. Following just the sampled maxima puts a beat into the gain.
    // Fit the sinusoid through three samples, but use it only when successive
    // opposite crests agree in frequency and amplitude inside the lookahead.
    periodicPeak(index, a, b, c, magnitude) {
      if (Math.abs(b) <= Math.abs(a) || Math.abs(b) < magnitude) return magnitude;
      const cosine = (a + c) / (2 * b);
      const sine2 = 1 - cosine * cosine;
      if (sine2 < .001) return magnitude;
      const power = b * b + (a - c) ** 2 / (4 * sine2);
      const stable = index - this.lastCrest <= this.delay && b * this.crestSample < 0 &&
        Math.abs(cosine - this.crestCos) < .01 && Math.abs(power - this.crestPower) < .02 * power;
      this.lastCrest = index;
      this.crestSample = b;
      this.crestCos = cosine;
      this.crestPower = power;
      return stable ? Math.max(magnitude, Math.fround(Math.sqrt(power))) : magnitude;
    }
    process(data, pair = null) {
      const { delay, audio, history, window, decay, sustain } = this;
      const size = delay + 1;
      const scale = 2 / (size * (size + 1));
      let { index, sum, ramp, envelope, hold, bridge, over } = this;
      let { previous, rising, heldPeak } = this;
      for (let i = 0; i < data.length; i++, index++) {
        const pos = index % delay, slot = index % size;
        const sample = data[i], delayed = audio[pos], magnitude = Math.abs(sample);
        audio[pos] = sample;
        if (magnitude > peakCeiling && !over) {
          // Require two similar, alternating half-cycles. A minimum span
          // would switch the hold on and off as crossings round to adjacent
          // samples. Faster tones naturally get a shorter hold.
          const span = index - this.lastCrossing;
          const alternating = (sample < 0) !== this.negative;
          const periodic = alternating && span <= this.maxHalfPeriod &&
            Math.abs(span - this.halfPeriod) <= .08 * span;
          bridge = periodic ? Math.ceil(1.08 * span) : 0;
          if (!periodic) hold = 0;
          this.halfPeriod = alternating ? span : 0;
          this.lastCrossing = index;
          this.negative = sample < 0;
        }
        // A crest near a quarter of the sample rate may fall halfway
        // between two samples, leaving both 3 dB below its real height.
        // Keep tracking across those gaps without latching the bass hold.
        const last = audio[pos ? pos - 1 : delay - 1];
        const peak = Math.abs(last) > .7 * peakCeiling
          ? this.periodicPeak(index, audio[(pos + delay - 2) % delay], last, sample, magnitude)
          : magnitude;
        over = magnitude > peakCeiling;
        const excess = window.excess(index, peak);
        // Linearly increasing weights give an isolated peak a quadratic
        // attack. Both the weighted window and its newest maximum cover
        // the delayed sample; taking the smaller releases it immediately
        // after the crest instead of adding a second smoothing tail.
        const oldest = history[slot];
        history[slot] = excess;
        sum += excess - oldest;
        ramp += sum - size * oldest;
        if (sum <= 0) sum = ramp = 0;
        const target = peakCeiling + Math.min(excess, ramp * scale);
        if (bridge && index - this.lastCrossing > bridge) bridge = 0;
        // Follow the most recent completed crest, even when its height
        // drifts down or its maximum falls between samples. A missing
        // next crest lets the hold expire after the predicted half-cycle.
        const level = Math.abs(delayed);
        if (bridge && rising && previous > peakCeiling && level < previous) {
          heldPeak = previous;
          hold = bridge;
        }
        rising = level >= previous;
        previous = level;
        envelope = Math.max(target, level, envelope * decay, hold ? heldPeak : 0);
        if (hold) hold--;
        // The fast envelope already bridges stable alternating crests.
        // Do not retain their old level when a sustained note gets softer.
        const extra = sustain.follow(delayed, bridge && hold ? 0 : level);
        if (pair) {
          pair[2 * i] = envelope;
          pair[2 * i + 1] = extra;
          data[i] = delayed;
        } else {
          data[i] = limited(delayed, envelope, extra);
        }
      }
      this.index = index;
      this.sum = sum; this.ramp = ramp; this.envelope = envelope; this.over = over;
      this.hold = hold; this.bridge = bridge;
      this.previous = previous; this.rising = rising; this.heldPeak = heldPeak;
    }
  }

  // Cascade three symmetric half-band interpolators in the detector only.
  // The first stage resolves the original Nyquist region. The two wider
  // transition bands that follow need progressively fewer coefficients.
  // Low sidelobes on the short interpolators keep the fractional phases
  // level with the original samples, especially at one quarter of Fs.
  const blackmanHarris = w => .35875 + .48829 * Math.cos(w) + .14128 * Math.cos(2 * w) + .01168 * Math.cos(3 * w);
  const peakFilters = [halfBand(128), halfBand(32, blackmanHarris), halfBand(16, blackmanHarris)];
  const peakSupport = peakFilters.reduce((n, h, i) => n + 2 * h.length / (1 << i), 0);
  const peakHistory = peakSupport + 2; // Include the preceding crest samples.
  // Compute the bound once for the actual cascade, including crest refinement.
  // Each phase reproduces a straight line. After subtracting linear interpolation,
  // two prefix sums express the error in terms of input second differences.
  // Use both the largest curvature (smooth tones) and its energy (isolated
  // steps). Either bound suffices, including on sharp block edges.
  const peakCurvatureBound = (() => {
    let impulse = Float64Array.of(1);
    for (const h of peakFilters) {
      const next = new Float64Array(2 * impulse.length + 4 * h.length);
      for (let i = 0; i < impulse.length; i++) {
        next[2 * (i + h.length)] += impulse[i];
        for (let j = 0; j < h.length; j++) {
          const v = impulse[i] * h[j];
          next[2 * (i + j) + 1] += v;
          next[2 * (i + 2 * h.length - j) - 1] += v;
        }
      }
      impulse = next;
    }
    const factor = 1 << peakFilters.length;
    let maxWeight = 0, energyWeight = 0;
    for (let phase = 0; phase < factor; phase++) {
      let slope = 0, error = 0, change = 0, curvature = 0;
      let total = 0, squares = 0;
      for (let i = phase; i < impulse.length; i += factor) {
        slope += impulse[i] - Math.max(0, 1 - Math.abs(i / factor - peakSupport / 2));
        error += slope;
        // At a local maximum |skew| <= drop <= 2b, so crest adds at
        // most drop/4, itself bounded by the signed second difference / 4.
        change += 2 * impulse[i] - (impulse[i - 1] || 0) - (impulse[i + 1] || 0);
        curvature += change;
        const weight = Math.abs(error) + Math.abs(curvature) / 4;
        total += weight;
        squares += weight * weight;
      }
      maxWeight = Math.max(maxWeight, total);
      energyWeight = Math.max(energyWeight, squares);
    }
    return { maxWeight, energyWeight };
  })();
  class PeakInterpolator {
    constructor(filter) {
      this.filter = filter;
      // Mirror the history so the symmetric dot product has two contiguous
      // reads and only the write cursor needs to wrap.
      this.size = 2 * filter.length;
      this.ring = new Float32Array(2 * this.size);
      this.reset();
    }
    reset() {
      this.ring.fill(0);
      this.pos = 0;
    }
    prime(audio, start, mask) {
      const { size, ring } = this;
      for (let i = 0; i < size; i++) ring[i] = ring[i + size] = audio[(start + i) & mask];
      this.pos = 0;
    }
    push(sample) {
      const { filter, ring, pos, size } = this;
      ring[pos] = ring[pos + size] = sample;
      this.even = ring[pos + filter.length];
      let odd = 0;
      // All three phase lengths are multiples of eight. Keep the original
      // accumulation order, including when the detector has just resumed.
      for (let i = 0; i < filter.length; i += 8) {
        const lo = pos + i + 1, hi = pos + size - i;
        odd += filter[i] * (ring[hi] + ring[lo]);
        odd += filter[i + 1] * (ring[hi - 1] + ring[lo + 1]);
        odd += filter[i + 2] * (ring[hi - 2] + ring[lo + 2]);
        odd += filter[i + 3] * (ring[hi - 3] + ring[lo + 3]);
        odd += filter[i + 4] * (ring[hi - 4] + ring[lo + 4]);
        odd += filter[i + 5] * (ring[hi - 5] + ring[lo + 5]);
        odd += filter[i + 6] * (ring[hi - 6] + ring[lo + 6]);
        odd += filter[i + 7] * (ring[hi - 7] + ring[lo + 7]);
      }
      this.odd = odd;
      this.pos = (pos + 1) & (size - 1);
    }
  }

  // Refine local extrema between 8x samples with a three-point sinusoidal fit.
  const crestThreshold = peakCeiling * .8;
  function crest(a, b, c) {
    if (b < crestThreshold || b <= a || b < c) return b;
    const drop = (b - a) + (b - c), skew = a - c;
    return b * Math.sqrt(1 + skew * skew / (drop * (4 * b - drop)));
  }

  class TruePeakGuard {
    static delayFor(rate) { return peakSupport + peakDelay(rate); }
    constructor(rate) {
      this.stages = peakFilters.map(filter => new PeakInterpolator(filter));
      this.delay = TruePeakGuard.delayFor(rate);
      this.decay = peakDecay(rate);
      this.sustain = new SustainedRelease(rate, true);
      this.audio = new Float32Array(2 ** Math.ceil(Math.log2(Math.max(this.delay + 1, peakHistory))));
      this.window = new PeakWindow(this.delay);
      this.history = new Float64Array(peakDelay(rate) + 1);
      this.reset();
    }
    reset() {
      this.audio.fill(0);
      this.window.reset();
      this.history.fill(0);
      for (const stage of this.stages) stage.reset();
      this.index = this.sum = this.previous = this.before = 0;
      this.detectorIdle = false;
      this.envelope = peakCeiling;
      this.sustain.reset();
    }
    belowThreshold(data) {
      // Include both previous crest samples and leave headroom for Float32
      // roundoff in the intermediate stages. No change to the audio path.
      const { audio, index } = this, mask = audio.length - 1;
      let a = audio[(index - peakHistory) & mask], b = audio[(index - peakHistory + 1) & mask];
      let max = Math.max(Math.abs(a), Math.abs(b)), curvature = 0, energy = 0;
      for (let i = 2 - peakHistory; i < data.length; i++) {
        const x = i < 0 ? audio[(index + i) & mask] : data[i];
        max = Math.max(max, Math.abs(x));
        if (max >= peakCeiling) return false;
        const diff = x - 2 * b + a;
        curvature = Math.max(curvature, Math.abs(diff));
        energy += diff * diff;
        a = b;
        b = x;
      }
      const margin = peakCeiling - .00001 - max;
      return margin > 0 && (peakCurvatureBound.maxWeight * curvature < margin ||
        peakCurvatureBound.energyWeight * energy < margin * margin);
    }
    detect(sample) {
      const first = this.stages[0], second = this.stages[1], third = this.stages[2];
      first.push(sample);
      let peak = 0, before = this.before, previous = this.previous;
      for (let j = 0; j < 2; j++) {
        second.push(j ? first.odd : first.even);
        for (let k = 0; k < 2; k++) {
          third.push(k ? second.odd : second.even);
          const a = Math.abs(third.even), b = Math.abs(third.odd);
          if (previous >= crestThreshold || a >= crestThreshold) {
            peak = Math.max(peak, crest(before, previous, a), crest(previous, a, b));
          }
          before = a;
          previous = b;
        }
      }
      this.before = before;
      this.previous = previous;
      return peak;
    }
    process(data, pair = null) {
      const { audio, delay, window, history, decay, sustain } = this;
      const mask = audio.length - 1;
      let { index, sum, envelope } = this;
      const quiet = this.belowThreshold(data);
      if (!quiet && this.detectorIdle) {
        // The longest FIR's input already lives in the delay line. Restore
        // it directly and run only the shorter stages' history plus the two
        // crest samples through the cascade (22 frames instead of 150).
        const first = this.stages[0], start = index - peakHistory;
        first.prime(audio, start, mask);
        for (let i = start + first.size; i < index; i++) this.detect(audio[i & mask]);
      }
      this.detectorIdle = quiet;
      for (let i = 0; i < data.length; i++, index++) {
        const sample = data[i], delayed = audio[(index - delay) & mask];
        audio[index & mask] = sample;
        const peak = quiet ? 0 : this.detect(sample);

        // Finish the attack before the oldest contributing sample exits
        // the delay. Never resample the audible path or apply a fixed trim.
        const excess = window.excess(index, Math.fround(peak));
        const slot = index % history.length;
        sum += excess - history[slot];
        history[slot] = excess;
        const target = peakCeiling + sum / history.length;
        envelope = Math.max(target, envelope * decay);
        const extra = sustain.follow(delayed, peak);
        if (pair) {
          pair[2 * i] = envelope;
          pair[2 * i + 1] = extra;
          data[i] = delayed;
        } else {
          data[i] = limited(delayed, envelope, extra);
        }
      }
      this.index = index; this.sum = sum; this.envelope = envelope;
    }
  }

  // Each audition path has its own state. Measure the actual output of
  // the fast sample limiter so the last stage only catches residual peaks.
  class MusicMaximizer {
    constructor(rate) {
      this.rate = rate;
      this.leveling = new dsp.Loudness(rate);
      this.channels = [];
      this.guards = [];
      this.left = new Float64Array(256);
      this.right = new Float64Array(256);
    }
    reset(count) {
      this.leveling.reset();
      while (this.channels.length < count) {
        this.channels.push(new PeakEnvelope(this.rate));
        this.guards.push(new TruePeakGuard(this.rate));
      }
      for (const channel of this.channels) channel.reset();
      for (const guard of this.guards) guard.reset();
    }
    process(output, settings) {
      this.leveling.configure(settings.volumeLeveling);
      this.leveling.process(output, settings.normalization, settings.dynamics);
      const frames = output[0].length;
      if (2 * frames > this.left.length) {
        this.left = new Float64Array(2 * frames);
        this.right = new Float64Array(2 * frames);
      }
      for (let ch = 0; ch < output.length; ch++) {
        // In 5.1 and 7.1, channels 2 and 3 are centre and LFE, not a pair.
        if (ch + 1 === output.length || (output.length >= 6 && (ch === 2 || ch === 3))) {
          this.channels[ch].process(output[ch]);
          this.guards[ch].process(output[ch]);
        } else {
          const l = output[ch], r = output[ch + 1];
          this.channels[ch].process(l, this.left);
          this.channels[ch + 1].process(r, this.right);
          limitPair(l, r, this.left, this.right);
          this.guards[ch].process(l, this.left);
          this.guards[ch + 1].process(r, this.right);
          limitPair(l, r, this.left, this.right);
          ch++;
        }
      }
    }
  }

  function latencyFrames(rate) {
    return MusicClarity.delayFor(rate) + peakDelay(rate) + TruePeakGuard.delayFor(rate);
  }

  Object.assign(dsp, { MusicClarity, dynamicsGain, widthBoost, MusicEqualizer, eqResponse, Q_RANGE, bandQ,
    MusicReverb, StereoWidth, peakCeiling, MusicMaximizer, latencyFrames });
  if (typeof module !== 'undefined' && module.exports) module.exports = dsp;
})(globalThis);
