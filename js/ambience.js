// Sleep Mix — procedural ambience engine (Web Audio API, no audio files needed)

const rand = (a, b) => a + Math.random() * (b - a);

function makeNoiseBuffer(ctx, type, seconds = 8) {
  const sr = ctx.sampleRate;
  const L = Math.floor(sr * seconds);
  const F = Math.floor(sr * 0.5); // crossfade tail so the loop is seamless
  const buf = ctx.createBuffer(2, L, sr);
  for (let ch = 0; ch < 2; ch++) {
    const tmp = new Float32Array(L + F);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < L + F; i++) {
      const w = Math.random() * 2 - 1;
      let v;
      if (type === 'white') v = w * 0.5;
      else if (type === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        v = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      } else { last = (last + 0.02 * w) / 1.02; v = last * 3.5; }
      tmp[i] = v;
    }
    const out = buf.getChannelData(ch);
    out.set(tmp.subarray(0, L));
    const brown = type === 'brown';
    for (let i = 0; i < F; i++) {
      const k = i / F;
      const a = brown ? k : Math.sqrt(k), b = brown ? 1 - k : Math.sqrt(1 - k);
      out[i] = tmp[i] * a + tmp[L + i] * b;
    }
  }
  return buf;
}

function makeImpulse(ctx, seconds = 3.5, decay = 2.5) {
  const L = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, L, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < L; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / L, decay);
  }
  return buf;
}

// A small toolkit handed to each layer; tracks nodes/timers so a layer can be torn down cleanly.
function kit(e) {
  const ctx = e.ctx, nodes = [], stops = [];
  const k = {
    ctx, e,
    noise(type, rate = 1) {
      const s = ctx.createBufferSource();
      s.buffer = e.noise[type]; s.loop = true; s.playbackRate.value = rate;
      s.start(ctx.currentTime, Math.random() * s.buffer.duration);
      nodes.push(s); return s;
    },
    osc(type, freq) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.start();
      nodes.push(o); return o;
    },
    filter(type, freq, Q = 0.7) {
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = Q; return f;
    },
    gain(v = 1) { const g = ctx.createGain(); g.gain.value = v; return g; },
    track(n) { nodes.push(n); return n; },
    pan(v) {
      if (!ctx.createStereoPanner) return ctx.createGain();
      const p = ctx.createStereoPanner(); p.pan.value = v; return p;
    },
    chain(...n) { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; },
    lfo(freq, depth, target) { const o = k.osc('sine', freq); const g = k.gain(depth); o.connect(g); g.connect(target); return o; },
    // Look-ahead scheduler: fn(t) schedules an event at t and returns the next event time.
    every(fn, lookahead = 2) {
      let next = ctx.currentTime + 0.1, alive = true;
      const tick = () => {
        if (!alive) return;
        if (next < ctx.currentTime) next = ctx.currentTime + 0.05; // skip backlog after throttling
        const horizon = ctx.currentTime + lookahead;
        while (next < horizon) next = fn(next);
      };
      tick();
      const id = setInterval(tick, 250);
      stops.push(() => { alive = false; clearInterval(id); });
    },
    // One-shot filtered noise burst (raindrop, crackle…), self-cleaning.
    shot(t, dest, { noise = 'white', ft = 'bandpass', f = 3000, Q = 1, a = 0.002, d = 0.05, amp = 0.3, pan = 0 } = {}) {
      const s = ctx.createBufferSource(); s.buffer = e.noise[noise];
      const fl = k.filter(ft, f, Q), g = k.gain(0), p = k.pan(pan);
      k.chain(s, fl, g, p, dest);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(Math.max(amp, 0.0002), t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
      s.start(t, Math.random() * (s.buffer.duration - 1));
      s.stop(t + a + d + 0.05);
      s.onended = () => { s.disconnect(); fl.disconnect(); g.disconnect(); p.disconnect(); };
    },
    stop() {
      stops.forEach(f => f());
      nodes.forEach(n => { try { n.stop(); } catch {} try { n.disconnect(); } catch {} });
    },
  };
  return k;
}

const smooth = (param, v, k, tc = 0.4) => param.setTargetAtTime(v, k.ctx.currentTime, tc);

function noiseLayer(id, name, type, level, vol) {
  return {
    id, name, level, vol, group: 'noise',
    param: { label: 'Tone', def: 55, fmt: v => (v < 34 ? 'Dark' : v < 67 ? 'Warm' : 'Bright') },
    create(k, out, p) {
      const lp = k.filter('lowpass', 1000, 0.5);
      k.chain(k.noise(type), lp, out);
      const set = v => smooth(lp.frequency, 150 * Math.pow(120, v), k);
      set(p); return { set };
    },
  };
}

export const LAYERS = [
  {
    id: 'rain', name: 'Rain', level: 1, vol: 60,
    param: { label: 'Intensity', def: 50 },
    create(k, out, p) {
      let P = p;
      const bed = k.gain(0.5), lp = k.filter('lowpass', 5000);
      k.chain(k.noise('pink'), k.filter('highpass', 400), lp, bed, out);
      const drops = k.gain(0.5); drops.connect(out);
      const set = v => { P = v; smooth(bed.gain, 0.25 + 0.6 * v, k); smooth(lp.frequency, 2500 + 6000 * v, k); };
      set(p);
      k.every(t => {
        k.shot(t, drops, { f: rand(2500, 8000), Q: rand(3, 10), d: rand(0.015, 0.06), amp: rand(0.04, 0.3), pan: rand(-0.6, 0.6) });
        return t + rand(0.004, 0.05) / (0.25 + P * 1.5);
      });
      return { set };
    },
  },
  {
    id: 'thunder', name: 'Distant thunder', level: 1.4, vol: 40,
    param: { label: 'Frequency', def: 40, fmt: v => (v < 34 ? 'Rare' : v < 67 ? 'Some' : 'Often') },
    create(k, out, p) {
      let P = p; const ctx = k.ctx;
      const roll = t => {
        const s = ctx.createBufferSource(); s.buffer = k.e.noise.brown;
        const lp = k.filter('lowpass', rand(90, 220), 0.8), g = k.gain(0), pn = k.pan(rand(-0.6, 0.6));
        k.chain(s, lp, g, pn, out);
        const peak = rand(0.5, 1), atk = rand(0.3, 1.4);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(peak, t + atk);
        g.gain.setTargetAtTime(peak * rand(0.4, 0.7), t + atk, 0.6);
        g.gain.setTargetAtTime(peak * rand(0.6, 0.9), t + atk + rand(1, 2), 0.4); // second rumble
        g.gain.setTargetAtTime(0, t + atk + rand(2.5, 4), rand(1.5, 3));
        s.start(t, Math.random() * 6); s.stop(t + 18);
        s.onended = () => { s.disconnect(); lp.disconnect(); g.disconnect(); pn.disconnect(); };
      };
      let first = true;
      k.every(t => {
        if (first) { first = false; roll(t + 1.5); return t + rand(15, 30); }
        roll(t); return t + rand(20, 60) * (1.7 - P * 1.3);
      }, 3);
      return { set: v => { P = v; } };
    },
  },
  {
    id: 'ocean', name: 'Ocean waves', level: 1.1, vol: 60,
    param: { label: 'Swell', def: 50, fmt: v => (v < 34 ? 'Short' : v < 67 ? 'Medium' : 'Long') },
    create(k, out, p) {
      let P = p;
      const body = k.gain(0.15), lp = k.filter('lowpass', 500, 0.5);
      k.chain(k.noise('brown'), lp, body, out);
      const foam = k.gain(0);
      k.chain(k.noise('pink'), k.filter('highpass', 1200), foam, out);
      k.every(t => {
        const len = rand(7, 12) * (0.6 + P * 0.8), up = len * rand(0.35, 0.5), peak = rand(0.7, 1);
        body.gain.setTargetAtTime(peak, t, up / 3);
        body.gain.setTargetAtTime(0.12, t + up, (len - up) / 3.5);
        lp.frequency.setTargetAtTime(rand(900, 1600), t, up / 3);
        lp.frequency.setTargetAtTime(350, t + up, (len - up) / 3);
        foam.gain.setTargetAtTime(peak * 0.22, t + up * 0.8, up / 4);
        foam.gain.setTargetAtTime(0, t + up * 1.1, (len - up) / 4);
        return t + len;
      }, 4);
      return { set: v => { P = v; } };
    },
  },
  {
    id: 'wind', name: 'Wind', level: 2.2, vol: 40,
    param: { label: 'Strength', def: 40 },
    create(k, out, p) {
      const bp = k.filter('bandpass', 450, 0.9), g = k.gain(0.6);
      k.chain(k.noise('pink'), bp, g, out);
      k.lfo(0.06, 220, bp.frequency); k.lfo(0.17, 90, bp.frequency); k.lfo(0.045, 0.28, g.gain);
      const bp2 = k.filter('bandpass', 900, 12), whistle = k.gain(0.05);
      k.chain(k.noise('white'), bp2, whistle, out);
      k.lfo(0.09, 300, bp2.frequency);
      const set = v => {
        smooth(bp.frequency, 250 + 500 * v, k); smooth(g.gain, 0.4 + 0.5 * v, k);
        smooth(whistle.gain, 0.01 + 0.08 * v, k);
      };
      set(p); return { set };
    },
  },
  {
    id: 'fire', name: 'Fireplace', level: 1, vol: 55,
    param: { label: 'Crackle', def: 50 },
    create(k, out, p) {
      let P = p;
      k.chain(k.noise('brown'), k.filter('lowpass', 350), k.gain(0.7), out);
      k.chain(k.noise('pink'), k.filter('bandpass', 3000, 0.6), k.gain(0.035), out);
      k.every(t => {
        const n = Math.random() < 0.15 ? 2 + Math.floor(Math.random() * 4) : 1;
        for (let i = 0; i < n; i++) {
          k.shot(t + i * rand(0.01, 0.05), out, {
            ft: 'highpass', f: rand(1500, 4000), Q: 0.7, a: 0.0008, d: rand(0.003, 0.025),
            amp: Math.pow(Math.random(), 2) * 0.7 + 0.05, pan: rand(-0.5, 0.5),
          });
        }
        return t + (-Math.log(1 - Math.random())) * 0.25 / (0.2 + P * 1.6);
      });
      return { set: v => { P = v; } };
    },
  },
  {
    id: 'stream', name: 'Forest stream', level: 2, vol: 45,
    param: { label: 'Flow', def: 50 },
    create(k, out, p) {
      const base = k.gain(0.5);
      k.chain(k.noise('pink'), k.filter('bandpass', 800, 0.5), base, out);
      const babble = [];
      for (let i = 0; i < 3; i++) {
        const bp = k.filter('bandpass', rand(1500, 3500), 4), g = k.gain(0.12);
        k.chain(k.noise('white'), bp, g, out);
        k.lfo(rand(0.3, 1.2), 600, bp.frequency); k.lfo(rand(0.5, 2), 0.07, g.gain);
        babble.push(g);
      }
      const set = v => { smooth(base.gain, 0.3 + 0.4 * v, k); babble.forEach(g => smooth(g.gain, 0.06 + 0.12 * v, k)); };
      set(p); return { set };
    },
  },
  {
    id: 'crickets', name: 'Summer night', level: 2.5, vol: 35,
    param: { label: 'Crickets', def: 40 },
    create(k, out, p) {
      let P = p; const ctx = k.ctx;
      k.chain(k.noise('brown'), k.filter('lowpass', 200), k.gain(0.15), out);
      k.every(t => {
        const pulses = 3 + Math.floor(Math.random() * 3), amp = rand(0.015, 0.05);
        const o = ctx.createOscillator(); o.frequency.value = rand(4200, 4900);
        const g = k.gain(0), pn = k.pan(rand(-0.55, 0.55));
        k.chain(o, g, pn, out);
        for (let i = 0; i < pulses; i++) {
          const s = t + i * 0.045;
          g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(amp, s + 0.008); g.gain.linearRampToValueAtTime(0, s + 0.025);
        }
        o.start(t); o.stop(t + pulses * 0.045 + 0.05);
        o.onended = () => { o.disconnect(); g.disconnect(); pn.disconnect(); };
        return t + rand(0.15, 0.9) / (0.3 + P * 1.5);
      });
      return { set: v => { P = v; } };
    },
  },
  {
    id: 'fan', name: 'Fan', level: 1, vol: 50,
    param: { label: 'Speed', def: 40 },
    create(k, out, p) {
      const lp = k.filter('lowpass', 500, 0.6), am = k.gain(0.8);
      k.chain(k.noise('brown'), lp, am, out);
      const blade = k.lfo(9, 0.06, am.gain);
      const set = v => { smooth(lp.frequency, 250 + 900 * v, k); smooth(blade.frequency, 6 + 10 * v, k); };
      set(p); return { set };
    },
  },
  noiseLayer('brown', 'Brown noise', 'brown', 0.9, 50),
  noiseLayer('pink', 'Pink noise', 'pink', 0.8, 40),
  noiseLayer('white', 'White noise', 'white', 1, 30),
  {
    id: 'binaural', name: 'Binaural beats', level: 0.5, vol: 30,
    hint: 'Headphones',
    param: { label: 'Beat', def: 20, fmt: v => { const b = 0.5 + (v / 100) * 7.5; return `${b.toFixed(1)} Hz ${b < 4 ? 'δ' : 'θ'}`; } },
    create(k, out, p) {
      const m = k.ctx.createChannelMerger(2);
      const l = k.osc('sine', 180), r = k.osc('sine', 182);
      l.connect(m, 0, 0); r.connect(m, 0, 1); m.connect(out);
      const set = v => smooth(r.frequency, 180 + 0.5 + v * 7.5, k, 0.8);
      set(p); return { set };
    },
  },
  {
    id: 'custom', name: 'Your sound', level: 1, vol: 50, custom: true,
    param: { label: 'Tone', def: 100, fmt: v => (v > 95 ? 'Open' : v < 34 ? 'Dark' : 'Warm') },
    create(k, out, p) {
      const lp = k.filter('lowpass', 20000, 0.5); lp.connect(out);
      const buf = k.e.customBuffer;
      if (buf) {
        const s = k.track(k.ctx.createBufferSource());
        s.buffer = buf; s.loop = true; s.connect(lp); s.start();
      }
      const set = v => smooth(lp.frequency, 300 * Math.pow(66, v), k);
      set(p); return { set };
    },
  },
];

export class Engine {
  constructor() {
    this.ctx = null;
    this.layers = new Map();
    this.busVals = { master: 0.64, amb: 0.5, music: 0.5 };
    this.customBuffer = null;
  }
  get ready() { return !!this.ctx; }

  async init() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = (this.ctx = new AC({ latencyHint: 'playback' }));
      this.bus = { master: ctx.createGain(), amb: ctx.createGain(), music: ctx.createGain() };
      for (const [k, g] of Object.entries(this.bus)) g.gain.value = this.busVals[k];
      this.fade = ctx.createGain();
      this.makeup = ctx.createGain(); this.makeup.gain.value = 3.5;
      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -8; this.comp.knee.value = 8; this.comp.ratio.value = 4;
      this.comp.attack.value = 0.01; this.comp.release.value = 0.3;
      this.bus.amb.connect(this.makeup);
      this.makeup.connect(this.bus.master);
      this.bus.music.connect(this.bus.master);
      this.bus.master.connect(this.fade);
      this.fade.connect(this.comp);
      this.comp.connect(ctx.destination);
      this.noise = { white: makeNoiseBuffer(ctx, 'white'), pink: makeNoiseBuffer(ctx, 'pink'), brown: makeNoiseBuffer(ctx, 'brown') };
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  setBus(name, v) {
    this.busVals[name] = v;
    if (this.ctx) this.bus[name].gain.setTargetAtTime(v, this.ctx.currentTime, 0.08);
  }

  static level(def, vol) { return Math.pow(vol / 100, 2) * (def.level ?? 1); }

  startLayer(def, vol, param) {
    if (!this.ctx || this.layers.has(def.id)) return;
    const g = this.ctx.createGain(); g.gain.value = 0; g.connect(this.bus.amb);
    const k = kit(this);
    const inst = def.create(k, g, param / 100);
    g.gain.setTargetAtTime(Engine.level(def, vol), this.ctx.currentTime, 0.5);
    this.layers.set(def.id, { def, g, k, inst });
  }

  stopLayer(id) {
    const L = this.layers.get(id);
    if (!L) return;
    this.layers.delete(id);
    const t = this.ctx.currentTime;
    L.g.gain.cancelScheduledValues(t);
    L.g.gain.setTargetAtTime(0, t, 0.35);
    setTimeout(() => { L.k.stop(); L.inst.stop?.(); L.g.disconnect(); }, 2200);
  }

  stopAll() { [...this.layers.keys()].forEach(id => this.stopLayer(id)); }

  setLayerVol(id, vol) {
    const L = this.layers.get(id);
    if (L) L.g.gain.setTargetAtTime(Engine.level(L.def, vol), this.ctx.currentTime, 0.1);
  }
  setLayerParam(id, p) { this.layers.get(id)?.inst.set?.(p / 100); }

  async loadCustom(file) {
    await this.init();
    this.customBuffer = await this.ctx.decodeAudioData(await file.arrayBuffer());
  }

  // Sleep-timer fade on the audio thread: keeps working even if JS timers are throttled.
  scheduleFade(startIn, dur, from = 1) {
    if (!this.ctx) return;
    const p = this.fade.gain, t = this.ctx.currentTime;
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t); else p.cancelScheduledValues(t);
    const N = 128, curve = new Float32Array(N);
    if (startIn > 0.5) {
      p.setTargetAtTime(1, t, 1.5);
      for (let i = 0; i < N; i++) { const x = 1 - i / (N - 1); curve[i] = x * x; }
      p.setValueCurveAtTime(curve, t + startIn, Math.max(0.1, dur));
    } else {
      const x0 = Math.sqrt(Math.max(0, Math.min(1, from)));
      for (let i = 0; i < N; i++) { const x = x0 * (1 - i / (N - 1)); curve[i] = x * x; }
      p.setValueCurveAtTime(curve, t + 0.05, Math.max(0.1, dur));
    }
  }
  resetFade() {
    if (!this.ctx) return;
    const p = this.fade.gain, t = this.ctx.currentTime;
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t); else p.cancelScheduledValues(t);
    p.setTargetAtTime(1, t + 0.01, 0.3);
  }

  // Mobile: route output through an <audio> element so it keeps playing with the screen locked.
  setLockMode(on, el) {
    if (!this.ctx) return;
    try { this.comp.disconnect(); } catch {}
    if (on) {
      this.msd ||= this.ctx.createMediaStreamDestination();
      this.comp.connect(this.msd);
      el.srcObject = this.msd.stream;
      el.play().catch(() => {});
    } else {
      this.comp.connect(this.ctx.destination);
      el.pause(); el.srcObject = null;
    }
  }
}

// Processing chain for local audio files (speed is set on the element itself).
export function createMusicChain(engine, audio) {
  const ctx = engine.ctx;
  const src = ctx.createMediaElementSource(audio);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.5;
  const dry = ctx.createGain(), wet = ctx.createGain(), conv = ctx.createConvolver();
  conv.buffer = makeImpulse(ctx);
  src.connect(lp); lp.connect(dry); lp.connect(conv); conv.connect(wet);
  dry.connect(engine.bus.music); wet.connect(engine.bus.music);
  const t = () => ctx.currentTime;
  return {
    setMuffle(p) { lp.frequency.setTargetAtTime(20000 * Math.pow(250 / 20000, p), t(), 0.1); },
    setReverb(p) { wet.gain.setTargetAtTime(p * 0.9, t(), 0.1); dry.gain.setTargetAtTime(1 - p * 0.45, t(), 0.1); },
  };
}
