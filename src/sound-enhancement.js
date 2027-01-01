// SPDX-License-Identifier: LicenseRef-MITNC-1.0
(function (root) {
  const core = root.MedoDSP || (typeof require === 'function' && require('./sound-effects.js'));
  const frequencies = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const frequencyRanges = frequencies.map((frequency, i) => [
    i ? Math.ceil(Math.sqrt(frequencies[i - 1] * frequency)) : 20,
    i < frequencies.length - 1 ? Math.floor(Math.sqrt(frequency * frequencies[i + 1])) : 20000
  ]);
  // Store all five controls in percent.
  /** @type {MedoSoundApi["EFFECT_KEYS"]} */
  const EFFECT_KEYS = ["clarity", "ambience", "surround", "dynamics", "bass"];
  const EFFECT_RANGE = { min: 0, max: 100 };
  const MASTER_GAIN_RANGE = { min: -20, max: 20 };
  const BALANCE_RANGE = { min: -20, max: 20 };
  // The slider only selects an active target. The worklet and old saves use 0 for bypass.
  const NORMALIZATION_RANGE = { min: -40, max: -1, default: -18 };
  const VOLUME_LEVELING_RANGE = { min: 0, max: 4, step: .5 };
  // Distinguish a factory snapshot from a later manual return to its old values.
  const FORMAT_VERSION = 12;
  const presets = {
    flat: { name: '默认', eq: [0,0,0,0,0,0,0,0,0,0], clarity: 0, ambience: 0, surround: 0, dynamics: 0, bass: 0, masterGain: 0, balance: 0, normalization: 0, volumeLeveling: 0 },
    // A broad 55 Hz bell supports the lighter 90 Hz boost. Keep the
    // vocal range clear of the low mids and temper the exciter at 6.6 kHz.
    algorithm: { name: '作者推荐（新版）', eq: [.5,1,0,-.5,0,.5,.5,0,-1,.5],
      centers: [31,55,125,280,500,1000,1700,4000,6600,16000],
      q: [Math.SQRT2,1,Math.SQRT2,1.6,Math.SQRT2,Math.SQRT2,1.28,Math.SQRT2,1.7,Math.SQRT2],
      clarity: 2, ambience: 0, surround: 8, dynamics: 6, bass: 2, masterGain: 0, balance: 0, normalization: 0, volumeLeveling: 0 },
    recommended: { name: '作者推荐（旧版）', eq: [2,2,1.5,1,0,0,0,0,.5,1.5],
      centers: [31,63,109,267,354,1000,2000,4000,8600,16000],
      clarity: 10, ambience: 17, surround: 13, dynamics: 18, bass: 10, masterGain: 0, balance: 0, normalization: 0, volumeLeveling: 0 }
  };
  const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));

  function normalize(value = {}) {
    value ||= {};
    const state = {
      formatVersion: FORMAT_VERSION,
      enabled: value.enabled === true,
      preset: typeof value.preset === 'string' && (Object.hasOwn(presets, value.preset) || /^user-[a-z0-9-]+$/.test(value.preset)) ? value.preset : 'custom',
      centers: frequencies.map((frequency, i) => {
        const valueHz = Number(value.centers?.[i]);
        return Number.isFinite(valueHz) && valueHz > 0 ? clamp(Math.round(valueHz), ...frequencyRanges[i]) : frequency;
      }),
      q: frequencies.map((_, i) => core.bandQ(value.q?.[i])),
      eq: frequencies.map((_, i) => clamp(value.eq?.[i], -12, 12))
    };
    for (const key of EFFECT_KEYS) state[key] = clamp(value[key], EFFECT_RANGE.min, EFFECT_RANGE.max);
    state.masterGain = clamp(value.masterGain, MASTER_GAIN_RANGE.min, MASTER_GAIN_RANGE.max);
    state.balance = clamp(value.balance, BALANCE_RANGE.min, BALANCE_RANGE.max);
    state.normalization = clamp(value.normalization, NORMALIZATION_RANGE.min, 0);
    if (!state.normalization && Number.isFinite(value.normalizationTarget) && value.normalizationTarget < 0) {
      state.normalizationTarget = clamp(value.normalizationTarget, NORMALIZATION_RANGE.min, NORMALIZATION_RANGE.max);
    }
    state.volumeLeveling = Math.round(clamp(value.volumeLeveling, VOLUME_LEVELING_RANGE.min, VOLUME_LEVELING_RANGE.max) / VOLUME_LEVELING_RANGE.step) * VOLUME_LEVELING_RANGE.step;
    return /** @type {SoundSettings} */ (state);
  }

  // Read old saves as data only. Percentages, edited centers and IDs survive
  // a round trip. 1.6.3 wrote the two knobs in physical slider units.
  function fromStorage(value = {}) {
    if (!value || value.formatVersion || Object.hasOwn(value, 'masterGain') || Object.hasOwn(value, 'balance'))
      return normalize(value);
    return normalize({...value,
      clarity: clamp(value.clarity, 0, 4) * 25,
      bass: clamp(value.bass, 0, 6) * (100 / 6)
    });
  }

  // Continuous low-travel response. Keep the zero and full-scale anchors
  // while making the first few percent useful at normal listening levels.
  function toneAmount(percent, share, knee) {
    const x = clamp(percent, 0, 100) / 100;
    return x + share * x * (1 - x) / (x + knee);
  }

  function effectControls(state) {
    return {
      clarity: 3.4 * toneAmount(state.clarity, .40, .10),
      ambience: state.ambience / 100,
      surround: core.widthBoost(state.surround),
      bass: 15 * toneAmount(state.bass, .35, .13),
      dynamics: core.dynamicsGain(state.dynamics)
    };
  }

  const { latencyFrames } = core;

  function applyProfile(profile, prefix, set) {
    frequencies.forEach((_, i) => {
      set(prefix + 'gain' + i, profile.eq[i]);
      set(prefix + 'frequency' + i, profile.centers[i]);
      set(prefix + 'q' + i, profile.q[i]);
    });
    for (const [name, value] of Object.entries(effectControls(profile))) set(prefix + name, value);
    for (const key of ['masterGain','balance','normalization','volumeLeveling']) set(prefix + key, profile[key]);
  }

  function create(context, source, destination, onError = null, onReady = null, coldStart = null) {
    // Seed the node atomically while the destination is suspended. The first
    // update then only has to schedule any audition or intervening changes.
    const initial = !!coldStart?.enabled && context.state === 'suspended';
    const primeSurround = initial && context.sampleRate > 96000;
    const values = {};
    if (initial) {
      applyProfile(normalize(coldStart), '', (key, value) => { values[key] = value; });
      values.bypass = values.audition = values.reference = 0;
    }
    const chain = new AudioWorkletNode(context, 'medo-sound', {
      numberOfInputs: 1, numberOfOutputs: 1, channelCount: 8, channelCountMode: 'clamped-max',
      parameterData: values, processorOptions: { notifyReady: !!onReady, initial, primeSurround }
    });
    // Leave the caller's dry connection intact until construction and the
    // initial parameter update have succeeded.
    try {
      chain.connect(destination);
      source.connect(chain);
    } catch (error) {
      chain.port.postMessage('dispose');
      chain.disconnect();
      throw error;
    }
    let connected = true, reference = null, revision = 0;
    // Stereo setup overlaps device startup. Only high-rate surround needs
    // a handshake before resume. 'ready' always requires real input.
    let finish;
    /** @type {Promise<void> | null} */
    const prepared = primeSurround ? new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Sound processor preparation timed out')), 1500);
      finish = () => { clearTimeout(timeout); resolve(); };
    }) : null;
    chain.port.onmessage = ({data}) => {
      if (data === 'prepared') finish?.();
      if (data === 'ready') onReady?.();
    };
    chain.onprocessorerror = () => {
      finish?.();
      onError?.(new Error('Sound processor stopped'));
    };
    return {
      prepared,
      dispose() {
        if (!connected) return;
        connected = false;
        finish?.();
        chain.onprocessorerror = null;
        chain.port.onmessage = null;
        chain.port.postMessage('dispose');
        source.disconnect(chain);
        chain.disconnect();
      },
      reset() { chain.port.postMessage('reset'); },
      update(settings, compare = false, immediate = false, match = false, against = null) {
        const state = normalize(settings);
        const next = state.enabled && match ? against : null;
        // Keep the profile, EQ and trims on the same audio clock tick,
        // skipping unchanged AudioParams during interactive slider drags.
        const time = context.currentTime;
        function set(name, value) {
          if (!immediate && values[name] === value) return;
          // No future events are queued. Ramps are handled inside the DSP.
          chain.parameters.get(name).setValueAtTime(value, time);
          values[name] = value;
        }
        applyProfile(state, '', set);
        // B must be clocked atomically with the A/B switch. A port message
        // may otherwise miss the first render quantum, especially offline.
        if (reference !== next) {
          reference = next;
          if (reference) {
            applyProfile(normalize(reference), 'ref_', set);
            revision = (revision % 65535) + 1;
          }
          set('reference', reference ? revision : 0);
        }
        const active = state.enabled && !compare;
        // Matched comparison keeps the wet reference running on both sides.
        const audition = state.enabled && match ? (compare ? 2 : 1) : 0;
        set('audition', audition);
        set('bypass', active || audition ? 0 : 1);
        return { active };
      }
    };
  }

  const modules = new WeakMap();
  function workletModuleUrl() {
    if (typeof root.medo?.soundWorkletUrl === 'string' && root.medo.soundWorkletUrl) {
      return root.medo.soundWorkletUrl;
    }
    const base = root.document?.baseURI || root.location?.href;
    return base ? new URL('./sound-worklet-entry.mjs', base).href : './sound-worklet-entry.mjs';
  }
  function prepare(context) {
    if (!modules.has(context)) {
      const url = workletModuleUrl();
      modules.set(context, context.audioWorklet.addModule(url).catch(error => {
        modules.delete(context);
        throw error;
      }));
    }
    return modules.get(context);
  }

  root.MedoSound = {
    frequencies, frequencyRanges, presets, normalize, fromStorage, effectControls, FORMAT_VERSION, prepare, create, workletModuleUrl, latencyFrames,
    Q_RANGE: core.Q_RANGE, EFFECT_KEYS, EFFECT_RANGE, MASTER_GAIN_RANGE, BALANCE_RANGE, NORMALIZATION_RANGE, VOLUME_LEVELING_RANGE
  };
})(typeof window === 'undefined' ? globalThis : window);
