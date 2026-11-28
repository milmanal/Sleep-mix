// Sleep Mix — Distant choir: sample-based "aah" voices singing a slow melody, with a full config.
//
// Defaults reproduce the measured reference (a sound-meditation episode, min 28-30): sung notes around
// B3/C#4/D4 in A (just intonation), phrases of 2-7 s with 0.2-6 s gaps, often 2-3 notes together,
// dark and distant (~27 dB under the drone).

const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------- Voices ----------
const SF = 'https://gleitz.github.io/midi-js-soundfonts';
export const CHOIR_SOURCES = {
  // Long soft "aah" notes (6-20 s, two of them seamless loops), generated with ElevenLabs for this app.
  // Notes sit where the reference voice sings (A#3-D#4); tone within 7-11 dB of it.
  'eleven-long': {
    label: 'Soft voice, long notes (ElevenLabs)', hint: 'Natural long held notes', credit: 'Generated with ElevenLabs', gain: 0.17,
    clips: [
      { file: 'samples/voice2/aah-As3.mp3', hz: 228.8, loop: true },
      { file: 'samples/voice2/aah-B3.mp3', hz: 244.4 },
      { file: 'samples/voice2/aah-Cs4.mp3', hz: 270.0, loop: true },
      { file: 'samples/voice2/aah-D4.mp3', hz: 288.1 },
      { file: 'samples/voice2/aah-Ds4.mp3', hz: 305.0 },
    ],
  },
  // Soft single-voice "aah", generated with ElevenLabs sound effects for this app; the steadiest part of
  // each clip, pitch-measured. Closest of everything tried to the reference voice (6-11 dB tone difference).
  'eleven-voice': {
    label: 'Soft voice, short notes (ElevenLabs)', hint: 'Gentle, breathy', credit: 'Generated with ElevenLabs', gain: 0.25,
    clips: [
      { file: 'samples/voice/aah-G3.mp3', hz: 190.6 },
      { file: 'samples/voice/aah-C4.mp3', hz: 261.9 },
      { file: 'samples/voice/aah-D4.mp3', hz: 291.2 },
      { file: 'samples/voice/aah-Ds4.mp3', hz: 307.5 },
    ],
  },
  // Generated with ElevenLabs sound effects for this app, then cut to their steadiest part and measured.
  'eleven': {
    label: 'Generated choir (ElevenLabs)', hint: 'Fuller, choir-like', credit: 'Generated with ElevenLabs', gain: 0.25,
    clips: [
      { file: 'samples/choir/el-Ds3.mp3', hz: 155.5 },
      { file: 'samples/choir/el-G3.mp3', hz: 194.5 },
      { file: 'samples/choir/el-As3.mp3', hz: 234.5 },
      { file: 'samples/choir/el-Cs4.mp3', hz: 274.5 },
    ],
  },
  'musyng-aahs': { label: 'Choir “aah” (Musyng Kite)', set: 'MusyngKite', inst: 'choir_aahs', credit: 'Musyng Kite soundfont, CC BY-SA 3.0', hint: 'Recorded choir, warm' },
  'fatboy-oohs': { label: 'Voices “ooh” (FatBoy)', set: 'FatBoy', inst: 'voice_oohs', credit: 'FatBoy soundfont, CC BY-SA 3.0', hint: 'Soft, rounder' },
  'fluid-oohs': { label: 'Voices “ooh” (FluidR3)', set: 'FluidR3_GM', inst: 'voice_oohs', credit: 'FluidR3 soundfont, CC BY 3.0', hint: 'Pure, airy' },
  'fluid-aahs': { label: 'Choir “aah” (FluidR3)', set: 'FluidR3_GM', inst: 'choir_aahs', credit: 'FluidR3 soundfont, CC BY 3.0', hint: 'Bright' },
  'fatboy-aahs': { label: 'Choir “aah” (FatBoy)', set: 'FatBoy', inst: 'choir_aahs', credit: 'FatBoy soundfont, CC BY-SA 3.0', hint: 'Full, brighter' },
  'synth': { label: 'Synthesized (no download)', hint: 'Works offline; sounds synthetic' },
  'custom': { label: 'Your recording / link', hint: 'Upload a clip of a soft sung “aah” or paste a link' },
};
// steady part of each 3.16 s soundfont note (seconds, at original pitch)
const SF_STEADY = [0.35, 2.6];

const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const midiName = m => SHARP[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
const midiFile = m => FLAT[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
export const midiHz = m => 440 * Math.pow(2, (m - 69) / 12);
export const hzMidi = f => 69 + 12 * Math.log2(f / 440);

const cache = new Map(); // `${source}:${midi}` -> Promise<AudioBuffer>
export function loadNote(ctx, source, midi) {
  const s = CHOIR_SOURCES[source];
  if (!s?.set) return Promise.reject(new Error('not a sample source'));
  const key = `${source}:${midi}`;
  if (!cache.has(key)) {
    const p = fetch(`${SF}/${s.set}/${s.inst}-mp3/${midiFile(midi)}.mp3`)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .then(b => ctx.decodeAudioData(b));
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return cache.get(key);
}
const ready = new Map(); // resolved buffers, for synchronous use while scheduling
const clipCache = new Map();
function loadClip(ctx, file) {
  if (!clipCache.has(file)) {
    const p = fetch(file).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }).then(b => ctx.decodeAudioData(b));
    p.catch(() => clipCache.delete(file));
    clipCache.set(file, p);
  }
  return clipCache.get(file);
}
export const isSampled = source => !!(CHOIR_SOURCES[source]?.set || CHOIR_SOURCES[source]?.clips);
export async function preloadChoir(ctx, cfg, onProgress) {
  const src = CHOIR_SOURCES[cfg.source];
  if (src?.clips) {
    let done = 0; onProgress?.(0, src.clips.length);
    await Promise.all(src.clips.map(c => loadClip(ctx, c.file)
      .then(b => { ready.set(c.file, b); }).catch(() => {})
      .finally(() => onProgress?.(++done, src.clips.length))));
    return;
  }
  if (!src?.set) return;
  const notes = [...new Set(choirNotes(cfg).map(n => Math.round(hzMidi(n.f))))];
  let done = 0;
  onProgress?.(0, notes.length);
  await Promise.all(notes.map(m => loadNote(ctx, cfg.source, m)
    .then(b => { ready.set(`${cfg.source}:${m}`, b); })
    .catch(() => {})
    .finally(() => onProgress?.(++done, notes.length))));
}

// Autocorrelation pitch estimate of the steadiest second of a clip (for imported voices).
export function detectPitch(buf) {
  const sr = buf.sampleRate, d = buf.getChannelData(0);
  const N = Math.min(d.length, Math.floor(sr * 1));
  const start = Math.max(0, Math.floor(d.length / 2 - N / 2));
  const x = d.subarray(start, start + N);
  const lo = Math.floor(sr / 1000), hi = Math.floor(sr / 70);
  let best = 0, bestLag = 0;
  let e0 = 0; for (let i = 0; i < N; i++) e0 += x[i] * x[i];
  for (let lag = lo; lag < hi; lag++) {
    let s = 0;
    for (let i = 0; i + lag < N; i += 2) s += x[i] * x[i + lag];
    if (s > best) { best = s; bestLag = lag; }
  }
  if (!bestLag || best / (e0 / 2) < 0.2) return null;
  return sr / bestLag;
}

// ---------- Notes ----------
export const SCALES = {
  measured: { label: 'As in the reference (A B C# D E F#)', steps: [0, 2, 4, 5, 7, 9], favor: { 2: 3.5, 4: 4, 5: 2.5 } },
  'major-pent': { label: 'Major pentatonic', steps: [0, 2, 4, 7, 9] },
  major: { label: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  'minor-pent': { label: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
  minor: { label: 'Natural minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  dorian: { label: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
};
const JUST = { 0: 1, 1: 16 / 15, 2: 9 / 8, 3: 6 / 5, 4: 5 / 4, 5: 4 / 3, 6: 45 / 32, 7: 3 / 2, 8: 8 / 5, 9: 5 / 3, 10: 9 / 5, 11: 15 / 8 };
export const KEYS = SHARP;

// All singable notes for a config: [{ f, w, step }]
export function choirNotes(cfg) {
  const sc = SCALES[cfg.scale] || SCALES.measured;
  const off = new Set(cfg.off || []);
  const rootMidi = 12 + cfg.key; // C0 + key
  const out = [];
  for (let oct = 0; oct < 9; oct++) {
    const base = midiHz(rootMidi + 12 * oct);
    for (const st of sc.steps) {
      if (off.has(st)) continue;
      const f = cfg.tuning === 'equal' ? base * Math.pow(2, st / 12) : base * JUST[st];
      const m = hzMidi(f);
      if (m >= cfg.low - 0.3 && m <= cfg.high + 0.3) out.push({ f, step: st, w: sc.favor?.[st] ?? 2 });
    }
  }
  return out.sort((a, b) => a.f - b.f);
}

export const DEFAULT_CHOIR = {
  source: 'eleven-long', url: '', customName: '',
  key: 9, scale: 'measured', tuning: 'just', off: [], low: 57, high: 66,
  phraseMin: 3, phraseMax: 10, gapMin: 0.2, gapMax: 4.5, harmony: 0.5, harmonyMax: 2,
  ensemble: 1, detune: 10, vibDepth: 8, vibRate: 5, attack: 1.6, release: 2.6,
  bright: 1800, breath: 0.05, reverb: 1, width: 0.35,
};

// ---------- Layer ----------
export const CHOIR_LAYER = {
  id: 'choir', name: 'Soft voice (aah)', level: 17, vol: 45, group: 'meditation', reverb: 1, editor: true,
  param: { label: 'Movement', def: 40, fmt: v => (v < 25 ? 'Still' : v < 55 ? 'Gentle' : v < 80 ? 'Flowing' : 'Wide') },
  create(k, out, p, x, cfgIn = {}, ctl = {}) {
    const ctx = k.ctx;
    let M = p, cfg = { ...DEFAULT_CHOIR, ...cfgIn };
    let notes = choirNotes(cfg), cur = Math.floor(notes.length / 2);

    // routing: synth voices get a vowel filter; samples are already voices
    const bright = k.filter('lowpass', cfg.bright, 0.6), hp = k.filter('highpass', 120, 0.5);
    k.chain(hp, bright, out);
    const sampleBus = k.gain(1); sampleBus.connect(hp);
    const synthBus = k.gain(1);
    const f1 = k.filter('peaking', 620, 0.8); f1.gain.value = 4;
    const dip = k.filter('peaking', 1050, 1); dip.gain.value = -8;
    const f2 = k.filter('peaking', 1350, 2.5); f2.gain.value = 5;
    const lp1 = k.filter('lowpass', 1000, 0.7), lp2 = k.filter('lowpass', 1300, 0.7);
    k.chain(synthBus, f1, dip, f2, lp1, lp2, hp);
    synthBus.gain.value = 1.8; // the vowel filter removes a lot of energy

    const custom = () => k.e.choirVoice; // { buffer, root }
    const applyCfg = () => {
      notes = choirNotes(cfg); cur = clamp(cur, 0, Math.max(0, notes.length - 1));
      bright.frequency.setTargetAtTime(cfg.bright, ctx.currentTime, 0.2);
      if (ctl.send) ctl.send.gain.setTargetAtTime(cfg.reverb, ctx.currentTime, 0.3);
      preloadChoir(ctx, cfg);
    };
    applyCfg();

    // One sung note: an envelope around 1-4 "singers", each made of overlapping copies of a sample.
    const singSample = (t, f, len, pan, amp) => {
      let buf, rate, steady, loopClip = false;
      const clips = CHOIR_SOURCES[cfg.source]?.clips;
      if (cfg.source === 'custom') {
        const v = custom(); if (!v) return false;
        buf = v.buffer; rate = f / v.root; steady = [buf.duration * 0.12, buf.duration * 0.88];
      } else if (clips) {
        // the recorded clip nearest in pitch, so the shift (and its "chipmunk" colour) stays small
        const c = clips.reduce((a, b) => (Math.abs(Math.log(f / b.hz)) < Math.abs(Math.log(f / a.hz)) ? b : a));
        buf = ready.get(c.file); if (!buf) return false;
        rate = f / c.hz; steady = [0.08, buf.duration - 0.08];
        if (c.loop) loopClip = true;
      } else {
        const m = Math.round(hzMidi(f));
        buf = ready.get(`${cfg.source}:${m}`); if (!buf) return false;
        rate = f / midiHz(m); steady = SF_STEADY;
      }
      const g = k.gain(0), pn = k.pan(pan), nodes = [g, pn];
      k.chain(g, pn, sampleBus);
      const end = t + len + 0.2;
      const segLen = (steady[1] - steady[0]) / rate;      // seconds of steady sound per copy
      const xf = Math.min(0.7, segLen / 3);
      const singers = clamp(Math.round(cfg.ensemble), 1, 4);
      for (let s = 0; s < singers; s++) {
        const sg = k.gain(1 / Math.sqrt(singers)), sp = k.pan(clamp(rand(-cfg.width, cfg.width), -1, 1));
        k.chain(sg, sp, g); nodes.push(sg, sp);
        const det = singers > 1 ? rand(-cfg.detune, cfg.detune) : 0;
        const vib = ctx.createOscillator(); vib.frequency.value = cfg.vibRate * rand(0.9, 1.1);
        const vg = k.gain(0); vib.connect(vg);
        vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(cfg.vibDepth, t + cfg.attack + 0.6);
        vib.start(t); vib.stop(end); nodes.push(vib, vg);
        if (loopClip) { // seamless loop: one continuous source, started at a random point
          const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate; src.loop = true;
          if (src.detune) { src.detune.value = det; vg.connect(src.detune); }
          src.connect(sg); src.start(t, rand(0, buf.duration)); src.stop(end); nodes.push(src);
          continue;
        }
        // overlapping copies of the steady part, cross-faded
        let ct = t + rand(0, 0.08) * (s > 0 ? 1 : 0);
        while (ct < end) {
          const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
          if (src.detune) { src.detune.value = det; vg.connect(src.detune); }
          const cg = k.gain(0); k.chain(src, cg, sg);
          const dur = Math.min(segLen, end - ct + xf);
          cg.gain.setValueAtTime(0, ct); cg.gain.linearRampToValueAtTime(1, ct + xf);
          cg.gain.setValueAtTime(1, ct + Math.max(xf, dur - xf)); cg.gain.linearRampToValueAtTime(0, ct + dur);
          src.start(ct, steady[0] + rand(0, 0.15)); src.stop(ct + dur + 0.05);
          nodes.push(src, cg);
          ct += segLen - xf;
        }
      }
      envelope(g, t, len, amp * (CHOIR_SOURCES[cfg.source]?.gain ?? 1));
      setTimeout(() => nodes.forEach(n => { try { n.disconnect(); } catch {} }), (end - ctx.currentTime + 1) * 1000);
      return true;
    };

    // Fallback / "synth" source: detuned sawtooth singers through the vowel filter.
    const singSynth = (t, f, len, pan, amp) => {
      const end = t + len + 0.1, g = k.gain(0), pn = k.pan(pan), nodes = [g, pn];
      k.chain(g, pn, synthBus);
      const singers = clamp(Math.round(cfg.ensemble) * 2, 2, 8);
      for (let v = 0; v < singers; v++) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
        o.detune.value = rand(-cfg.detune - 4, cfg.detune + 4);
        const og = k.gain(1 / singers), vp = k.pan(clamp(rand(-cfg.width, cfg.width), -1, 1));
        k.chain(o, og, vp, g);
        const vib = ctx.createOscillator(); vib.frequency.value = cfg.vibRate * rand(0.9, 1.12);
        const vg = k.gain(0); vib.connect(vg); vg.connect(o.detune);
        vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(cfg.vibDepth + 4, t + cfg.attack + rand(0.3, 1));
        [o, vib].forEach(n => { n.start(t); n.stop(end); });
        nodes.push(o, og, vp, vib, vg);
      }
      if (cfg.breath > 0) {
        const br = ctx.createBufferSource(); br.buffer = k.e.noise.pink;
        const bf = k.filter('bandpass', 900, 0.8), bg = k.gain(cfg.breath);
        k.chain(br, bf, bg, g); br.start(t, Math.random() * 5); br.stop(end); nodes.push(br, bf, bg);
      }
      envelope(g, t, len, amp * 0.6);
      setTimeout(() => nodes.forEach(n => { try { n.disconnect(); } catch {} }), (end - ctx.currentTime + 1) * 1000);
    };

    const envelope = (g, t, len, amp) => {
      const atk = Math.min(cfg.attack * rand(0.8, 1.2), len * 0.6), rel = Math.min(cfg.release * rand(0.8, 1.2), len * 0.6);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(amp, t + atk);
      g.gain.setValueAtTime(amp, t + Math.max(atk, len - rel));
      g.gain.linearRampToValueAtTime(0, t + len);
    };
    const sing = (t, f, len, pan, amp) => {
      if (cfg.source !== 'synth' && singSample(t, f, len, pan, amp)) return;
      singSynth(t, f, len, pan, amp); // samples still loading, failed, or synth chosen
    };

    const phrase = t => {
      if (!notes.length) return t + 2;
      const centre = Math.floor(notes.length / 2);
      const maxStep = 1 + Math.round(M * 3);
      let step = Math.round(rand(-maxStep, maxStep));
      if (step === 0 && Math.random() < 0.3 + M * 0.6) step = Math.random() < 0.5 ? -1 : 1;
      if (Math.abs(cur + step - centre) > 2 + M * 3) step = -Math.sign(cur - centre || 1) * Math.max(1, Math.abs(step));
      cur = clamp(cur + step, 0, notes.length - 1);
      if (Math.random() < 0.35) { // lean toward favoured notes
        const nb = [cur - 1, cur + 1].filter(i => i >= 0 && i < notes.length);
        const best = nb.reduce((a, b) => (notes[b].w > notes[a].w ? b : a), cur);
        if (notes[best].w > notes[cur].w) cur = best;
      }
      const len = rand(cfg.phraseMin, Math.max(cfg.phraseMin, cfg.phraseMax)), amp = rand(0.08, 0.11);
      sing(t, notes[cur].f, len, rand(-cfg.width / 2, cfg.width / 2), amp);
      let extra = 0;
      for (let i = 0; i < cfg.harmonyMax; i++) if (Math.random() < cfg.harmony * (i ? cfg.harmony : 1)) extra++;
      for (let i = 0; i < extra; i++) {
        const h = clamp(cur + (Math.random() < 0.5 ? -1 : 1) * pick([2, 3]), 0, notes.length - 1);
        sing(t + rand(0.2, 1.8), notes[h].f, len * rand(0.7, 1.05), rand(-cfg.width, cfg.width), amp * rand(0.5, 0.8));
      }
      return t + len * rand(0.55, 1.05) + rand(cfg.gapMin, Math.max(cfg.gapMin, cfg.gapMax)) * (1.2 - M * 0.5);
    };
    k.every(phrase, 4);

    return {
      set: v => { M = v; },
      config: c => { cfg = { ...DEFAULT_CHOIR, ...c }; applyCfg(); },
      preview: () => { phrase(ctx.currentTime + 0.05); },
    };
  },
};
