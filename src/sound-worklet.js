// SPDX-License-Identifier: LicenseRef-MITNC-1.0
// One full-rate signal path per auditioned preset. The render thread
// reuses channel history across layout changes and resets.
(function installSoundWorklet(root) {
  const dsp = typeof module !== 'undefined' && module.exports ? require('./sound-effects.js') : root.MedoDSP;
  const { ControlRamp, MatchedAudition, MusicClarity, MusicEqualizer,
    MusicReverb, StereoWidth, MusicMaximizer, latencyFrames } = dsp;

  // [name, first channel, count]. The subwoofer only receives the EQ,
  // bass, aligned dry delay and linked dynamics.
  const layouts = {
    1: [['front', 0, 1]],
    2: [['front', 0, 2]],
    4: [['front', 0, 2], ['rear', 2, 2]],
    6: [['front', 0, 2], ['center', 2, 1], ['rear', 4, 2]],
    8: [['front', 0, 2], ['center', 2, 1], ['rear', 4, 2], ['side', 6, 2]]
  };

  class Chain {
    constructor(rate) {
      this.rate = rate;
      this.excitationDelay = MusicClarity.delayFor(rate);
      this.delay = latencyFrames(rate);
      this.eq = new MusicEqualizer(rate);
      this.maximizer = new MusicMaximizer(rate);
      this.clarity = new ControlRamp(rate);
      this.width = new ControlRamp(rate);
      this.room = new ControlRamp(rate);
      this.dryLines = [];
      this.channelGroup = Array(8);
      this.poolByRole = Object.create(null);
      this.groups = [];
      this.channels = 0;
      this.controls = {};
    }
    configureChannels(channels) {
      this.channels = channels;
      this.eq.reset();
      this.maximizer.reset(channels);
      this.clarity.reset();
      this.clarityTail = 0;
      this.width.reset();
      this.room.reset();
      this.dryIndex = 0;
      while (this.dryLines.length < channels) this.dryLines.push(new Float32Array(this.excitationDelay));
      for (let ch = 0; ch < channels; ch++) this.dryLines[ch].fill(0);
      this.groups.length = 0;
      this.channelGroup.fill(null);
      for (const [role, offset, count] of layouts[channels] || []) {
        let group = this.poolByRole[role];
        if (group) {
          group.clarity.reset();
          group.reverb?.reset();
          group.width.reset();
        } else {
          group = this.poolByRole[role] = {
            clarity: new MusicClarity(this.rate),
            reverb: null,
            width: new StereoWidth(this.rate),
            pair: new Float32Array(2)
          };
        }
        group.offset = offset;
        group.count = count;
        this.groups.push(group);
        for (let i = 0; i < count; i++) this.channelGroup[offset + i] = group;
      }
    }
    process(input, output, settings) {
      const frames = output[0].length;
      if (this.channels !== output.length) this.configureChannels(output.length);
      for (let ch = 0; ch < output.length; ch++) {
        const data = input[ch];
        if (data?.length === frames) output[ch].set(data);
        else for (let i = 0; i < frames; i++) output[ch][i] = data?.[i] || 0;
      }
      if (settings.bypass) return;
      this.eq.process(output, settings);
      this.clarity.prepare(settings.clarity || 0, frames);
      this.width.prepare(settings.surround || 0, frames);
      this.room.prepare(dsp.bound(settings.ambience || 0, 0, 1), frames);
      // The symmetric oversampling filters still contain an audible tail
      // when the input ramp reaches zero. Drain their full impulse response
      // across render blocks before returning to the dry-only fast path.
      if (!this.clarity.target && this.clarity.count) {
        this.clarityTail = this.clarity.count + 2 * this.excitationDelay;
      }
      const excite = this.clarity.target || this.clarityTail;
      const widen = this.width.target || this.width.count;
      const reverb = this.room.target || this.room.count;
      // Delay the direct path even with clarity at zero, including LFE.
      for (let ch = 0; ch < output.length; ch++) {
        const group = excite && this.channelGroup[ch];
        if (group) {
          if (ch === group.offset) group.clarity.process(
            output[ch], group.count === 2 ? output[ch + 1] : null,
            this.dryLines[ch], this.dryLines[ch + 1], this.dryIndex, this.clarity);
          continue;
        }
        const data = output[ch], line = this.dryLines[ch];
        let index = this.dryIndex;
        for (let i = 0; i < frames; i++) {
          const x = data[i];
          data[i] = line[index];
          line[index] = x;
          if (++index === line.length) index = 0;
        }
      }
      this.dryIndex = (this.dryIndex + frames) % this.excitationDelay;
      if (widen || reverb) this.processEffects(output, frames, widen, reverb);
      if (this.clarity.target || this.clarity.count) {
        for (const group of this.groups) {
          group.clarity.deEsser.process(output[group.offset],
            group.count === 2 ? output[group.offset + 1] : null, this.clarity);
        }
      }
      if (this.clarityTail) {
        this.clarityTail = Math.max(0, this.clarityTail - frames);
        if (!this.clarityTail && !this.clarity.current) {
          for (const group of this.groups) group.clarity.reset();
        }
      }
      const bass = this.eq.bassDelta(output, settings.bass);
      this.maximizer.process(output, settings, bass);
    }
    processEffects(output, frames, widen, reverb) {
      const { room, width } = this;
      for (const group of this.groups) {
        const left = output[group.offset], right = group.count === 2 ? output[group.offset + 1] : null;
        const pair = group.pair;
        if (reverb) group.reverb ||= new MusicReverb(this.rate);
        // Ramped and steady controls use the same mix. Silent surround
        // channels still advance their delay lines to drain old echoes.
        for (let i = 0; i < frames; i++) {
          let l = left[i], r = right ? right[i] : 0;
          if (reverb) {
            const level = room.at(i), dry = 1 - .103 * level, wet = .273 * level;
            group.reverb.processStereo(l, right ? r : l, pair, level);
            l = dry * l + wet * (right ? pair[0] : .5 * (pair[0] + pair[1]));
            if (right) r = dry * r + wet * pair[1];
          }
          if (widen && right) {
            group.width.process(l, r, width.at(i), pair);
            l = pair[0]; r = pair[1];
          }
          left[i] = l;
          if (right) right[i] = r;
        }
        if (widen && !width.current) group.width.reset();
        if (reverb && !room.current) group.reverb.reset();
      }
    }
  }

  dsp.Chain = Chain;
  if (typeof module !== 'undefined' && module.exports) module.exports = dsp;
  if (typeof AudioWorkletProcessor === 'undefined') return;

  const control = (name, minValue, maxValue, defaultValue = 0) =>
    ({name, minValue, maxValue, defaultValue, automationRate: 'k-rate'});
  const bands = Array.from({length: 10}, (_, i) => [control('gain' + i, -12, 12),
    control('frequency' + i, 20, 20000, 1000),
    control('q' + i, dsp.Q_RANGE.min, dsp.Q_RANGE.max, dsp.Q_RANGE.default)]);
  const effects = [control('clarity', 0, 3.4), control('ambience', 0, 1),
    control('surround', 0, 3), control('bass', 0, 15), control('dynamics', 1, 4, 1),
    control('masterGain', -20, 20), control('balance', -20, 20),
    control('normalization', -40, 0), control('volumeLeveling', 0, 4)];
  const descriptors = [...bands.flat(), ...effects];

  const controlNames = ['', 'ref_'].map(prefix => ({
    gains: bands.map(pair => prefix + pair[0].name),
    frequencies: bands.map(pair => prefix + pair[1].name),
    q: bands.map(pair => prefix + pair[2].name),
    effects: effects.map(effect => prefix + effect.name)
  }));
  function setControls(chain, parameters, names = controlNames[0]) {
    for (let i = 0; i < bands.length; i++) {
      chain.eq.setBand(i, parameters[names.frequencies[i]][0], parameters[names.gains[i]][0], parameters[names.q[i]][0]);
    }
    for (let i = 0; i < effects.length; i++) chain.controls[effects[i].name] = parameters[names.effects[i]][0];
  }

  class MusicProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [control('bypass', 0, 1), control('audition', 0, 2), control('reference', 0, 65535),
        ...descriptors, ...descriptors.map(p => ({...p, name: 'ref_' + p.name}))];
    }
    constructor(options) {
      super();
      this.notifyReady = options?.processorOptions?.notifyReady;
      this.delay = latencyFrames(sampleRate);
      this.audition = new MatchedAudition(sampleRate, this.delay);
      this.main = this.alternative = null;
      this.scratch = [];
      this.channels = 0;
      this.disposed = false;
      this.port.onmessage = ({data}) => {
        if (data === 'reset') this.channels = 0;
        if (data === 'dispose') this.disposed = true;
      };
      if (options?.processorOptions?.initial) this.prime(options.parameterData, options.processorOptions.primeSurround);
    }
    prime(values, surround) {
      // The short stereo pass does not allocate the other channel groups.
      // At high rates also exercise the mono centre, LFE and surround paths.
      // Use frozen buses as in Web Audio and a non-silent triangle per
      // channel so the first device callback need not compile the dynamics.
      const parameters = {};
      for (const name in values) parameters[name] = Float32Array.of(values[name]);
      const passes = surround ? [[2, 8], [8, 56]] : [[2, 8]];
      for (const [channels, blocks] of passes) {
        const input = Object.freeze(Array.from({length: channels}, () => new Float32Array(128)));
        const output = Object.freeze(input.map(() => new Float32Array(128)));
        for (let block = 0; block < blocks; block++) {
          for (let ch = 0; ch < channels; ch++) {
            const data = input[ch];
            for (let i = 0; i < data.length; i++) {
              const phase = ((block * 128 + i) * (ch + 2)) & 2047;
              data[i] = .18 * (Math.abs(phase / 512 - 2) - 1);
            }
          }
          this.render(input, output, parameters);
        }
      }
      // Reuse the normal layout reset on the first real quantum. This
      // clears filter, delay, limiter and audition history even for 7.1.
      this.channels = 0;
      if (surround) this.port.postMessage('prepared');
    }
    process(inputs, outputs, parameters) {
      if (this.disposed) return false;
      this.render(inputs[0], outputs[0], parameters);
      if (this.notifyReady && this.audition.frames >= this.delay) {
        this.notifyReady = false;
        this.port.postMessage('ready');
      }
      return true;
    }
    render(input, output, parameters) {
      const frames = output[0].length;
      const bypass = Boolean(parameters.bypass[0]), mode = parameters.audition[0];
      const requested = mode ? parameters.reference[0] : 0;
      if (this.channels !== output.length) {
        this.channels = output.length;
        this.running = false;
        this.reference = 0;
        this.warmup = 0;
        this.audition.reset(bypass || (mode === 2 && !requested));
      }
      if (!bypass) {
        if (!this.running) {
          this.main ||= new Chain(sampleRate);
          this.main.configureChannels(this.channels);
          this.running = true;
          this.warmup = this.delay;
        }
        setControls(this.main, parameters);
      }
      if (this.running) this.main.process(input, output, this.main.controls);
      else for (const channel of output) channel.fill(0);

      // Fade back to A before loading a replacement B. The separate state
      // exists only for comparing two presets of the same engine.
      if (requested !== this.reference && !this.audition.mix) {
        this.reference = requested;
        this.audition.resetMeter();
        if (requested) {
          this.alternative ||= new Chain(sampleRate);
          this.alternative.configureChannels(this.channels);
          setControls(this.alternative, parameters, controlNames[1]);
          this.warmup = this.delay;
        }
      }
      if (this.reference) {
        if (this.scratch.length !== this.channels || this.scratch[0]?.length !== frames)
          this.scratch = output.map(() => new Float32Array(frames));
        this.alternative.process(input, this.scratch, this.alternative.controls);
      }
      const changing = this.reference !== requested;
      this.audition.process(input, output, this.delay, changing ? 0 : mode,
        !changing && bypass, this.warmup, this.reference ? this.scratch : null);
      this.warmup = Math.max(0, this.warmup - frames);
      if (bypass && this.audition.mix === 1) this.running = false;
    }
  }
  registerProcessor('medo-sound', MusicProcessor);
})(globalThis);
