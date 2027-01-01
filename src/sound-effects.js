// SPDX-License-Identifier: LicenseRef-MITNC-1.0
/*
 * Original MedoMusic full-rate DSP stages:
 * 4x/2x polyphase half-band oversampled harmonic exciter, double-precision SVF EQ,
 * stereo room, stereo width and independent sample and true-peak protection.
 */
(function installSoundEffects(root) {
  const dsp = typeof module !== 'undefined' && module.exports ? require('./sound-core.js') : root.MedoDSP;
  const { bound, stereoScale, ControlRamp, masterGain, balanceGain, peakCeiling } = dsp;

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
      // Mirror the outer delay lines so both FIRs read contiguous pairs.
      // The four-pair terminal stage has its own fixed indices.
      this.up = new Float64Array(2 * n);
      this.down = new Float64Array(2 * n);
      this.even = new Float64Array(n / 2);
      this.pos = 0;
    }
    reset() {
      this.up.fill(0); this.down.fill(0); this.even.fill(0);
      this.pos = 0; this.inner?.reset();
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
    // Process a whole channel at once. Keep the send and filters in double
    // precision until the excitation is mixed into the delayed dry signal.
    process(data, send, delay, dryIndex) {
      const { h, up, down, inner } = this;
      const n = h.length, size = 2 * n;
      let pos = this.pos;
      for (let j = 0; j < data.length; j++) {
        const x = send[j], next = (pos + 1) & (size - 1);
        up[pos] = up[pos + size] = x;
        const a = up[pos + n];
        // The downsampler needs the previous odd sample. Store it one slot
        // ahead so both FIRs can share tap indices and accumulation order.
        let b = 0, filtered = 0;
        // Both outer filters have an even number of pairs. Advance two
        // at a time without changing the order of either accumulator.
        for (let i = 0, l = pos + size, r = pos + 1; i < n; i += 2, l -= 2, r += 2) {
          b += h[i] * (up[l] + up[r]);
          filtered += h[i] * (down[l] + down[r]);
          b += h[i + 1] * (up[l - 1] + up[r + 1]);
          filtered += h[i + 1] * (down[l - 1] + down[r + 1]);
        }
        const index = pos & (n - 1);
        const result = .5 * (this.even[index] + filtered);
        this.even[index] = inner ? inner.terminal(a) : excite(a);
        down[next] = down[next + size] = inner ? inner.terminal(b) : excite(b);
        pos = next;
        const dry = data[j];
        data[j] = delay[dryIndex] + .55 * result;
        delay[dryIndex] = dry;
        if (++dryIndex === delay.length) dryIndex = 0;
      }
      this.pos = pos;
    }
  }

  // Exciter gain alone cannot predict the final treble after the room and
  // stereo shelves. Listen to that mix and attenuate only the noisy band.
  // This is part of clarity: a zero control leaves the mix unmodified.
  function deEsserDepth(drive) {
    // Drive is already boosted near zero by the clarity knob. Use a
    // gentler initial slope here while retaining the full-scale cut.
    const fullDrive = 3.4, fullDepth = .465 * fullDrive / 3.6;
    const knee = 1.5, rest = knee / (knee + drive), end = knee / (knee + fullDrive);
    return fullDepth * ((1 - rest * rest * rest) / (1 - end * end * end));
  }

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
      this.shapeStep = -Math.expm1(-1 / (.012 * rate));
      this.attack = -Math.expm1(-1 / (.00055 * rate));
      this.release = -Math.expm1(-1 / (.025 * rate));
      this.reset();
    }
    reset() {
      this.recent.fill(0);
      this.older.fill(0);
      this.pos = this.lowL = this.lowR = 0;
      this.bandL = this.bandR = this.crossL = this.crossR = 0;
      this.meanL = this.meanR = this.fourth = 0;
      this.power = this.change = this.reduction = 0;
    }
    process(left, right, control) {
      const { recent, older, scale, step, smooth, shapeStep, attack, release } = this;
      let { pos, lowL, lowR, power, bandL, bandR, change, crossL, crossR, reduction } = this;
      let { meanL, meanR, fourth } = this;
      const average = right ? .5 : 1;
      const depth = deEsserDepth(control.target);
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
        const ll = ml * ml, rr = mr * mr;
        bandL += smooth * (ll - bandL);
        crossL += smooth * (ml * dl - crossL);
        let predictable = crossL * crossL / (bandL + 1e-16);
        if (right) {
          bandR += smooth * (rr - bandR);
          crossR += smooth * (mr * dr - crossR);
          predictable += crossR * crossR / (bandR + 1e-16);
        }
        change += smooth * (dl * dl + dr * dr - change);
        power += smooth * (l * l + r * r - power);
        // Ignore the noise floor. Reference the knee to the mix so a loud
        // passage alone does not cause a sustained high-frequency cut.
        const noise = Math.max(0, average * (change - predictable) - .000015);
        // A single predictor also leaves a residual on two steady pitches.
        // Band kurtosis is typically <= 2.25 for a pair of sinusoids and
        // near 3 for diffuse noise. Use it as a soft weight, never a gate.
        // Sum per-ear moments so panning and polarity cannot cancel them.
        meanL += shapeStep * (ll - meanL);
        meanR += shapeStep * (rr - meanR);
        fourth += shapeStep * (ll * ll + rr * rr - fourth);
        const shape = fourth / (meanL * meanL + meanR * meanR + 1e-24);
        const weight = .5 + .5 * bound((shape - 2.25) / .5, 0, 1);
        const target = weight * noise / (noise + .00026 + .0035 * average * power);
        reduction += (target > reduction ? attack : release) * (target - reduction);
        // One envelope and one gain for the pair. Do not change master
        // gain, add a lookahead delay or join the two output limiters.
        let cut = depth * reduction;
        if (i < control.count) {
          const drive = control.at(i);
          cut = deEsserDepth(drive) * reduction;
        }
        left[i] = l - cut * bl;
        if (right) right[i] = r - cut * br;
      }
      this.pos = pos;
      this.lowL = lowL; this.lowR = lowR;
      this.bandL = bandL; this.bandR = bandR;
      this.meanL = meanL; this.meanR = meanR; this.fourth = fourth;
      this.crossL = crossL; this.crossR = crossR;
      this.power = power; this.change = change; this.reduction = reduction;
    }
  }

  function clarityBlend(drive) {
    return .34 * drive * drive / (drive * drive + .4);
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
      // A single stereo envelope drives both independent oversamplers.
      this.sendL = new Float64Array(128);
      this.sendR = new Float64Array(128);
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
      if (this.sendL.length < left.length) {
        this.sendL = new Float64Array(left.length);
        this.sendR = new Float64Array(left.length);
      }
      const { sendL, sendR } = this;
      const steadyBlend = clarityBlend(control.target);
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
        // At higher drive, spread some of the correction across the whole
        // exciter send. This keeps both shoulders of the sibilance band
        // connected instead of accentuating them as the centre backs off.
        const drive = control.at(i);
        const blend = i < control.count ? clarityBlend(drive) : steadyBlend;
        sendL[i] = (pL - reduction * (sL + blend * (pL - sL))) * drive;
        if (right) sendR[i] = (pR - reduction * (sR + blend * (pR - sR))) * drive;
      }
      this.stages[0].process(left, sendL, delayL, index);
      if (right) this.stages[1].process(right, sendR, delayR, index);
      this.power = power;
      this.reduction = reduction;
    }
  }

  function dynamicsGain(percent) {
    const x = bound(percent, 0, 100) / 100;
    // Ease in the first few steps while keeping the 6%, 18% and +11.6 dB anchors.
    const knee = .073 ** 2.2, drive = x ** 2.2;
    const lift = (1 + knee) * drive / (drive + knee);
    return masterGain(5.16 * lift + 6.44 * x);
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
    process(output, includeLFE, delta = null) {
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
      // Expand the two integrator updates once per block so neither
      // steady-state update has to wait for the other or the output.
      const k1 = 2 * a1 - 1, k2 = 2 * a2, k3 = 2 * a3;
      for (let ch = 0; ch < channels; ch++) {
        const boostOnly = delta?.[ch];
        if (delta && (!boostOnly || (ch === 3 && !surround))) continue;
        if (surround && ch === 3 && !includeLFE) continue;
        const data = output[ch], result = boostOnly || data, index = ch * 2;
        let s1 = state[index], s2 = state[index + 1];
        if (steady) {
          for (let i = 0; i < frames; i++) {
            const x = data[i], v = x - s2;
            const band = a1 * s1 + a2 * v;
            s2 += k2 * s1 + k3 * v;
            s1 = k1 * s1 + k2 * v;
            const boost = amt * band;
            result[i] = boostOnly ? boost : x + boost;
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
            const boost = level.at(i) * band;
            result[i] = boostOnly ? boost : x + boost;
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
      // The gain stage needs both x and the added bell signal. Only the
      // front pair and LFE have a bass send. Reuse storage across edits.
      this.send = { delta: [new Float64Array(128), new Float64Array(128), null, new Float64Array(128)], retiring: false };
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
      // The full curve applies to every main channel. Only the first two
      // bands are shared with the LFE, even after center-frequency edits.
      for (let i = 0; i < this.bands.length; i++) this.bands[i].process(output, i < 2);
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
    bassDelta(output, db) {
      const { bass, send } = this, { delta } = send;
      bass.set(90, db || 0);
      const frames = output[0].length;
      if (bass.amount || bass.level.current) {
        for (let ch = 0; ch < delta.length; ch++) {
          if (delta[ch] && delta[ch].length < frames) delta[ch] = new Float64Array(frames);
        }
      }
      bass.process(output, true, delta);
      send.retiring = !bass.amount && !bass.level.left;
      return bass.amount || bass.level.count ? send : null;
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

  // Short all-pass sections spread a transient without summing the inputs.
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

  // Each delay owns its fractional read position and damping history.
  // A round trip includes one sample for the previous matrix return.
  class RoomLine {
    constructor(length, rate, frequency, phase, interval) {
      this.base = length - 1;
      this.depth = .00010 * rate;
      this.speed = 2 * Math.PI * frequency * interval / rate;
      this.phase = phase;
      const size = 2 ** Math.ceil(Math.log2(length + Math.ceil(this.depth) + 1));
      this.buffer = new Float32Array(size);
      this.mask = size - 1;
      // Nominal mid-band decay is 0.42–1.75 s. The low shelf adds a
      // length-normalized 60 dB loss per 2.1 s below the crossover.
      const seconds = length / rate;
      this.gain = 0;
      this.short = .001 ** (seconds / .42);
      this.range = .001 ** (seconds / 1.75) - this.short;
      this.lowLoss = 1 - .001 ** (seconds / 2.1);
    }
    delayAt(tick) {
      return this.base + this.depth * Math.sin(this.phase + tick * this.speed);
    }
    reset() {
      this.buffer.fill(0);
      this.lag = this.delayAt(0);
      this.step = this.damped = this.low = 0;
    }
    process(cursor, send, feedback, damping, crossover) {
      // A convex read cannot introduce overshoot into the loop.
      const { buffer, mask, lag } = this, whole = lag | 0, pos = cursor - whole;
      const near = buffer[pos & mask], far = buffer[(pos - 1) & mask];
      const wave = near + (lag - whole) * (far - near);
      this.lag = lag + this.step;
      // Absorb energy on recirculation. The first arrival has already
      // passed through the input filters and keeps its transient.
      const damped = this.damped + damping * (feedback - this.damped);
      const low = this.low + crossover * (damped - this.low);
      this.damped = damped;
      this.low = low;
      buffer[cursor & mask] = send + this.gain * (damped - this.lowLoss * low);
      return wave;
    }
  }

  // The first scatterer feeds the early taps and the late input. Only the
  // feedback lines move. Neither the direct sound nor early arrivals glide
  // when editing the room, and the slider never resizes an active delay.
  class MusicReverb {
    constructor(rate) {
      const samples = ms => Math.max(1, Math.round(rate * ms / 1000));
      const pole = hz => -Math.expm1(-2 * Math.PI * hz / rate);
      this.highpass = pole(155);
      this.lowpass = pole(9800);
      this.damping = pole(5200);
      this.crossover = pole(310);
      // Shared first arrival on each side, staggered paths thereafter.
      this.tapsL = [7.3, 10.13, 11.87, 14.43, 16.97, 19.03, 22.81, 27.9].map(samples);
      this.tapsR = [7.3, 9.37, 11.87, 15.11, 17.53, 19.87, 23.93, 27.19].map(samples);
      const size = 2 ** Math.ceil(Math.log2(Math.max(...this.tapsL, ...this.tapsR) + 1));
      this.mask = size - 1;
      this.left = new Float32Array(size);
      this.right = new Float32Array(size);
      this.diffL1 = new RoomDiffuser(samples(1.53), -.58);
      this.diffR1 = new RoomDiffuser(samples(2.17), -.58);
      this.diffL2 = new RoomDiffuser(samples(3.59), .63);
      this.diffR2 = new RoomDiffuser(samples(4.31), .63);
      this.diffL3 = new RoomDiffuser(samples(5.83), -.54);
      this.diffR3 = new RoomDiffuser(samples(6.61), -.54);

      // Independent slow motion, at most 0.10 ms either side of each
      // nominal delay. Ring lengths cover both interpolation taps.
      const lengths = [23.33, 27.17, 29.81, 32.63, 36.71, 39.41, 43.97, 49.13].map(samples);
      const motion = [.137, .233, .179, .293, .211, .163, .269, .193];
      this.interval = samples(4);
      this.lines = lengths.map((n, i) => new RoomLine(n, rate, motion[i], 2 * Math.PI * i / 8, this.interval));
      this.lineMask = Math.max(...this.lines.map(line => line.mask));
      this.returns = new Float64Array(8);
      this.mix = new Float64Array(8);
      this.reset();
    }
    reset() {
      this.pos = this.bassL = this.bassR = this.toneL = this.toneR = 0;
      this.left.fill(0); this.right.fill(0);
      this.diffL1.reset(); this.diffL2.reset(); this.diffL3.reset();
      this.diffR1.reset(); this.diffR2.reset(); this.diffR3.reset();
      this.cursor = this.tick = this.remaining = 0;
      this.level = -1;
      for (const line of this.lines) line.reset();
      this.returns.fill(0);
    }
    advanceDelays() {
      // One update per 4 ms of audio, independent of render quantum.
      // Interpolate positions between updates.
      this.tick++;
      for (let i = 0; i < 8; i++) {
        const line = this.lines[i];
        line.step = (line.delayAt(this.tick) - line.lag) / this.interval;
      }
      this.remaining = this.interval;
    }
    early(a, b, t) {
      const p = this.pos, mask = this.mask;
      return .25*a[(p - t[0]) & mask] - .18*a[(p - t[1]) & mask] + .105*b[(p - t[2]) & mask]
        + .16*a[(p - t[3]) & mask] - .105*b[(p - t[4]) & mask] - .14*a[(p - t[5]) & mask]
        + .12*a[(p - t[6]) & mask] + .09*b[(p - t[7]) & mask];
    }
    processStereo(l, r, pair, level) {
      this.bassL += this.highpass * (l - this.bassL);
      this.bassR += this.highpass * (r - this.bassR);
      this.toneL += this.lowpass * (l - this.bassL - this.toneL);
      this.toneR += this.lowpass * (r - this.bassR - this.toneR);
      const scatterL = this.diffL1.process(this.toneL);
      const scatterR = this.diffR1.process(this.toneR);
      this.left[this.pos] = scatterL;
      this.right[this.pos] = scatterR;
      const earlyL = this.early(this.left, this.right, this.tapsL);
      const earlyR = this.early(this.right, this.left, this.tapsR);
      this.pos = (this.pos + 1) & this.mask;

      // Normalized 8x8 Hadamard feedback preserves energy before damping.
      // Two orthogonal rows also provide separate stereo return signals.
      const f = this.returns, m = this.mix;
      const a0 = f[0]+f[1], a1 = f[0]-f[1], a2 = f[2]+f[3], a3 = f[2]-f[3];
      const a4 = f[4]+f[5], a5 = f[4]-f[5], a6 = f[6]+f[7], a7 = f[6]-f[7];
      const b0 = a0+a2, b1 = a1+a3, b2 = a0-a2, b3 = a1-a3;
      const b4 = a4+a6, b5 = a5+a7, b6 = a4-a6, b7 = a5-a7;
      m[0] = b0+b4; m[1] = b1+b5; m[2] = b2+b6; m[3] = b3+b7;
      m[4] = b0-b4; m[5] = b1-b5; m[6] = b2-b6; m[7] = b3-b7;
      const scale = Math.SQRT1_2 * .5;
      if (level !== this.level) {
        this.level = level;
        this.late = scale * (.56 + .18 * level);
        for (let i = 0; i < 8; i++) {
          const line = this.lines[i];
          line.gain = scale * (line.short + level * line.range);
        }
      }
      pair[0] = earlyL + this.late * m[4];
      pair[1] = earlyR + this.late * m[7];

      const x = .5 * this.diffL3.process(this.diffL2.process(scatterL));
      const y = .5 * this.diffR3.process(this.diffR2.process(scatterR));
      if (!this.remaining) this.advanceDelays();
      this.remaining--;
      const { lines, cursor, damping, crossover } = this;
      this.cursor = (cursor + 1) & this.lineMask;
      for (let i = 0; i < 8; i++) {
        const send = (i & 1) ? y : x;
        f[i] = lines[i].process(cursor, (i & 2) ? -send : send, m[i], damping, crossover);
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
      const inversePower = 1 / power;
      const correlation = 2 * this.cross * inversePower;
      const balance = 16 * Math.min(this.powerL, this.powerR) * inversePower;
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
      const activity = Math.max(0, Math.min(1, 8 * (total - 2 * this.cross) * inversePower));
      this.sideActivity += this.fade * (activity - this.sideActivity);
      // Use the same phase guard, but only the selected width for the
      // centre. Extra side contrast from a mono kick must not deepen it.
      const centre = intensity * this.weight;
      const cut = this.sideActivity * centre / (4 * (1 + intensity) - 2 * centre);
      // Taper the band contribution at high width. This controls the
      // low-mid shoulder without moving the detector poles or high shelf.
      const sideTilt = Math.SQRT2 * (Math.sqrt(1 + gain) - 1) * (1 - .25 * gain / fullWidth);
      const midTilt = Math.SQRT2 * (1 - Math.sqrt(1 - cut));
      const extra = .5 * (gain * (highL - highR) + sideTilt * (bandL - bandR));
      const trim = .5 * (cut * (highL + highR) + midTilt * (bandL + bandR));
      pair[0] = left + extra - trim;
      pair[1] = right - extra - trim;
    }
  }

  const peakDelay = rate => Math.max(1, Math.floor(.00075 * rate));
  const peakDecay = rate => Math.exp(-1 / (.01018 * rate));

  // Monotone queue of overages. The window includes both the incoming
  // frame and the one leaving the lookahead, across render boundaries.
  class PeakWindow {
    constructor(delay) {
      this.delay = delay;
      const size = 2 ** Math.ceil(Math.log2(delay + 1));
      this.mask = size - 1;
      this.peaks = new Float32Array(size);
      this.times = new Float64Array(size);
      this.reset();
    }
    reset() { this.head = this.tail = 0; }
    excess(index, magnitude) {
      const { peaks, times, mask } = this;
      let { head, tail } = this;
      if (head < tail && times[head & mask] < index - this.delay) head++;
      if (magnitude > peakCeiling) {
        while (tail > head && peaks[(tail - 1) & mask] <= magnitude) tail--;
        peaks[tail & mask] = magnitude;
        times[tail++ & mask] = index;
      }
      this.head = head; this.tail = tail;
      return head < tail ? peaks[head & mask] - peakCeiling : 0;
    }
  }

  // Disjoint 2 ms crests need a trough between them. The older maximum
  // can confirm a recurrence up to one second later, but never start a cut.
  const peakSeparation = 6;
  const crestSpan = 32; // A span covers a full half-cycle down to 20 Hz.
  const historyHops = 4 * crestSpan, historyMask = historyHops - 1;
  const meanHops = 100;
  const steadyWeight = .995; // Leave 0.5% of the slow component in the release meter.
  const shortStep = 1 - Math.sqrt(.75);
  const fraction = (x, start, span) => bound((x - start) / span, 0, 1);

  // Meter the undelayed input on the same clock as the lookahead.
  // Only measured peaks can start a cut. Continuity bounds how much
  // support an earlier peak can still provide through a trough.
  class PeakEvidence {
    constructor(rate) {
      // Low-pass the signal before measuring energy at full sample rate.
      this.bandStep = -Math.expm1(-2 * Math.PI * 1200 / rate);
      this.maximum = new PeakWindow(1023 - peakSeparation);
      this.peaks = new Float32Array(historyHops);
      this.sourcePeaks = new Float32Array(historyHops);
      this.dips = new Float32Array(2);
      this.means = new Float64Array(8);
    }
    reset() {
      this.peaks.fill(0);
      this.sourcePeaks.fill(0);
      this.dips.fill(0);
      this.runLength = this.separatedPeak = this.pair = 0;
      this.means.fill(0);
      this.maximum.reset();
      this.hop = 0;
      this.high = this.lastHigh = 0;
      this.low = this.lastLow = peakCeiling;
      this.energy = this.lastEnergy = this.total = 0;
      this.band = this.bandEnergy = 0;
      this.meanPower = this.coherentPower = this.lowPower = this.bandPower = 0;
      this.recentPower = this.linkPower = this.bodyPower = 0;
      this.detailPower = this.variation = this.mixedLevel = this.previousDemand = 0;
      this.previousGain = 1;
    }
    observe(sample, peak) {
      this.energy += sample * sample;
      this.total += sample;
      this.band += this.bandStep * (sample - this.band);
      this.bandEnergy += this.band * this.band;
      this.high = Math.max(this.high, peak);
      this.low = Math.min(this.low, peak);
    }
    // One set of signed means supplies both the power meters and the
    // continuity bound. Keep all four long-term powers on the same clock.
    measureWindow(stride, high, power) {
      const m = this.means, i = this.hop, mask = m.length - 1;
      const now = this.total / stride;
      m[i & mask] = now;
      const last = m[(i - 1) & mask], two = m[(i - 2) & mask], three = m[(i - 3) & mask];

      // Three adjacent five-hop sums share their middle samples.
      // Compute their changes directly. Use the same centre for level
      // and slope, correcting the boxcar's loss at rounded crests.
      const tail = m[(i - 5) & mask];
      const centre = last + two + three + m[(i - 4) & mask] + tail;
      const before = last - m[(i - 6) & mask], after = now - tail;

      // Coherent power helps identify sustained overload. Stereo matching
      // uses full-rate filtered energy and adjacent five-hop means so that
      // the polarity of a single half-cycle cannot change the link.
      const low = (centre + .5 * after) / 5;
      this.meanPower += (power - this.meanPower) / meanHops;
      // Use the same two hops as the total power. Their difference
      // measures motion within each hop, largely rejecting slow beats.
      const coherent = .5 * (now * now + last * last);
      this.coherentPower += (coherent - this.coherentPower) / meanHops;
      this.detailPower += (power - steadyWeight * coherent - this.detailPower) / 32;
      this.lowPower += (low * low - this.lowPower) / meanHops;
      this.bandPower += (this.bandEnergy / stride - this.bandPower) / meanHops;

      const level = (2 * centre + before - after) / 5;
      const change = 1.375 * (before + after);
      const motion = Math.sqrt(level * level + change * change);

      // Both hops must contain variation. Smooth the part shared with
      // the signed signal so an isolated spike cannot prop up a loud past.
      this.variation = Math.max(0, Math.min(
        this.energy / stride - now * now, this.lastEnergy / stride - last * last));
      const ac = Math.sqrt(this.variation);
      this.mixedLevel += (Math.min(.5 * Math.abs(now + last), ac) - this.mixedLevel) / meanHops;
      const short = 2 * Math.max(Math.sqrt(power), Math.abs(now - last));
      const observed = Math.max(high, Math.abs(two), Math.abs(three));
      const support = Math.max(high, short, motion, 12 * Math.min(ac, this.mixedLevel));
      return Math.min(support, 12 * observed);
    }
    // Consecutive 2 ms windows share one hop of input.
    recordWindow(slot, stride, gain) {
      const high = Math.max(this.high, this.lastHigh);
      const power = (this.energy + this.lastEnergy) / (2 * stride);
      // Measure actual peaks as well as their level before the common
      // gain. A falling gain can retire a cut without re-boosting old peaks.
      this.peaks[slot] = high;
      this.sourcePeaks[slot] = Math.max(this.high / gain, this.lastHigh / this.previousGain);
      const dip = this.dips[slot & 1];
      this.dips[slot & 1] = 3 * (peakCeiling - Math.min(this.low, this.lastLow));
      const allowance = this.measureWindow(stride, high, power);
      this.recentPower += shortStep * (power - this.recentPower);
      // Track a new attack without treating the separate zero crossings
      // of two similar notes as gaps in their shared energy.
      this.linkPower = .5 * (power + this.recentPower);
      // A break also retires the previous stereo balance.
      this.bodyPower = Math.min(this.bodyPower + (this.recentPower - this.bodyPower) / 32,
        2 * allowance ** 2);

      // A crest enters the running maximum only after it has cleared
      // both the current window and the intervening dip.
      if (allowance <= peakCeiling) {
        this.maximum.reset();
        this.runLength = 0;
      } else this.runLength++;
      const previous = this.runLength > peakSeparation ? this.peaks[(slot - peakSeparation) & historyMask] : 0;
      const maximum = this.maximum.excess(this.hop, previous);
      this.separatedPeak = Math.min(maximum, Math.max(this.separatedPeak, dip));
      const fresh = Math.min(this.separatedPeak, high - peakCeiling);
      const limit = Math.max(0, allowance - peakCeiling);
      this.pair = Math.min(limit, maximum, Math.max(this.pair, fresh));
      this.hop++;
      this.lastEnergy = this.energy;
      this.lastHigh = this.high;
      this.lastLow = this.low;
      this.high = this.energy = this.total = this.bandEnergy = 0;
      this.low = peakCeiling;
      return maximum;
    }
    // Energy can only reduce the excess supported by two actual peaks.
    sustainedDemand(excess) {
      if (!excess) return 0;
      const peakPower = (peakCeiling + excess) ** 2;
      const density = 2 * this.recentPower / peakPower;
      const coherence = this.coherentPower / Math.max(this.meanPower, peakPower / 16);
      return excess * fraction(Math.max(density, coherence), .4, .45);
    }
    // The larger difference between the two band fractions limits the link.
    similarity(other) {
      const a = this.meanPower, b = other.meanPower;
      if (!a || !b) return 0;
      const low = Math.min(1, this.lowPower / a) - Math.min(1, other.lowPower / b);
      const broad = Math.min(1, this.bandPower / a) - Math.min(1, other.bandPower / b);
      return 1 - Math.max(Math.abs(low), Math.abs(broad));
    }
    // Only the most recent span can raise the target. Variations across
    // the four spans allow the cut to persist through a beat minimum.
    peakDemand(slot, maximum, gain) {
      const demand = this.sustainedDemand(this.pair);
      if (!this.pair || (!demand && !this.previousDemand)) return 0;
      let first = 0, top = 0, bottom = Infinity;
      for (let start = 0; start < historyHops; start += crestSpan) {
        let peak = 0;
        const end = Math.min(this.runLength, start + crestSpan);
        for (let age = start; age < end; age += 2) {
          const i = (slot - age) & historyMask;
          peak = Math.max(peak, Math.min(this.peaks[i], this.sourcePeaks[i] * gain));
        }
        if (!start) first = peak;
        top = Math.max(top, peak);
        bottom = Math.min(bottom, peak);
      }
      const lower = bound(first - peakCeiling, 0, demand);
      const upper = Math.min(maximum, 2 * this.pair, Math.min(top - peakCeiling, demand) + 10 * (top - bottom));

      // Compare fast and slow estimates of the same motion. Scale the
      // prior envelope down once if the upstream gain is already falling.
      const detail = this.meanPower - steadyWeight * this.coherentPower;
      const drop = detail > this.detailPower ? 4 * (detail - this.detailPower) / (detail + this.detailPower) : 0;
      const held = (peakCeiling + this.previousDemand) * Math.min(1, gain / this.previousGain);
      const cap = (peakCeiling + upper) * (1 - drop ** 2) - peakCeiling;
      return bound(held - peakCeiling, lower, cap);
    }
    finish(stride, gain) {
      const slot = this.hop & historyMask;
      const maximum = this.recordWindow(slot, stride, gain);
      const demand = this.peakDemand(slot, maximum, gain);
      this.previousGain = gain;
      const pressure = .5 * (demand + this.previousDemand);
      this.previousDemand = demand;
      return pressure;
    }
  }

  // A link may reduce only the weaker envelope's gain, up to the
  // independently measured demand. Both ends use the live envelopes.
  function linkedCut(strong, weak, scale, confidence, excess) {
    return confidence * bound(scale * strong - weak, 0, excess);
  }

  // Keep attack and recovery in linear peak units. Each channel retains
  // its own safe envelope, independent of the stereo output projection.
  class PeakControl {
    constructor(rate, delay, historySize = 0) {
      this.delay = delay;
      // Share the same masked delay line. The true-peak detector also
      // needs enough input history to restart its interpolation filters.
      const size = Math.max(delay + 1, historySize);
      this.audio = new Float32Array(2 ** Math.ceil(Math.log2(size)));
      this.decay = peakDecay(rate);
      this.window = new PeakWindow(delay);
      this.history = new Float64Array(peakDelay(rate) + 1);
      const taps = this.history.length;
      this.rampScale = 2 / (taps * (taps + 1));
    }
    reset() {
      this.window.reset();
      this.audio.fill(0);
      this.history.fill(0);
      this.index = this.cursor = this.sum = this.ramp = 0;
      this.boundary = this.envelope = peakCeiling;
    }
    delaySample(input, index) {
      const { audio, delay } = this, mask = audio.length - 1;
      const sample = audio[(index - delay) & mask];
      audio[index & mask] = input;
      return sample;
    }
    // The observation entering the queue covers every sample it can
    // affect. Attacks finish before the first such sample leaves the delay.
    attack(peak) {
      if (!this.sum && peak <= peakCeiling) return peakCeiling;
      const { index, history } = this;
      const excess = this.window.excess(index, peak);
      const slot = this.cursor, oldest = history[slot];
      history[slot] = excess;
      this.cursor = slot + 1 === history.length ? 0 : slot + 1;
      this.sum += excess - oldest;
      return peakCeiling + this.shape(excess, oldest);
    }
    shape(excess, oldest) {
      this.ramp += this.sum - this.history.length * oldest;
      if (!this.sum) this.ramp = 0;
      return Math.min(excess, this.ramp * this.rampScale);
    }
    // Retention can only slow a falling envelope,
    // never weaken the required attack or raise a rising envelope.
    minimum(level, incoming, crestWeight = 0) {
      const required = Math.max(level, this.attack(incoming), this.envelope * this.decay);
      this.index++;
      const retention = crestWeight && required < this.envelope
        ? crestWeight * fraction(Math.min(level, incoming), .95 * peakCeiling, .10 * peakCeiling) : 0;
      this.boundary = required + retention * (this.envelope - required);
      return this.boundary;
    }
    apply(sample, envelope) {
      return envelope > peakCeiling ? sample * (peakCeiling / envelope) : sample;
    }
  }

  class PeakEnvelope extends PeakControl {
    constructor(rate) {
      super(rate, peakDelay(rate));
      this.stride = Math.max(1, Math.round(.001 * rate));
      this.evidence = new PeakEvidence(rate);
      this.inertia = .010 * rate;
      this.reset();
    }
    reset() {
      super.reset();
      this.evidence.reset();
      this.step = 1;
      this.goal = peakCeiling;
      this.sample = this.crestWeight = 0;
      this.commonPower = this.stereoScale = this.confidence = this.sharedExcess = 0;
      this.lastScale = this.lastConfidence = this.lastExcess = 0;
    }
    // The local attack uses the last complete measurement. A new goal
    // takes effect on the closing sample of the current hop.
    advance(input, gain) {
      this.sample = this.delaySample(input, this.index);
      const incoming = Math.abs(input);
      // An empty attack history spans the entire delay. At unity the
      // boundary is already at the ceiling. Keep metering every sample.
      if (incoming <= peakCeiling && !this.sum && this.envelope === peakCeiling) this.index++;
      else this.minimum(Math.abs(this.sample), incoming, this.crestWeight);
      this.evidence.observe(input, incoming);
      if (gain) this.updateGoal(this.evidence.finish(this.stride, gain));

      const slow = this.envelope + (this.goal - this.envelope) * this.step;
      this.envelope = Math.max(this.boundary, slow);
      return this.envelope;
    }
    updateLink(partner) {
      this.lastScale = this.stereoScale;
      this.lastConfidence = this.confidence;
      this.lastExcess = this.sharedExcess;
      const a = this.evidence, b = partner.evidence;
      const matched = Math.sqrt(a.linkPower * b.linkPower);
      const live = Math.sqrt(a.bodyPower * b.bodyPower);
      // Compare the two channels on matching time scales. When both
      // fade together, the short meter must not unlink a balanced pair.
      this.commonPower = live ? this.commonPower + (matched - this.commonPower) / meanHops : 0;
      const common = Math.min(this.commonPower, Math.sqrt(a.meanPower * b.meanPower));
      this.stereoScale = Math.min(stereoScale(a.bodyPower, b.bodyPower, live),
        stereoScale(a.meanPower, b.meanPower, a.similarity(b) * common));
      // Only a corroborated peak can authorize a shared cut. A single
      // attack still gets its full local lookahead, even on a stereo bed.
      this.sharedExcess = Math.max(this.goal, partner.goal) - peakCeiling;
      // Count within-hop variation in units of a full-scale sine's power.
      // A broad crest carries less timing information than rapid changes.
      // A silent side clears the link, independently of the peak history.
      const change = 2 * Math.max(a.variation, b.variation) / (peakCeiling * peakCeiling);
      this.confidence = live ? Math.min(1, this.confidence + change) : 0;
    }
    updateGoal(demand) {
      this.goal = peakCeiling + demand;
      // A broad first crest fills the short power meter even before a
      // pair exists. This affects release only, never the stereo target.
      this.crestWeight = fraction(this.evidence.recentPower / (this.envelope * this.envelope), .60, .12);
      // Fade in inertia with demand. Release isolated overshoots quickly.
      const knee = .02;
      const support = Math.min(1, demand / knee);
      const distance = Math.max(0, this.envelope - this.goal) / knee;
      const lambda = this.inertia * support / (1 + distance * distance);
      this.step = 1 / (1 + lambda);
    }
    process(data, partner = null, right = null, gains = null) {
      // One frame clock for the pair, even across uneven blocks.
      const stride = this.stride;
      let next = stride - 1 - this.index % stride;
      for (let i = 0; i < data.length; i++) {
        const closeHop = i === next;
        if (closeHop) next += stride;
        const gain = closeHop ? (gains?.[i] ?? 1) : 0;
        let a = this.advance(data[i], gain);
        if (partner) {
          let b = partner.advance(right[i], gain);
          if (closeHop) this.updateLink(partner);
          // Crossfade the two projections over the existing measurement
          // hop, including the last hop back to zero. Never delay a local
          // attack or carry a cut across a change of the stronger side.
          if (this.lastExcess || this.sharedExcess) {
            const strong = Math.max(a, b), weak = Math.min(a, b);
            const from = linkedCut(strong, weak, this.lastScale, this.lastConfidence, this.lastExcess);
            const to = linkedCut(strong, weak, this.stereoScale, this.confidence, this.sharedExcess);
            const t = 1 - (next - i) / stride;
            const extra = from + (to - from) * t * t * (3 - 2 * t);
            if (a < b) a += extra;
            else b += extra;
          }
          right[i] = partner.apply(partner.sample, b);
        }
        data[i] = this.apply(this.sample, a);
      }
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

  class TruePeakGuard extends PeakControl {
    static delayFor(rate) { return peakSupport + peakDelay(rate); }
    constructor(rate) {
      super(rate, TruePeakGuard.delayFor(rate), peakHistory);
      this.stages = peakFilters.map(filter => new PeakInterpolator(filter));
      this.reset();
    }
    reset() {
      super.reset();
      for (const stage of this.stages) stage.reset();
      this.previous = this.before = 0;
      this.detectorIdle = false;
    }
    // The FIR crest is shared by its full support. Give every attack tap
    // equal weight and keep the falling edge continuous as it leaves.
    shape() { return this.sum / this.history.length; }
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
    process(data) {
      const { index } = this;
      const quiet = this.belowThreshold(data);
      if (!quiet && this.detectorIdle) {
        // The longest FIR's input already lives in the delay line. Restore
        // it directly and run only the shorter stages' history plus the two
        // crest samples through the cascade (22 frames instead of 150).
        const first = this.stages[0], start = index - peakHistory;
        const audio = this.audio, mask = audio.length - 1;
        first.prime(audio, start, mask);
        for (let i = start + first.size; i < index; i++) this.detect(audio[i & mask]);
      }
      this.detectorIdle = quiet;
      // With neither pending FIR demand nor recovery, only the delay is
      // live. Preserve the raw ring for a full-fidelity detector wake-up.
      if (quiet && !this.sum && this.envelope === peakCeiling) {
        for (let i = 0; i < data.length; i++) data[i] = this.delaySample(data[i], index + i);
        this.index += data.length;
        return;
      }
      for (let i = 0; i < data.length; i++) {
        const sample = data[i], delayed = this.delaySample(sample, this.index);
        // Only actual residual overages contribute to the history.
        // A proven-safe phase and a sleeping detector contribute equally.
        const peak = quiet ? 0 : Math.fround(this.detect(sample));
        this.envelope = this.minimum(peakCeiling, peak);
        data[i] = this.apply(delayed, this.envelope);
      }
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
    }
    reset(count) {
      this.leveling.reset();
      for (let ch = 0; ch < Math.min(count, this.channels.length); ch++) {
        this.channels[ch].reset();
        this.guards[ch].reset();
      }
      while (this.channels.length < count) {
        this.channels.push(new PeakEnvelope(this.rate));
        this.guards.push(new TruePeakGuard(this.rate));
      }
    }
    process(output, settings, bass) {
      this.leveling.configure(settings.volumeLeveling);
      this.leveling.process(output, settings.normalization, settings.dynamics, bass);
      for (let ch = 0; ch < output.length; ch++) {
        // Centre and LFE are independent. Never coordinate a second time
        // after the actual Float32 output has reached the 8x detector.
        const paired = ch + 1 < output.length && !(output.length >= 6 && (ch === 2 || ch === 3));
        const gains = ch === 3 && (output.length === 6 || output.length === 8)
          ? this.leveling.subGain : this.leveling.mainGain;
        this.channels[ch].process(output[ch], paired ? this.channels[ch + 1] : null, output[ch + 1], gains);
        this.guards[ch].process(output[ch]);
        if (paired) {
          ch++;
          this.guards[ch].process(output[ch]);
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
