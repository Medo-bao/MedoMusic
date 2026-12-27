// SPDX-License-Identifier: LicenseRef-MITNC-1.0
/*
 * Original MedoMusic level control and loudness-matched audition.
 * Provides linear parameter ramping and K-weighted loudness-matched A/B switching.
 */
(function installSoundCore(root) {
  const bound = (value, min, max) => Math.max(min, Math.min(max, value));

  // A common 8 ms ramp for live edits. All channels use the same sample
  // positions, even when the host supplies a partial render block.
  class ControlRamp {
    constructor(rate) {
      this.duration = Math.ceil(.008 * rate);
      this.reset();
    }
    reset() { this.target = null; this.left = this.count = 0; }
    prepare(value, frames) {
      if (this.target === null) this.current = this.target = value;
      if (this.target !== value) {
        this.target = value;
        this.step = (value - this.current) / this.duration;
        this.left = this.duration;
      }
      this.start = this.current;
      this.count = Math.min(this.left, frames);
      this.left -= this.count;
      this.current = this.left ? this.start + this.step * this.count : value;
    }
    at(i) { return i < this.count ? this.start + this.step * (i + 1) : this.target; }
  }

  // K-weighted short-term A/B measurement, not a whole-track LUFS scan.
  // Two transposed biquads per channel, with independent dry and wet state.
  class KWeight {
    constructor(rate) {
      const k = Math.tan(Math.PI * 1681.974450955533 / rate), q = k / .7071752369554196;
      const high = 10 ** (3.99984385397 / 20), mid = high ** .49966677415;
      const den = 1 + q + k * k;
      this.b0 = (high + mid * q + k * k) / den;
      this.b1 = 2 * (k * k - high) / den;
      this.b2 = (high - mid * q + k * k) / den;
      this.a1 = 2 * (k * k - 1) / den;
      this.a2 = (1 - q + k * k) / den;
      const h = Math.tan(Math.PI * 38.13547087602444 / rate), r = h / .5003270373238773;
      this.c1 = 2 * (h * h - 1) / (1 + r + h * h);
      this.c2 = (1 - r + h * h) / (1 + r + h * h);
      this.state = new Float64Array(8 * 4);
    }
    power(sample, channel) {
      const s = this.state, j = channel * 4;
      const shelf = this.b0 * sample + s[j];
      s[j] = this.b1 * sample - this.a1 * shelf + s[j + 1];
      s[j + 1] = this.b2 * sample - this.a2 * shelf;
      const filtered = shelf + s[j + 2];
      s[j + 2] = -2 * shelf - this.c1 * filtered + s[j + 3];
      s[j + 3] = shelf - this.c2 * filtered;
      return filtered * filtered;
    }
  }

  class MatchedAudition {
    constructor(rate, maxDelay) {
      this.rate = rate;
      this.maxDelay = maxDelay;
      this.dry = new KWeight(rate);
      this.wet = new KWeight(rate);
      // Allocate dry ring buffers lazily up to the active channel count.
      this.original = [];
      this.fade = 1 / (.015 * rate);
      this.smooth = 1 - Math.exp(-1 / (.06 * rate));
      this.reset();
    }
    ensureChannels(channels) {
      while (this.original.length < channels) this.original.push(new Float32Array(this.maxDelay));
    }
    resetMeter() {
      this.dry.state.fill(0);
      this.wet.state.fill(0);
      this.dryPower = this.wetPower = 0;
    }
    reset(bypass = false) {
      this.resetMeter();
      for (const ring of this.original) ring.fill(0);
      this.frames = 0;
      this.mix = bypass ? 1 : 0;
      this.dryGain = this.wetGain = 1;
      this.measuring = false;
    }
    process(input, output, delay, mode, bypass = false, warmup = 0, reference = null) {
      // Always clock the dry delay, even when loudness matching is off. An
      // ordinary A/B switch must address the same input frame on both sides.
      if (!mode && this.measuring) this.resetMeter();
      this.measuring = !!mode;
      this.ensureChannels(output.length);
      const frames = output[0].length;
      // Ordinary playback needs only the trailing dry history for the next
      // A/B switch. Skip metering, per-sample gain ramps and the wet copy.
      if (!mode && !bypass && !reference && this.mix === 0 && this.wetGain === 1 && this.dryGain === 1) {
        const first = Math.max(0, frames - delay);
        const start = (this.frames + first) % delay;
        for (let ch = 0; ch < output.length; ch++) {
          const src = input[ch], ring = this.original[ch];
          let pos = start;
          for (let i = first; i < frames; i++) {
            ring[pos] = src?.[i] || 0;
            if (++pos === delay) pos = 0;
          }
        }
        this.frames += frames;
        return;
      }
      let dry = 0, wet = 0;
      const targetDry = mode && this.dryPower > this.wetPower ? Math.sqrt(this.wetPower / this.dryPower) : 1;
      const targetWet = mode && this.wetPower > this.dryPower ? Math.sqrt(this.dryPower / this.wetPower) : 1;
      for (let i = 0; i < frames; i++) {
        const slot = this.frames % delay, ready = this.frames++ >= delay;
        this.dryGain += this.smooth * (targetDry - this.dryGain);
        this.wetGain += this.smooth * (targetWet - this.wetGain);
        if (i >= warmup) this.mix = bound(this.mix + (bypass || mode === 2 ? this.fade : -this.fade), 0, 1);
        const dryMix = this.mix * this.mix * (3 - 2 * this.mix);
        for (let ch = 0; ch < output.length; ch++) {
          // A saved preset already has the same processing delay as A.
          const original = reference ? reference[ch][i] : ready ? this.original[ch][slot] : 0;
          this.original[ch][slot] = input[ch]?.[i] || 0;
          const processed = output[ch][i];
          // Ignore the LFE in 5.1 and 7.1 loudness estimates.
          if (mode && ready && i >= warmup && !(ch === 3 && output.length >= 6)) {
            const weight = ch >= (output.length === 4 ? 2 : 4) ? 1.41 : 1;
            dry += weight * this.dry.power(original, ch);
            wet += weight * this.wet.power(processed, ch);
          }
          output[ch][i] = this.wetGain * (1 - dryMix) * processed + this.dryGain * dryMix * original;
        }
      }
      // Silence and isolated reverb tails cannot set the reference level.
      if (Math.min(dry, wet) > 1e-9 * frames) {
        const alpha = 1 - Math.exp(-frames / (.85 * this.rate));
        this.dryPower += alpha * (dry / frames - this.dryPower);
        this.wetPower += alpha * (wet / frames - this.wetPower);
      }
      if (!mode && this.dryGain > .99999 && this.wetGain > .99999) this.dryGain = this.wetGain = 1;
    }
  }

  // dB controls stay in double precision until the final PCM write.
  const masterGain = db => Number.isFinite(db) ? Math.exp(db * (Math.LN10 / 20)) : 1;
  function balanceGain(db) {
    const pan = Number.isFinite(db) ? bound(db, -20, 20) : 0;
    return {left: masterGain(-Math.max(0, pan)), right: masterGain(Math.min(0, pan))};
  }

  // Match the Float32 bus so the lookahead's sums return to zero exactly.
  const peakCeiling = Math.fround(masterGain(-.3));
  const programTarget = masterGain(-10.2);
  const sustainedLift = masterGain(.2);

  // Observe the requested mix, without gain or target clipping. The two
  // short poles suppress bass ripple before the phrase and program averages.
  class ProgramGain {
    constructor(rate) {
      this.smooth = -Math.expm1(-1 / (.014 * rate));
      this.phraseStep = -Math.expm1(-1 / (.22 * rate));
      this.integrate = -Math.expm1(-2 * Math.PI * .1 / rate);
      this.phraseWeight = this.integrate / this.phraseStep;
      this.drive = new ControlRamp(rate);
      this.reset();
    }
    reset() {
      this.power = this.filtered = this.phrase = this.program = 0;
      this.drive.reset();
    }
    observe(energy) {
      this.power += this.smooth * (energy - this.power);
      this.filtered += this.smooth * (this.power - this.filtered);
      this.phrase += this.phraseStep * (this.filtered - this.phrase);
      this.program += this.integrate * (this.filtered - this.program);
    }
    request(leveling, i) {
      const amount = this.drive.at(i);
      if (!amount) return 1;
      const predicted = this.program + this.phraseWeight * Math.max(0, this.phrase - this.program);
      const level = predicted * leveling * leveling;
      if (level <= .04 ** 2) return 1 + amount;
      const slope = 32 + 40 * amount;
      // Interpolate the output RMS across the knee. Ordered control
      // points keep the output increasing even with both knobs at full.
      if (level < .08 ** 2) {
        const x = Math.sqrt(level), t = (x - .04) / .04;
        const lo = .04 * (1 + amount);
        const hi = .08 * (1 + amount / (1 + slope * .08 ** 2));
        const mid = Math.min(1.5 * lo, hi);
        return ((1 - t) * ((1 - t) * lo + t * mid) + t * ((1 - t) * mid + t * hi)) / x;
      }
      const lift = 1 + amount / (1 + slope * level);
      return level * lift * lift > programTarget ** 2
        ? Math.min(lift, Math.max(sustainedLift, programTarget / Math.sqrt(level))) : lift;
    }
  }

  // An RMS ceiling can only remove gain. On bypass the power meter clears
  // and the applied trim exits smoothly, without altering program history.
  class RmsTrim {
    constructor(rate) {
      const follow = ms => -Math.expm1(-1000 / (rate * ms));
      this.speed = follow(10);
      this.attenuate = follow(4);
      this.recover = follow(350);
      this.bypass = follow(2.2);
      this.reset();
    }
    reset() { this.power = 0; this.gain = 1; }
    update(energy, target) {
      if (target) {
        this.power += this.speed * (energy - this.power);
        const limit = this.power > target * target ? target / Math.sqrt(this.power) : 1;
        this.gain += (limit < this.gain ? this.attenuate : this.recover) * (limit - this.gain);
      } else {
        this.power = 0;
        this.gain += this.bypass * (1 - this.gain);
        if (1 - this.gain < 1e-8) this.gain = 1;
      }
      return this.gain;
    }
  }

  // Attribute only the excess added by the bass send. Two 100 ms poles
  // reject individual hits. The next frame can reclaim up to half the send.
  class BassHeadroom {
    constructor(rate) {
      this.step = -Math.expm1(-1 / (.1 * rate));
      this.reset();
    }
    reset() { this.load = this.smoothed = 0; this.keep = 1; }
    observe(input, full, gain) {
      const excess = Math.max(0, Math.abs(full * gain) - Math.max(peakCeiling, Math.abs(input * gain)));
      this.load += this.step * (excess - this.load);
      this.smoothed += this.step * (this.load - this.smoothed);
      this.keep = 1 - .5 * this.smoothed / (.01 + this.smoothed);
    }
  }

  // One owner for the common main-channel gain. Each knob requests a
  // factor, then the RMS ceiling sees their product on the actual mix.
  class Loudness {
    constructor(rate) {
      const follow = ms => -Math.expm1(-1000 / (rate * ms));
      this.lift = new ProgramGain(rate);
      this.requested = new Float64Array(128);
      this.subGain = new Float64Array(128);
      this.trim = new RmsTrim(rate);
      this.reference = new RmsTrim(rate);
      this.bass = [new BassHeadroom(rate), new BassHeadroom(rate), null, new BassHeadroom(rate)];
      this.bypass = follow(2.2);
      this.phrase = follow(260);
      this.onset = follow(22);
      this.rise = follow(70);
      this.fall = follow(6);
      this.peakDecay = 1 - follow(180);
      this.interval = Math.max(1, Math.round(rate / 1000));
      this.amount = 0;
      this.reset();
    }
    resetBass() {
      for (const detector of this.bass) detector?.reset();
    }
    reset() {
      this.lift.reset();
      this.trim.reset();
      this.reference.reset();
      this.resetBass();
      this.fastPower = this.slowPower = this.peak = 0;
      this.gain = this.desired = 1;
      this.countdown = 0;
    }
    configure(value = 0) {
      const amount = bound(value || 0, 0, 4) / 4;
      if (amount === this.amount) return;
      this.amount = amount;
      this.countdown = 0;
      if (!amount) {
        this.fastPower = this.slowPower = this.peak = 0;
        this.desired = 1;
      }
    }
    targetGain() {
      // Below -60 dBFS leave the noise floor alone. Ease in across the
      // next 12 dB and allow at most 3 dB of upward gain per strength unit.
      const rms = Math.sqrt(Math.max(this.fastPower, this.slowPower));
      if (rms <= .001 || rms >= .125) return 1;
      const gate = Math.min(1, (rms - .001) / .003);
      const lift = Math.min(12, 20 * Math.log10(.125 / rms));
      return masterGain(this.amount * lift * gate * gate * (3 - 2 * gate));
    }
    level(energy, peak) {
      if (this.amount) {
        this.fastPower += this.onset * (energy - this.fastPower);
        this.slowPower += this.phrase * (energy - this.slowPower);
        this.peak = Math.max(peak, this.peak * this.peakDecay);
        if (--this.countdown <= 0) {
          this.desired = this.targetGain();
          this.countdown = this.interval;
        }
        const headroom = this.peak > .2 ? Math.max(1, .8 / this.peak) : 4;
        const aim = Math.min(headroom, this.desired);
        this.gain += (aim > this.gain ? this.rise : this.fall) * (aim - this.gain);
      } else if (this.gain !== 1) {
        this.gain += this.bypass * (1 - this.gain);
        if (this.gain - 1 < 1e-8) this.gain = 1;
      }
      return this.gain;
    }
    // Requests depend only on the full send. Keep both passes block-local:
    // the second reads the matching frame, never the end-of-block gain.
    measure(output, delta, sub, dynamics) {
      const { lift, requested, subGain } = this;
      const channels = output.length, left = output[0], right = output[1], frames = left.length;
      const scale = right ? .5 : 1;
      const measureLevel = this.amount > 0 || this.gain !== 1;
      lift.drive.prepare(dynamics - 1, frames);
      const measureLift = lift.drive.count || lift.drive.target;
      for (let i = 0; i < frames; i++) {
        // Refer both meters to the front pair. Active surround channels
        // add energy, silent extensions and LFE contribute none.
        const fullL = delta ? left[i] + delta[0][i] : left[i];
        const fullR = right ? (delta ? right[i] + delta[1][i] : right[i]) : 0;
        let energy = fullL * fullL + fullR * fullR;
        let peak = measureLevel ? Math.max(Math.abs(fullL), Math.abs(fullR)) : 0;
        for (let ch = 2; ch < channels; ch++) {
          if (ch === sub) continue;
          const x = output[ch][i];
          energy += x * x;
          if (measureLevel) peak = Math.max(peak, Math.abs(x));
        }
        energy *= scale;
        lift.observe(energy);
        const leveling = measureLevel ? this.level(energy, peak) : 1;
        const dynamic = measureLift ? lift.request(leveling, i) : 1;
        requested[i] = leveling * dynamic;
        // The LFE never receives the leveling boost. Let its dynamic gain
        // use the same program meter without reserving room for that boost.
        if (sub >= 0) subGain[i] = measureLift && leveling !== 1 ? lift.request(1, i) : dynamic;
      }
    }
    process(output, normalization = 0, dynamics = 1, send = null) {
      const delta = send?.delta;
      const channels = output.length, frames = output[0].length;
      const sub = channels === 6 || channels === 8 ? 3 : -1;
      const target = channels === 2 && normalization < 0 ? masterGain(normalization) : 0;
      if (frames > this.requested.length) {
        this.requested = new Float64Array(frames);
        this.subGain = new Float64Array(frames);
      }
      this.measure(output, delta, sub, dynamics);
      const { trim, reference, bass, requested, subGain } = this;
      const normalizing = channels === 2 && (target || trim.gain < 1 || reference.gain < 1);
      const left = output[0], right = output[1];
      if (!target) trim.power = reference.power = 0;
      for (let i = 0; i < frames; i++) {
        const boost = requested[i];
        const l = left[i], r = right ? right[i] : 0;
        const dl = delta ? delta[0][i] : 0, dr = delta && right ? delta[1][i] : 0;
        const fullL = l + dl, fullR = r + dr;
        const mixL = delta ? l + bass[0].keep * dl : l;
        const mixR = delta ? r + bass[1].keep * dr : r;
        let gain = boost, allowed = boost;
        if (normalizing) {
          const squared = boost * boost;
          const shared = fullL === mixL && fullR === mixR &&
            trim.power === reference.power && trim.gain === reference.gain;
          gain *= trim.update(.5 * (mixL * mixL + mixR * mixR) * squared, target);
          // A full-send reference prevents a reduced send from locking
          // itself out. Only the actual mix's trim is applied to PCM.
          if (shared) {
            allowed = gain;
            reference.power = trim.power;
            reference.gain = trim.gain;
          } else {
            const energy = .5 * (fullL * fullL + fullR * fullR);
            allowed = Math.min(gain, boost * reference.update(energy * squared, target));
          }
        }
        if (delta) {
          bass[0].observe(l, fullL, allowed);
          if (right) bass[1].observe(r, fullR, allowed);
        }
        left[i] = mixL * gain;
        if (right) right[i] = mixR * gain;
        for (let ch = 2; ch < channels; ch++) {
          const sample = output[ch][i];
          if (ch !== sub) output[ch][i] = sample * gain;
          else {
            const dynamic = subGain[i], b = delta ? delta[ch][i] : 0;
            output[ch][i] = (sample + bass[ch].keep * b) * dynamic;
            if (delta) bass[ch].observe(sample, sample + b, dynamic);
          }
        }
      }
      if (send?.retiring) this.resetBass();
    }
  }

  const api = {bound, ControlRamp, KWeight, MatchedAudition, masterGain, balanceGain, peakCeiling, Loudness};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MedoDSP = api;
})(globalThis);
