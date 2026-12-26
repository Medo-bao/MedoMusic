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

  // The program detector follows the energy of the unboosted mix. Keep
  // it independent of the per-channel peak envelopes: a single loud hit
  // should not turn down the next phrase. The two short poles reject
  // sub-bass ripple before the 0.1 Hz running average.
  const programTarget = masterGain(-10.2);
  const sustainedLift = masterGain(.2);
  class ProgramGain {
    constructor(rate) {
      this.smooth = -Math.expm1(-1 / (.014 * rate));
      this.integrate = -Math.expm1(-2 * Math.PI * .1 / rate);
      this.drive = new ControlRamp(rate);
      this.reset();
    }
    reset() {
      this.power = this.filtered = this.program = 0;
      this.drive.reset();
    }
    process(output, dynamics, target) {
      const frames = output[0].length, channels = output.length;
      const { smooth, integrate, drive } = this;
      // Do not spend headroom twice for a user-selected RMS target.
      const programLimit = target ? (target / dynamics) ** 2 : Infinity;
      drive.prepare(dynamics - 1, frames);
      const steady = drive.count === 0;
      let { power, filtered, program } = this;
      for (let i = 0; i < frames; i++) {
        let energy = 0;
        for (let ch = 0; ch < channels; ch++) {
          const sample = output[ch][i];
          energy += sample * sample;
        }
        power += smooth * (energy / channels - power);
        filtered += smooth * (power - filtered);
        program += integrate * (Math.min(filtered, programLimit) - program);
        if (steady && !drive.target) continue;
        // Only sustained energy can reduce the selected lift. Fade in the
        // knee from 4 to 8% RMS; short attacks keep the preceding gain.
        const amount = steady ? drive.target : drive.at(i);
        const knee = bound((program - .04 ** 2) / (.08 ** 2 - .04 ** 2), 0, 1);
        const pressure = program * knee * knee * (3 - 2 * knee);
        // With the 15% setting, a sustained 0.18 RMS mix gets about
        // +2 dB, close to the earlier output. Very quiet details keep
        // the full selected lift and every slider step remains monotonic.
        const lift = 1 + amount / (1 + (32 + 40 * amount) * pressure);
        const gain = program * lift * lift > programTarget ** 2
          ? Math.min(lift, Math.max(sustainedLift, programTarget / Math.sqrt(program))) : lift;
        for (let ch = 0; ch < channels; ch++) output[ch][i] *= gain;
      }
      this.power = power; this.filtered = filtered; this.program = program;
    }
  }

  // Level quiet passages before dynamics. A stereo RMS ceiling, when
  // requested, has the last word on the combined gain.
  class Loudness {
    constructor(rate) {
      const follow = ms => -Math.expm1(-1000 / (rate * ms));
      this.lift = new ProgramGain(rate);
      this.rmsSpeed = follow(10);
      this.attenuate = follow(4);
      this.recover = follow(350);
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
    reset() {
      this.lift.reset();
      this.normalizationPower = this.fastPower = this.slowPower = this.peak = 0;
      this.normalizationGain = this.gain = this.desired = 1;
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
    normalize(left, right, target) {
      if (!target) this.normalizationPower = 0;
      let power = this.normalizationPower, trim = this.normalizationGain;
      if (!target && trim === 1) return;
      for (let i = 0; i < left.length; i++) {
        if (target) {
          const energy = (left[i] * left[i] + right[i] * right[i]) * .5;
          power += this.rmsSpeed * (energy - power);
          const limit = power > target * target ? target / Math.sqrt(power) : 1;
          trim += (limit < trim ? this.attenuate : this.recover) * (limit - trim);
        } else {
          trim += this.bypass * (1 - trim);
          if (1 - trim < 1e-8) { trim = 1; break; }
        }
        left[i] *= trim;
        right[i] *= trim;
      }
      this.normalizationPower = power;
      this.normalizationGain = trim;
    }
    targetGain(goal) {
      // Below -60 dBFS leave the noise floor alone. Ease in across the
      // next 12 dB and allow at most 3 dB of upward gain per strength unit.
      const rms = Math.sqrt(Math.max(this.fastPower, this.slowPower));
      if (rms <= .001 || rms >= goal) return 1;
      const gate = Math.min(1, (rms - .001) / .003);
      const lift = Math.min(12, 20 * Math.log10(goal / rms));
      return masterGain(this.amount * lift * gate * gate * (3 - 2 * gate));
    }
    process(output, normalization = 0, dynamics = 1) {
      const stereo = output.length === 2;
      const target = stereo && normalization < 0 ? masterGain(normalization) : 0;
      // Reserve the requested quiet lift rather than leveling into a ceiling
      // that the next stage would immediately have to pull down again.
      if (this.amount || this.gain !== 1) this.level(output, target ? Math.min(.125, target / dynamics) : .125);
      this.lift.process(output, dynamics, target);
      if (stereo) this.normalize(output[0], output[1], target);
    }
    level(output, goal) {
      const channels = output.length, frames = output[0].length;
      const sub = channels === 6 || channels === 8 ? 3 : -1;
      const count = channels - (sub < 0 ? 0 : 1);
      let gain = this.gain;
      for (let i = 0; i < frames; i++) {
        if (this.amount) {
          let sum = 0, peak = 0;
          for (let ch = 0; ch < channels; ch++) {
            if (ch === sub) continue;
            const x = output[ch][i];
            sum += x * x;
            peak = Math.max(peak, Math.abs(x));
          }
          const energy = sum / count;
          this.fastPower += this.onset * (energy - this.fastPower);
          this.slowPower += this.phrase * (energy - this.slowPower);
          this.peak = Math.max(peak, this.peak * this.peakDecay);
          if (--this.countdown <= 0) {
            this.desired = this.targetGain(goal);
            this.countdown = this.interval;
          }
          const headroom = this.peak > .2 ? Math.max(1, .8 / this.peak) : 4;
          const aim = Math.min(headroom, this.desired);
          gain += (aim > gain ? this.rise : this.fall) * (aim - gain);
        } else {
          gain += this.bypass * (1 - gain);
          if (gain - 1 < 1e-8) { gain = 1; break; }
        }
        for (let ch = 0; ch < channels; ch++) {
          if (ch !== sub) output[ch][i] *= gain;
        }
      }
      this.gain = gain;
    }
  }

  const api = {bound, ControlRamp, KWeight, MatchedAudition, masterGain, balanceGain, Loudness};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MedoDSP = api;
})(globalThis);
