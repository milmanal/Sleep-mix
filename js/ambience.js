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


// ---------- Sound meditation (sound-bath instruments) ----------
// Everything is tuned to one root so bowls, gong, chimes and drone blend.
// Tuned to A (just intonation), matching the reference sound meditation: A1 = 55 Hz drone.
const ROOT = 110;
const SCALE = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3]; // A major pentatonic: A B C# E F#
const pick = a => a[Math.floor(Math.random() * a.length)];
const choirCenter = v => 130 * Math.pow(2, v * 2.2); // Pitch slider -> centre of the melody (Hz); 0.45 ~ B3/C4
const NOTE_NAMES = 'A A# B C C# D D# E F F# G G#'.split(' ');
const noteName = f => { const n = Math.round(12 * Math.log2(f / 55)); return NOTE_NAMES[((n % 12) + 12) % 12] + (1 + Math.floor((n + 9) / 12)); };
const note = (octave = 1) => ROOT * pick(SCALE) * octave;

// Struck bowl / bell: inharmonic partials, each a detuned pair so it "wah-wahs" as it rings.
function bell(k, out, t, f0, amp, dur, partials, pan = 0) {
  const ctx = k.ctx, bus = k.gain(1), pn = k.pan(pan);
  k.chain(bus, pn, out);
  const nodes = [bus, pn];
  for (const [ratio, w, beat] of partials) {
    const g = k.gain(0); g.connect(bus); nodes.push(g);
    const tau = dur / (4 * Math.sqrt(ratio));
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp * w, t + 0.012);
    g.gain.setTargetAtTime(0, t + 0.012, tau);
    for (const d of [0, beat]) {
      const o = ctx.createOscillator(); o.frequency.value = f0 * ratio + d;
      o.connect(g); o.start(t); o.stop(t + dur); nodes.push(o);
    }
  }
  setTimeout(() => nodes.forEach(n => { try { n.disconnect(); } catch {} }), (t - ctx.currentTime + dur + 1) * 1000);
}
const BOWL = [[1, 1, 1.2], [2.71, 0.45, 2.1], [5.15, 0.18, 3.3], [8.43, 0.07, 4.1]];
const CHIME = [[1, 1, 0.6], [2.76, 0.3, 1.1], [5.4, 0.1, 1.7]];

const MEDITATION = [
  {
    id: 'bowls', name: 'Singing bowls', level: 0.9, vol: 55, group: 'meditation', reverb: 0.7,
    param: { label: 'Strikes', def: 40, fmt: v => (v < 34 ? 'Sparse' : v < 67 ? 'Calm' : 'Frequent') },
    create(k, out, p) {
      let P = p;
      k.every(t => {
        const f = note(pick([1, 1, 2])), dur = rand(18, 34);
        bell(k, out, t, f, rand(0.12, 0.22), dur, BOWL, rand(-0.4, 0.4));
        k.shot(t, out, { noise: 'pink', ft: 'lowpass', f: 900, a: 0.002, d: 0.06, amp: 0.05 }); // soft mallet
        return t + rand(7, 16) * (1.8 - P * 1.3);
      }, 3);
      return { set: v => { P = v; } };
    },
  },
  {
    id: 'crystal', name: 'Crystal bowl drone', level: 0.8, vol: 45, group: 'meditation', reverb: 0.6,
    param: { label: 'Brightness', def: 35 },
    create(k, out, p) {
      const ctx = k.ctx, lp = k.filter('lowpass', 1200, 0.5); lp.connect(out);
      const set = v => smooth(lp.frequency, 300 + v * 3000, k);
      set(p);
      // Rubbed bowls: long overlapping tones that swell in and out, changing notes slowly.
      k.every(t => {
        const f = note(pick([1, 2])), life = rand(28, 45), atk = rand(6, 10), rel = rand(8, 12);
        const g = k.gain(0), pn = k.pan(rand(-0.5, 0.5)); k.chain(g, pn, lp);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.11, t + atk);
        g.gain.setValueAtTime(0.11, t + life - rel);
        g.gain.linearRampToValueAtTime(0, t + life);
        const oscs = [[f, 1], [f + rand(0.4, 1.2), 0.8], [f * 2.71, 0.08]].map(([fr, w]) => {
          const o = ctx.createOscillator(), og = k.gain(w); o.frequency.value = fr;
          k.chain(o, og, g); o.start(t); o.stop(t + life + 0.1); return [o, og];
        });
        const am = ctx.createOscillator(), amg = k.gain(0.025); am.frequency.value = rand(0.08, 0.2);
        k.chain(am, amg, g.gain); am.start(t); am.stop(t + life + 0.1);
        am.onended = () => { [g, pn, am, amg, ...oscs.flat()].forEach(n => { try { n.disconnect(); } catch {} }); };
        return t + rand(12, 20);
      }, 4);
      return { set };
    },
  },
  {
    id: 'gong', name: 'Gong', level: 0.75, vol: 40, group: 'meditation', reverb: 0.8,
    param: { label: 'Frequency', def: 35, fmt: v => (v < 34 ? 'Rare' : v < 67 ? 'Some' : 'Often') },
    create(k, out, p) {
      let P = p; const ctx = k.ctx;
      const strike = t => {
        const bus = k.gain(1), pn = k.pan(rand(-0.25, 0.25)); k.chain(bus, pn, out);
        const nodes = [bus, pn], dur = rand(22, 32), f0 = ROOT / 2 * rand(0.95, 1.05);
        // Low fundamental + a cloud of inharmonic partials that "bloom" after the hit.
        for (let i = 0; i < 22; i++) {
          const f = i === 0 ? f0 : f0 * Math.pow(rand(1.3, 22), 1.05);
          const w = i === 0 ? 0.5 : 0.22 / Math.pow(f / f0, 0.55);
          const bloom = i === 0 ? 0.02 : rand(0.4, 3) * Math.min(1, f / 800);
          const o = ctx.createOscillator(), g = k.gain(0);
          o.frequency.value = f; k.chain(o, g, bus);
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(w * 0.3, t + 0.02);
          g.gain.linearRampToValueAtTime(w, t + 0.02 + bloom);
          g.gain.setTargetAtTime(0, t + 0.02 + bloom, (dur / 4) / Math.pow(f / f0, 0.25));
          o.start(t); o.stop(t + dur); nodes.push(o, g);
        }
        // shimmering wash
        const s = ctx.createBufferSource(); s.buffer = k.e.noise.pink;
        const bp = k.filter('bandpass', rand(500, 900), 0.8), wg = k.gain(0);
        k.chain(s, bp, wg, bus);
        wg.gain.setValueAtTime(0, t); wg.gain.linearRampToValueAtTime(0.06, t + 2); wg.gain.setTargetAtTime(0, t + 2, 3);
        s.start(t, Math.random() * 5); s.stop(t + 16); nodes.push(s, bp, wg);
        setTimeout(() => nodes.forEach(n => { try { n.disconnect(); } catch {} }), (t - ctx.currentTime + dur + 1) * 1000);
      };
      let first = true;
      k.every(t => {
        if (first) { first = false; strike(t + 0.5); return t + rand(25, 40); }
        strike(t); return t + rand(30, 70) * (1.7 - P * 1.2);
      }, 3);
      return { set: v => { P = v; } };
    },
  },
  {
    id: 'chimes', name: 'Chimes', level: 0.8, vol: 35, group: 'meditation', reverb: 0.6,
    param: { label: 'Breeze', def: 35 },
    create(k, out, p) {
      let P = p;
      k.every(t => {
        const n = 1 + Math.floor(Math.random() * (2 + P * 5));
        let tt = t;
        for (let i = 0; i < n; i++) {
          bell(k, out, tt, note(pick([4, 8])), rand(0.06, 0.13), rand(3, 6), CHIME, rand(-0.6, 0.6));
          tt += rand(0.12, 0.6);
        }
        return tt + rand(4, 14) * (1.6 - P * 1.2);
      }, 3);
      return { set: v => { P = v; } };
    },
  },
  {
    // Modelled on a measured reference (min 28-30 of a sound-meditation episode): a mono 55 Hz sub with
    // ~75% of the energy, a static A-major pad (E2 A2 C#3 E3 A3 E4, just intonation), each note as 3
    // slightly detuned voices spread L/C/R, ~7 dB swells every 5-15 s, no binaural beat.
    // "Evolve" adds what the full 31-minute recording does: note balance and brightness drift over
    // minutes, and colour notes (F#3 G#3 B3 D4) rise and sink.
    id: 'drone', name: 'Deep drone', level: 0.6, vol: 60, group: 'meditation', reverb: 0.25,
    param: { label: 'Bass', def: 70, fmt: v => (v < 34 ? 'Light' : v < 67 ? 'Full' : 'Deep') },
    extra: [{ id: 'evolve', label: 'Evolve', def: 50, fmt: v => (v < 5 ? 'Static' : v < 40 ? 'Subtle' : v < 75 ? 'Drifting' : 'Wandering') }],
    create(k, out, p, x) {
      let E = x.evolve ?? 0.5;
      const sub = k.gain(0.4);
      k.chain(k.osc('sine', 55), sub, out);
      k.lfo(0.09, 0.05, sub.gain);
      const lp = k.filter('lowpass', 700, 0.5), pad = k.gain(0.8);
      k.chain(pad, lp, out);
      const voice = (f, g, spread, pans = [-0.75, 0, 0.75]) => [[-spread, pans[0], 0.5], [0, pans[1], 0.35], [spread * rand(0.4, 1), pans[2], 0.5]]
        .map(([d, pan, w], i) => {
          const o = k.osc(i === 1 ? 'triangle' : 'sine', f + d), og = k.gain(w), pn = k.pan(pan);
          k.chain(o, og, pn, g); return { o, f, d };
        });
      const NOTES = [[82.5, 0.3, true], [110, 0.36, true], [137.5, 0.22], [165, 0.22], [220, 0.25], [330, 0.12]];
      const notes = NOTES.map(([f, level, always]) => {
        const g = k.gain(always ? level : 0); g.connect(pad);
        return { g, level, always, bias: 1, voices: voice(f, g, rand(0.15, 0.9)) };
      });
      // colour notes, silent until Evolve brings one in
      const COLOURS = [183.33, 206.25, 247.5, 293.33].map(f => {
        const g = k.gain(0); g.connect(pad); voice(f, g, rand(0.2, 0.7), [-0.5, 0, 0.5]); return g;
      });
      // breathing (~7 dB) and notes fading in and out
      k.every(t => { pad.gain.setTargetAtTime(rand(0.4, 1), t, rand(2.5, 4)); return t + rand(6, 13); }, 4);
      k.every(t => {
        for (const n of notes) {
          const target = n.always ? n.level * rand(0.6, 1.15) : Math.random() < 0.7 ? n.level * rand(0.6, 1.2) : 0;
          n.g.gain.setTargetAtTime(target * n.bias, t, rand(2.5, 5));
        }
        return t + rand(7, 14);
      }, 4);
      // slow evolution over minutes
      let first = true;
      k.every(t => {
        if (first) { first = false; return t + rand(15, 30); }
        if (E > 0.02) {
          for (const n of notes) n.bias = Math.min(2, Math.max(0.3, n.bias * Math.pow(2, rand(-1, 1) * E * 1.1)));
          lp.frequency.setTargetAtTime(700 * Math.pow(2, rand(-1, 0.8) * E), t, 12);
          const sf = 1 + rand(-0.6, 0.8) * E;
          for (const n of notes) for (const v of n.voices) if (v.d) v.o.frequency.setTargetAtTime(v.f + v.d * sf, t, 10);
          if (Math.random() < E * 0.45) {
            const g = pick(COLOURS), hold = rand(25, 90);
            g.gain.setTargetAtTime(rand(0.05, 0.12) * (0.5 + E), t, 8);
            g.gain.setTargetAtTime(0, t + hold, 10);
          }
        } else {
          for (const n of notes) n.bias = 1;
          lp.frequency.setTargetAtTime(700, t, 8);
        }
        return t + rand(20, 60);
      }, 5);
      const set = v => smooth(sub.gain, 0.1 + 0.4 * v, k);
      set(p);
      return { set, extra: (key, v) => { if (key === 'evolve') E = v; } };
    },
  },
  {
    // Distant "aah" choir. Measured in the reference: sung notes B3, C#4, D4 (~250-290 Hz) in the
    // drone's key; a dark vowel (fundamental strongest, h2-h3 5-13 dB down, h4-h6 ~20 dB down, almost
    // nothing above ~1.8 kHz); phrases of 2-7 s, often 2-3 notes together; ~27 dB below the drone.
    // Each note is an ensemble of 4 slightly detuned voices with their own vibrato, which is what
    // makes it read as a choir rather than a single tone.
    id: 'choir', name: 'Distant choir', level: 4.2, vol: 45, group: 'meditation', reverb: 1,
    param: { label: 'Movement', def: 40, fmt: v => (v < 25 ? 'Still' : v < 55 ? 'Gentle' : v < 80 ? 'Flowing' : 'Wide') },
    extra: [
      { id: 'pitch', label: 'Pitch', def: 45, fmt: v => noteName(choirCenter(v / 100)) },
      { id: 'voices', label: 'Voices', def: 50, fmt: v => (v < 25 ? 'Solo' : v < 70 ? '1–2' : '2–3') },
    ],
    create(k, out, p, x) {
      let M = p, PITCH = x.pitch ?? 0.45, VOICES = x.voices ?? 0.5;
      const ctx = k.ctx;
      // shared vowel filter: "aah" resonances, then a steep roll-off above ~1.8 kHz (distance)
      const bus = k.gain(1), hp = k.filter('highpass', 120, 0.5);
      // fitted to the reference voice's overtone levels (B3 and C#4 notes), ~4 dB average error
      const f1 = k.filter('peaking', 620, 0.8); f1.gain.value = 4;
      const f2 = k.filter('peaking', 1350, 2.5); f2.gain.value = 5;
      const dip = k.filter('peaking', 1050, 1); dip.gain.value = -8;
      const lp1 = k.filter('lowpass', 1000, 0.7), lp2 = k.filter('lowpass', 1300, 0.7);
      k.chain(bus, hp, f1, dip, f2, lp1, lp2, out);
      const SC = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3];   // A B C# D E F#
      const W = [2, 3.5, 4, 2.5, 2, 1.5];                 // C#, B, D most common, as measured
      const scale = [];
      for (const base of [110, 220, 440]) SC.forEach((r, i) => { if (base * r > 180 && base * r < 600) scale.push({ f: base * r, w: W[i] }); });
      const nearest = f => scale.reduce((bi, n, i) => (Math.abs(Math.log(n.f / f)) < Math.abs(Math.log(scale[bi].f / f)) ? i : bi), 0);
      let cur = nearest(choirCenter(PITCH));

      const sing = (t, f, len, pan, amp) => {
        const atk = rand(1.2, 2.4), rel = rand(2, 3.2), end = t + len + 0.1;
        const g = k.gain(0), pn = k.pan(pan), nodes = [g, pn];
        k.chain(g, pn, bus);
        for (let v = 0; v < 4; v++) {
          const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
          o.detune.value = rand(-14, 14);
          const og = k.gain(0.25), vp = k.pan(rand(-0.35, 0.35));
          k.chain(o, og, vp, g);
          // each singer: own vibrato (sets in after the attack) and slow drift
          const vib = ctx.createOscillator(); vib.frequency.value = rand(4.6, 5.8);
          const vg = k.gain(0); vib.connect(vg); vg.connect(o.detune);
          vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(rand(8, 16), t + atk + rand(0.3, 1));
          const dr = ctx.createOscillator(); dr.frequency.value = rand(0.2, 0.5);
          const dg = k.gain(rand(6, 12)); dr.connect(dg); dg.connect(o.detune);
          [o, vib, dr].forEach(n => { n.start(t); n.stop(end); });
          nodes.push(o, og, vp, vib, vg, dr, dg);
          if (v === 3) o.onended = () => nodes.forEach(n => { try { n.disconnect(); } catch {} });
        }
        // breath: a little noise through the same vowel
        const br = ctx.createBufferSource(); br.buffer = k.e.noise.pink;
        const bf = k.filter('bandpass', 900, 0.8), bg = k.gain(0.06);
        k.chain(br, bf, bg, g); br.start(t, Math.random() * 5); br.stop(end); nodes.push(br, bf, bg);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(amp, t + atk);
        g.gain.setValueAtTime(amp, t + Math.max(atk, len - rel));
        g.gain.linearRampToValueAtTime(0, t + len);
      };

      k.every(t => {
        // melodic step: Movement sets how far the line wanders; it is pulled back toward Pitch
        const maxStep = 1 + Math.round(M * 3);
        let step = Math.round(rand(-maxStep, maxStep));
        if (step === 0 && Math.random() < 0.3 + M * 0.6) step = Math.random() < 0.5 ? -1 : 1;
        const centre = nearest(choirCenter(PITCH));
        if (Math.abs(cur + step - centre) > 2 + M * 3) step = -Math.sign(cur - centre) * Math.max(1, Math.abs(step));
        cur = Math.max(0, Math.min(scale.length - 1, cur + step));
        if (Math.random() < 0.35) { // lean toward the notes the reference uses most
          const nb = [cur - 1, cur + 1].filter(i => i >= 0 && i < scale.length);
          const best = nb.reduce((a, b) => (scale[b].w > scale[a].w ? b : a), cur);
          if (scale[best].w > scale[cur].w) cur = best;
        }
        const len = rand(2.5, 7), amp = rand(0.07, 0.1);
        sing(t, scale[cur].f, len, rand(-0.15, 0.15), amp);
        const extra = (Math.random() < VOICES ? 1 : 0) + (Math.random() < VOICES * VOICES ? 1 : 0);
        for (let i = 0; i < extra; i++) {
          const h = Math.max(0, Math.min(scale.length - 1, cur + (Math.random() < 0.5 ? -1 : 1) * pick([2, 3])));
          sing(t + rand(0.2, 1.8), scale[h].f, len * rand(0.7, 1.05), rand(-0.3, 0.3), amp * rand(0.5, 0.8));
        }
        return t + len * rand(0.55, 1.05) + rand(0.2, 4.5) * (1.2 - M * 0.5);
      }, 4);
      return {
        set: v => { M = v; },
        extra: (key, v) => { if (key === 'pitch') PITCH = v; if (key === 'voices') VOICES = v; },
      };
    },
  },
];

export const LAYERS = [
  ...MEDITATION,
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
    id: 'custom', name: 'Your sound', group: 'noise', level: 1, vol: 50, custom: true,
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
      this.verbIn = ctx.createGain();
      const verb = ctx.createConvolver(); verb.buffer = makeImpulse(ctx, 6, 3);
      this.verbIn.connect(verb); verb.connect(this.bus.amb);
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

  startLayer(def, vol, param, extra = {}) {
    if (!this.ctx || this.layers.has(def.id)) return;
    const g = this.ctx.createGain(); g.gain.value = 0; g.connect(this.bus.amb);
    if (def.reverb) { const send = this.ctx.createGain(); send.gain.value = def.reverb; g.connect(send); send.connect(this.verbIn); }
    const k = kit(this);
    const x = Object.fromEntries((def.extra || []).map(e => [e.id, (extra?.[e.id] ?? e.def) / 100]));
    const inst = def.create(k, g, param / 100, x);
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
  setLayerExtra(id, key, v) { this.layers.get(id)?.inst.extra?.(key, v / 100); }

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
