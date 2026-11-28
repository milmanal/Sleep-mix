import { Engine, LAYERS, createMusicChain } from './ambience.js';
import { CHOIR_SOURCES, DEFAULT_CHOIR, SCALES, KEYS, midiName, midiHz, choirNotes, preloadChoir, detectPitch, isSampled } from './choir.js';
import { SpotifyClient } from './spotify.js';
import { searchPodcasts, episodesFor, resolveUrl } from './podcasts.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const sq = x => x * x;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const fmtTime = sec => {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const engine = new Engine();
const sp = new SpotifyClient();

// ---------------- State ----------------
const KEY = 'sleepmix.state.v1';
const DEF = {
  master: 80, balance: 50, ambVol: 70, spVol: 60, localVol: 75,
  timerMin: 45, fadeMin: 15, rate: 100, pitch: true, muffle: 0, reverb: 10, loop: false, lockMode: false,
  layers: {}, userPresets: [], queue: [], shows: [], favItems: [], favLayers: [], bundles: [],
};
let S;
try { S = { ...DEF, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { S = { ...DEF }; }
const xDefaults = l => Object.fromEntries((l.extra || []).map(e => [e.id, e.def]));
for (const l of LAYERS) {
  S.layers[l.id] = { on: false, vol: l.vol ?? 50, param: l.param?.def ?? 50, ...(S.layers[l.id] || {}) };
  S.layers[l.id].x = { ...xDefaults(l), ...(S.layers[l.id].x || {}) };
}
S.layers.choir.cfg = { ...DEFAULT_CHOIR, ...(S.layers.choir.cfg || {}) };
if (S.layers.custom) S.layers.custom.on = false; // custom file isn't persisted
if (S.userPresets?.length) { // older "saved mixes" become bundles
  S.bundles.push(...S.userPresets.map(p => ({ name: p.name, layers: p.layers, mix: { balance: p.balance, ambVol: p.ambVol } })));
  S.userPresets = [];
}
if ([3, 4, 5].includes(S.choirV) && ['musyng-aahs', 'eleven', 'eleven-voice'].includes(S.layers.choir.cfg.source)) S.layers.choir.cfg.source = 'eleven-long'; // new default voice
if ([3, 4, 5].includes(S.choirV)) S.choirV = 6;
if (S.choirV !== 6) { S.layers.choir.x = {}; S.layers.choir.cfg = { ...DEFAULT_CHOIR }; S.choirV = 6; } // choir rebuilt (samples + editor)
const save = debounce(() => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {} }, 300);

const POS_KEY = 'sleepmix.positions';
let positions = {};
try { positions = JSON.parse(localStorage.getItem(POS_KEY) || '{}'); } catch {}
const savePositions = debounce(() => {
  const entries = Object.entries(positions).sort((a, b) => b[1].t - a[1].t).slice(0, 300);
  positions = Object.fromEntries(entries);
  try { localStorage.setItem(POS_KEY, JSON.stringify(positions)); } catch {}
}, 1000);

let ambPlaying = false;
let timer = null;      // { end, fadeMs }
let timerFade = 1;     // 0..1, applied to Spotify + direct audio from JS
let spState = null;

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`; el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.classList.add('out'), 5000);
  setTimeout(() => el.remove(), 5600);
}

// ---------------- Mix ----------------
const factors = () => { const b = S.balance / 100; return { music: Math.min(1, 2 * (1 - b)), amb: Math.min(1, 2 * b) }; };

function applyMix() {
  const f = factors();
  engine.setBus('master', sq(S.master / 100));
  engine.setBus('amb', sq(S.ambVol / 100) * f.amb);
  engine.setBus('music', sq(S.localVol / 100) * f.music);
  applyDirectVol();
  applySpotifyVol();
}
function applySpotifyVol() {
  if (!sp.loggedIn) return;
  sp.setVolume(S.spVol * factors().music * (S.master / 100) * timerFade);
}
function applyDirectVol() {
  // The "direct" element bypasses Web Audio, so it needs master/balance/fade applied by hand.
  directEl.volume = clamp(sq(S.localVol / 100) * factors().music * sq(S.master / 100) * sq(timerFade));
}

function bindRange(id, key, onChange, fmt = v => v) {
  const el = $('#' + id), out = el.parentElement.querySelector('output');
  el.value = S[key];
  const show = () => { if (out) out.textContent = fmt(S[key]); };
  show();
  el.addEventListener('input', () => { S[key] = +el.value; show(); onChange?.(S[key]); save(); });
}

async function ensureAudio() {
  const first = !engine.ready;
  await engine.init();
  if (first) { applyMix(); if (S.lockMode) engine.setLockMode(true, $('#lockAudio')); if (timer) scheduleEngineFade(); }
}

// ---------------- Ambience ----------------
const ICONS = {
  bowls: '<path d="M3 11h18a9 9 0 0 1-18 0z"/><path d="M8 20h8"/><path d="M17 4l-3 5"/>',
  crystal: '<path d="M4 10h16l-1.5 8a2 2 0 0 1-2 1.7h-9a2 2 0 0 1-2-1.7z"/><path d="M7 6c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0"/>',
  gong: '<circle cx="12" cy="13" r="7"/><circle cx="12" cy="13" r="2.5"/><path d="M5 3h14M8 3v3M16 3v3"/>',
  chimes: '<path d="M4 3h16"/><path d="M7 3v9M11 3v13M15 3v7M19 3v11"/><circle cx="7" cy="13.5" r="1"/><circle cx="11" cy="17.5" r="1"/><circle cx="15" cy="11.5" r="1"/><circle cx="19" cy="15.5" r="1"/>',
  choir: '<path d="M12 3c-3 0-5 2.5-5 6 0 2.6 1.4 4.8 3 5.6V17h4v-2.4c1.6-.8 3-3 3-5.6 0-3.5-2-6-5-6z"/><path d="M10 20h4"/><path d="M19 8c1 .8 1.5 2 1.5 3.3M5 8c-1 .8-1.5 2-1.5 3.3"/>',
  drone: '<path d="M2 12c1.5-4 3-4 4.5 0s3 4 4.5 0 3-4 4.5 0 3 4 4.5 0"/><path d="M2 12h20" opacity=".35"/>',
  rain: '<path d="M7 15a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 8a3.5 3.5 0 0 1 .5 7H7z"/><path d="M8 18l-1 2.5M12 18l-1 2.5M16 18l-1 2.5"/>',
  thunder: '<path d="M7 14a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 7a3.5 3.5 0 0 1 .5 7"/><path d="M12.5 11l-2.5 4.5h4L11.5 20"/>',
  ocean: '<path d="M2 10c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2"/><path d="M2 15c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2"/><path d="M2 20c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2"/>',
  wind: '<path d="M3 8h10a3 3 0 1 0-3-3"/><path d="M3 12h15a3 3 0 1 1-3 3"/><path d="M3 16h7"/>',
  fire: '<path d="M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-5 1-8.5z"/>',
  stream: '<path d="M12 3s-5 6-5 10a5 5 0 0 0 10 0c0-4-5-10-5-10z"/><path d="M10 14a2 2 0 0 0 2 2"/>',
  crickets: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/><path d="M17 3v3M15.5 4.5h3"/>',
  fan: '<circle cx="12" cy="12" r="1.6"/><path d="M12 10.4c0-4 1-7 4-7 2 0 2 3 0 5zM13.6 12c4 0 7 1 7 4 0 2-3 2-5 0zM12 13.6c0 4-1 7-4 7-2 0-2-3 0-5zM10.4 12c-4 0-7-1-7-4 0-2 3-2 5 0z"/>',
  brown: '<path d="M4 10v4M7 7v10M10 9v6M13 5v14M16 8v8M19 10v4"/>',
  pink: '<path d="M4 10v4M7 7v10M10 9v6M13 5v14M16 8v8M19 10v4"/>',
  white: '<path d="M4 10v4M7 7v10M10 9v6M13 5v14M16 8v8M19 10v4"/>',
  binaural: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>',
  custom: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
};

const GROUPS = [['meditation', 'Sound meditation'], ['nature', 'Nature'], ['noise', 'Noise & tones']];
function renderLayers() {
  $('#layers').innerHTML = GROUPS.map(([g, title]) => `<h3 class="group-title">${title}</h3>` + LAYERS.filter(l => (l.group || 'nature') === g).map(l => {
    const st = S.layers[l.id];
    return `<div class="layer${st.on ? ' on' : ''}" data-id="${l.id}" data-tone="${l.id}">
      <button class="star" data-star aria-pressed="${S.favLayers.includes(l.id)}" title="Favorite sound" aria-label="Favorite ${esc(l.name)}"><svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg></button>
      <button class="layer-toggle" aria-pressed="${st.on}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[l.id] || ''}</svg>
        <span class="name">${esc(l.name)}</span>
        ${l.hint ? `<span class="hint">${esc(l.hint)}</span>` : ''}
        ${l.custom ? `<span class="hint" data-custom-name>${engine.customBuffer ? 'Loaded' : 'Pick a file'}</span>` : ''}
      </button>
      <label class="mini"><span>Volume</span><input type="range" min="0" max="100" value="${st.vol}" data-k="vol"><output>${st.vol}</output></label>
      ${l.param ? `<label class="mini"><span>${esc(l.param.label)}</span><input type="range" min="0" max="100" value="${st.param}" data-k="param"><output>${esc(l.param.fmt ? l.param.fmt(st.param) : st.param)}</output></label>` : ''}
      ${l.editor ? `<button class="btn sm edit-layer" data-edit><span>Edit voice…</span><span class="muted" data-src-label>${esc(CHOIR_SOURCES[st.cfg?.source]?.label || '')}</span></button>` : ''}
      ${(l.extra || []).map(e => `<label class="mini"><span>${esc(e.label)}</span><input type="range" min="0" max="100" value="${st.x[e.id]}" data-k="x.${e.id}"><output>${esc(e.fmt ? e.fmt(st.x[e.id]) : st.x[e.id])}</output></label>`).join('')}
    </div>`;
  }).join('')).join('');
}

function updateTile(id) {
  const el = $(`.layer[data-id="${id}"]`), st = S.layers[id];
  if (!el) return;
  el.classList.toggle('on', st.on);
  el.querySelector('.layer-toggle').setAttribute('aria-pressed', st.on);
  const def = LAYERS.find(l => l.id === id);
  for (const k of ['vol', 'param']) {
    const inp = el.querySelector(`input[data-k="${k}"]`); if (!inp) continue;
    inp.value = st[k];
    inp.nextElementSibling.textContent = k === 'param' && def.param.fmt ? def.param.fmt(st[k]) : st[k];
  }
  for (const e of def.extra || []) {
    const inp = el.querySelector(`input[data-k="x.${e.id}"]`); if (!inp) continue;
    inp.value = st.x[e.id]; inp.nextElementSibling.textContent = e.fmt ? e.fmt(st.x[e.id]) : st.x[e.id];
  }
}

$('#layers').addEventListener('click', async e => {
  if (e.target.closest('[data-edit]')) { openChoirEditor(); return; }
  const star = e.target.closest('[data-star]');
  if (star) { toggleFavLayer(star.closest('.layer').dataset.id); return; }
  const btn = e.target.closest('.layer-toggle'); if (!btn) return;
  await toggleLayer(btn.closest('.layer').dataset.id);
});
async function toggleLayer(id) {
  const def = LAYERS.find(l => l.id === id), st = S.layers[id];
  if (def.custom && !engine.customBuffer) { $('#customFile').click(); return; }
  st.on = !st.on; save(); updateTile(id);
  if (st.on) {
    if (!ambPlaying) await startAmbience(); else engine.startLayer(def, st.vol, st.param, st.x, st.cfg);
  } else engine.stopLayer(id);
  renderPlayState(); renderFavLayers();
}
$('#layers').addEventListener('input', e => {
  const inp = e.target.closest('input[data-k]'); if (!inp) return;
  const id = inp.closest('.layer').dataset.id, def = LAYERS.find(l => l.id === id), k = inp.dataset.k, v = +inp.value;
  if (k.startsWith('x.')) {
    const key = k.slice(2), e = def.extra.find(x => x.id === key);
    S.layers[id].x[key] = v; save();
    inp.nextElementSibling.textContent = e.fmt ? e.fmt(v) : v;
    engine.setLayerExtra(id, key, v); return;
  }
  S.layers[id][k] = v; save();
  inp.nextElementSibling.textContent = k === 'param' && def.param.fmt ? def.param.fmt(v) : v;
  if (k === 'vol') engine.setLayerVol(id, v); else engine.setLayerParam(id, v);
});
$('#customFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    await engine.loadCustom(f);
    const def = LAYERS.find(l => l.custom);
    engine.stopLayer('custom');
    S.layers.custom.on = true;
    $('[data-custom-name]').textContent = f.name.replace(/\.[^.]+$/, '').slice(0, 24);
    updateTile('custom');
    if (!ambPlaying) await startAmbience(); else setTimeout(() => engine.startLayer(def, S.layers.custom.vol, S.layers.custom.param), 50);
    renderPlayState();
  } catch { toast("Couldn't decode that audio file.", 'err'); }
  e.target.value = '';
});

async function startAmbience() {
  await ensureAudio();
  if (S.layers.choir.on) { await restoreChoirLink(); preloadChoir(engine.ctx, choirCfg()); }
  ambPlaying = true;
  for (const l of LAYERS) { const st = S.layers[l.id]; if (st.on && (!l.custom || engine.customBuffer)) engine.startLayer(l, st.vol, st.param, st.x, st.cfg); }
  renderPlayState();
}
function stopAmbience() { ambPlaying = false; engine.stopAll(); renderPlayState(); }

// ---------------- Presets ----------------
const PRESETS = [
  { name: 'Deep meditation', layers: { drone: [65, 70, { evolve: 50 }], choir: [45, 40] } },
  { name: 'Sound bath', layers: { drone: [45, 60, { evolve: 40 }], bowls: [50, 35], crystal: [35, 35], gong: [35, 30], chimes: [20, 30] } },
  { name: 'Bowls & ocean', layers: { bowls: [55, 35], crystal: [35, 30], ocean: [45, 60] } },
  { name: 'Rainy night', layers: { rain: [70, 55], thunder: [40, 35], brown: [30, 35] } },
  { name: 'Ocean drift', layers: { ocean: [75, 55], wind: [25, 30] } },
  { name: 'Cabin fire', layers: { fire: [70, 50], rain: [35, 30], wind: [22, 40] } },
  { name: 'Summer night', layers: { crickets: [45, 40], stream: [40, 40], wind: [15, 20] } },
  { name: 'Deep sleep', layers: { brown: [60, 35], binaural: [30, 20] } },
  { name: 'Fan & rain', layers: { fan: [55, 40], rain: [40, 35] } },
];
function renderPresets() {
  const chip = (p, i, user) => `<span class="preset${user ? ' user' : ''}"><button data-preset="${user ? 'u' : 'b'}${i}">${esc(p.name)}</button>${user ? `<button class="x" data-del="${i}" aria-label="Delete preset ${esc(p.name)}">×</button>` : ''}</span>`;
  $('#presets').innerHTML = PRESETS.map((p, i) => chip(p, i)).join('') +
    `<button class="preset add" id="savePreset">♥ Save as bundle</button>`;
}
async function applyPreset(p) {
  for (const l of LAYERS) {
    const st = S.layers[l.id], want = p.layers[l.id];
    const wasOn = st.on;
    const oldX = { ...st.x };
    const oldCfg = st.cfg;
    if (want) {
      st.on = !(l.custom && !engine.customBuffer); st.vol = want[0]; st.param = want[1]; st.x = { ...xDefaults(l), ...(want[2] || {}) };
      if (want[3]) st.cfg = { ...DEFAULT_CHOIR, ...want[3] };
    } else st.on = false;
    if (ambPlaying) {
      if (wasOn && !st.on) engine.stopLayer(l.id);
      else if (!wasOn && st.on) engine.startLayer(l, st.vol, st.param, st.x, st.cfg);
      else if (st.on) {
        engine.setLayerVol(l.id, st.vol); engine.setLayerParam(l.id, st.param);
        for (const [key, v] of Object.entries(st.x)) if (oldX[key] !== v) engine.setLayerExtra(l.id, key, v);
        if (st.cfg && st.cfg !== oldCfg) engine.setLayerConfig(l.id, st.cfg);
      }
    }
    updateTile(l.id);
  }
  renderFavLayers();
  if (p.balance != null) { S.balance = p.balance; $('#balance').value = p.balance; showBalance(); }
  if (p.ambVol != null) { S.ambVol = p.ambVol; $('#ambVol').value = p.ambVol; $('#ambVol').nextElementSibling.textContent = p.ambVol; }
  applyMix(); save();
  if (!ambPlaying) await startAmbience();
  renderPlayState();
}
$('#presets').addEventListener('click', e => {
  if (e.target.closest('#savePreset')) { openBundleDialog(); return; }
  const b = e.target.closest('[data-preset]'); if (!b) return;
  applyPreset(PRESETS[+b.dataset.preset.slice(1)]);
});

// ---------------- Play all ----------------
const localPlaying = () => !!curEl && !curEl.paused;
const anyPlaying = () => ambPlaying || localPlaying() || (spState && !spState.paused);

function renderPlayState() {
  const on = anyPlaying();
  const b = $('#playAll');
  b.classList.toggle('playing', on); b.setAttribute('aria-pressed', on);
  b.querySelector('.lbl').textContent = on ? 'Pause all' : 'Play';
  $('#spPlay').classList.toggle('playing', !!spState && !spState.paused);
  $('#lPlay').classList.toggle('playing', localPlaying());
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}

async function pauseAll() {
  stopAmbience();
  curEl?.pause();
  if (spState && !spState.paused) await sp.pause();
  renderPlayState();
}
async function playAll() {
  const anyLayer = Object.values(S.layers).some(s => s.on);
  if (!anyLayer && !sp.loggedIn && idx < 0) { await applyPreset(PRESETS[0]); return; }
  await startAmbience();
  if (sp.loggedIn && spState && spState.paused) sp.resume().catch(e => toast(e.message, 'err'));
  if (idx >= 0 && curEl?.paused && wasLocalPlaying) curEl.play().catch(() => {});
  if (!anyLayer) toast('Tip: switch on some sleep sounds below.');
  renderPlayState();
}
let wasLocalPlaying = false;
$('#playAll').addEventListener('click', () => {
  if (anyPlaying()) { wasLocalPlaying = localPlaying(); pauseAll(); } else playAll();
});

// ---------------- Sleep timer ----------------
const TIMER_OPTS = [15, 30, 45, 60, 90, 120];
const FADE_OPTS = [1, 5, 10, 15, 30];
function renderChips(el, opts, key, fmt) {
  el.innerHTML = opts.map(v => `<button class="chip" aria-pressed="${S[key] === v}" data-v="${v}">${fmt(v)}</button>`).join('');
}
const fmtMin = v => (v >= 60 ? `${v / 60}${v % 60 ? '' : ''} h`.replace('1.5 h', '1½ h') : `${v} min`);
renderChips($('#timerChips'), TIMER_OPTS, 'timerMin', fmtMin);
renderChips($('#fadeChips'), FADE_OPTS, 'fadeMin', v => `${v} min`);
$('#timerChips').addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  S.timerMin = +c.dataset.v; save(); renderChips($('#timerChips'), TIMER_OPTS, 'timerMin', fmtMin);
});
$('#fadeChips').addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  S.fadeMin = +c.dataset.v; save(); renderChips($('#fadeChips'), FADE_OPTS, 'fadeMin', v => `${v} min`);
  if (timer) { timer.fadeMs = Math.min(S.fadeMin * 60000, S.timerMin * 60000); scheduleEngineFade(); }
});

function scheduleEngineFade() {
  if (!engine.ready || !timer) return;
  const rem = (timer.end - Date.now()) / 1000, f = timer.fadeMs / 1000;
  engine.scheduleFade(Math.max(0, rem - f), Math.min(rem, f), rem < f ? rem / f : 1);
}
function startTimer() {
  const total = S.timerMin * 60000;
  timer = { end: Date.now() + total, fadeMs: Math.min(S.fadeMin * 60000, total) };
  scheduleEngineFade(); tickTimer(); renderTimer();
  toast(`Sleep timer set: ${fmtMin(S.timerMin)}`);
}
function cancelTimer() {
  timer = null; timerFade = 1; engine.resetFade(); applySpotifyVol(); applyDirectVol(); renderTimer();
}
async function finishTimer() {
  timer = null;
  if (curEl && !curEl.paused) { curEl.pause(); savePos(true); }
  if (sp.loggedIn && spState && !spState.paused) await sp.pause();
  stopAmbience();
  setTimeout(() => { timerFade = 1; engine.resetFade(); applySpotifyVol(); applyDirectVol(); }, 2500);
  renderTimer();
}
function renderTimer() {
  const on = !!timer;
  $('#timerStart').hidden = on; $('#timerExtend').hidden = !on; $('#timerCancel').hidden = !on;
  $('#timerBadge').hidden = !on;
  if (!on) $('#timerDisplay').textContent = 'Off';
}
function tickTimer() {
  if (!timer) return;
  const rem = timer.end - Date.now();
  timerFade = rem >= timer.fadeMs ? 1 : clamp(rem / timer.fadeMs);
  applySpotifyVol(); applyDirectVol();
  const txt = fmtTime(rem / 1000);
  $('#timerDisplay').textContent = txt + (timerFade < 1 ? ' · fading' : '');
  $('#timerBadge').textContent = `☾ ${txt}`;
  if (rem <= 0) finishTimer();
}
$('#timerStart').addEventListener('click', startTimer);
$('#timerCancel').addEventListener('click', cancelTimer);
$('#timerExtend').addEventListener('click', () => { if (!timer) return; timer.end += 15 * 60000; scheduleEngineFade(); tickTimer(); });

// ---------------- Mix controls ----------------
function showBalance() {
  const f = factors();
  $('#balanceOut').textContent = S.balance === 50 ? 'Even' : `${Math.round(f.music * 100)} : ${Math.round(f.amb * 100)}`;
}
bindRange('master', 'master', applyMix);
bindRange('ambVol', 'ambVol', applyMix);
$('#balance').value = S.balance; showBalance();
$('#balance').addEventListener('input', e => { S.balance = +e.target.value; showBalance(); applyMix(); save(); });
$('#lockMode').checked = S.lockMode;
$('#lockMode').addEventListener('change', async e => {
  S.lockMode = e.target.checked; save();
  if (engine.ready) engine.setLockMode(S.lockMode, $('#lockAudio'));
});

// ---------------- Spotify ----------------
bindRange('spVol', 'spVol', applySpotifyVol);

const diag = { account: null, player: null, devices: null, last: null };
function setDiag(k, ok, msg) { diag[k] = { ok, msg }; renderDiag(); }
function renderDiag() {
  const rows = [['account', 'Account'], ['player', 'In-browser player'], ['devices', 'Devices'], ['last', 'Last action']];
  $('#spDiagList').innerHTML = rows.filter(([k]) => diag[k]).map(([k, label]) =>
    `<li class="${diag[k].ok ? 'ok' : 'bad'}"><span>${diag[k].ok ? '✓' : '✕'}</span><b>${label}</b> ${esc(diag[k].msg)}</li>`).join('');
  const bad = Object.values(diag).some(d => d && !d.ok);
  $('#spDiag').classList.toggle('has-bad', bad);
  if (bad) $('#spDiag').open = true;
}
function renderSpotifyAuth() {
  const on = sp.loggedIn;
  $('#spSetup').hidden = on; $('#spMain').hidden = !on; $('#spLogout').hidden = !on;
  if (!on) $('#spUser').textContent = '';
}
$('#redirectUri').textContent = sp.redirectUri;
$('#clientId').value = sp.clientId;
$('#copyRedirect').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(sp.redirectUri); toast('Redirect URI copied'); } catch { toast('Copy failed. Select the text manually.'); }
});
$('#spConnect').addEventListener('click', async () => {
  const id = $('#clientId').value.trim();
  if (!/^[0-9a-f]{32}$/i.test(id)) { toast('That doesn\'t look like a Client ID (32 letters/digits).', 'err'); return; }
  sp.clientId = id;
  try { await sp.login(); } catch (e) { toast(e.message, 'err'); }
});
$('#spLogout').addEventListener('click', () => { sp.logout(); spState = null; renderSpotifyAuth(); renderPlayState(); });
sp.addEventListener('auth', renderSpotifyAuth);
sp.addEventListener('sdkerror', e => { toast(e.detail, 'warn'); setDiag('player', false, e.detail); });
sp.addEventListener('devices', () => refreshDevices());
sp.addEventListener('volblocked', () => toast("This device doesn't allow remote volume control. The sleep timer will pause it at the end instead of fading.", 'warn'));
sp.addEventListener('state', e => { if (e.detail || sp.target !== 'sdk') { spState = e.detail; renderNowPlaying(); renderPlayState(); } });

const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
let lastDevices = [];
async function refreshDevices() {
  if (!sp.loggedIn) return;
  let list = [];
  try { list = await sp.devices(); } catch (e) { setDiag('devices', false, e.message); }
  lastDevices = list;
  if (sp.sdkDeviceId) setDiag('player', true, 'Ready. Music can play in this tab.');
  const others = list.filter(d => d.id && d.id !== sp.sdkDeviceId);
  setDiag('devices', others.length > 0 || !!sp.sdkDeviceId, others.length ? `${others.length} other device${others.length > 1 ? 's' : ''} found` : sp.sdkDeviceId ? 'Only this browser.' : 'None found. Open the Spotify app on this phone, play anything for a second, then press ↻.');
  const opts = [];
  if (sp.sdkDeviceId) opts.push({ id: 'sdk', name: 'This browser' });
  for (const d of others) opts.push({ id: d.id, name: `${d.name} · ${d.type.toLowerCase()}${d.is_active ? ' (active)' : ''}` });
  const sel = $('#spDevice');
  if (!opts.length) { sel.innerHTML = '<option value="">No devices. Open the Spotify app.</option>'; return; }
  sel.innerHTML = opts.map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
  const valid = opts.some(o => o.id === sp.target);
  if (!valid || !sp.targetExplicit) {
    // Auto-pick: this browser if it can play; on a phone, this phone's Spotify app; then whatever is active.
    const phone = isMobile && others.find(d => d.type === 'Smartphone');
    const auto = sp.sdkDeviceId ? 'sdk' : phone ? phone.id : (others.find(d => d.is_active) || others[0]).id;
    if (!valid || sp.target !== auto) sp.setTarget(auto, false);
  }
  sel.value = sp.target;
}
const deviceName = () => sp.target === 'sdk' ? 'this browser' : lastDevices.find(d => d.id === sp.target)?.name || 'the selected device';
$('#spDevice').addEventListener('change', async e => {
  sp.setTarget(e.target.value, true);
  try { if (spState) await sp.transfer(!spState.paused); applySpotifyVol(); setTimeout(() => sp.refresh(), 1200); }
  catch (err) { toast(err.message, 'err'); }
});
$('#spDevRefresh').addEventListener('click', refreshDevices);

function renderNowPlaying() {
  const s = spState;
  $('#npTitle').textContent = s?.title || 'Nothing playing';
  $('#npFav').hidden = !s?.uri; if (s?.uri) { $('#npFav').dataset.fav = s.uri; $('#npFav').setAttribute('aria-pressed', isFav(s.uri)); }
  $('#npArtist').textContent = s?.artist || '';
  $('#npDevice').textContent = s?.device ? `on ${s.device}` : '';
  const img = $('#npArt');
  if (s?.art) { img.src = s.art; img.hidden = false; } else img.hidden = true;
  $('#spShuffle').setAttribute('aria-pressed', !!s?.shuffle);
  $('#spRepeat').setAttribute('aria-pressed', !!s && s.repeat !== 'off');
  $('#spRepeat').classList.toggle('one', s?.repeat === 'track');
  renderSpProgress();
}
function renderSpProgress() {
  const s = spState;
  if (!s) { $('#npBar').style.width = '0'; $('#npPos').textContent = '0:00'; $('#npDur').textContent = '0:00'; return; }
  const pos = Math.min(s.dur, s.pos + (s.paused ? 0 : Date.now() - s.at));
  $('#npBar').style.width = `${s.dur ? (pos / s.dur) * 100 : 0}%`;
  $('#npPos').textContent = fmtTime(pos / 1000); $('#npDur').textContent = fmtTime(s.dur / 1000);
}

const spErr = e => {
  const msg = e.status === 404 ? 'No active Spotify device. Pick one under "Play on" (open the Spotify app first).'
    : e.status === 403 ? `Spotify refused (${e.message}). Playback control needs Premium, and your email must be listed under User Management.`
    : e.message;
  toast(msg, 'err'); setDiag('last', false, msg);
};
const spAct = fn => async () => { try { await fn(); setDiag('last', true, 'OK'); } catch (e) { spErr(e); } };
$('#spPlay').addEventListener('click', spAct(async () => {
  if (spState && !spState.paused) await sp.pause();
  else { await ensureAudio(); await sp.resume(); }
}));
$('#spNext').addEventListener('click', spAct(() => sp.next()));
$('#spPrev').addEventListener('click', spAct(() => sp.prev()));
$('#spShuffle').addEventListener('click', spAct(async () => { await sp.shuffle(!spState?.shuffle); sp.refresh(); }));
$('#spRepeat').addEventListener('click', spAct(async () => {
  const order = ['off', 'context', 'track'];
  await sp.repeat(order[(order.indexOf(spState?.repeat || 'off') + 1) % 3]); sp.refresh();
}));

// tabs (Spotify)
$$('[data-tab]').forEach(b => b.addEventListener('click', () => {
  $$('[data-tab]').forEach(x => x.setAttribute('aria-selected', x === b));
  $$('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== b.dataset.tab; });
  if (b.dataset.tab === 'library') loadLibrary();
}));

// ---- Spotify lists: tracks, episodes, playlists, shows (with drill-in) ----
const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg>';
const ICON_ADD = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_RM = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const imgOf = o => o?.album?.images?.at(-1)?.url || o?.images?.at(-1)?.url || o?.images?.[0]?.url || '';
const mins = ms => (ms ? `${Math.round(ms / 60000)} min` : '');

// Each list element keeps its rows; a row = { kind, data, play() }.
const REG = {};
function rowHtml(r, i, list) {
  const d = r.data;
  let sub = '';
  if (r.kind === 'track') sub = d.artists?.map(a => a.name).join(', ');
  else if (r.kind === 'episode') sub = [d.show?.name, d.release_date, mins(d.duration_ms)].filter(Boolean).join(' · ');
  else if (r.kind === 'playlist') sub = `Playlist · ${d.tracks?.total ?? d.items?.total ?? ''} items`;
  else if (r.kind === 'show') sub = `Podcast · ${d.publisher || ''}`;
  else if (r.kind === 'liked') sub = 'Your latest 50';
  const opens = r.kind === 'playlist' || r.kind === 'show' || r.kind === 'liked';
  const art = r.kind === 'liked' ? '<div class="liked-art">♥</div>' : `<img src="${esc(imgOf(d))}" alt="" loading="lazy">`;
  return `<li class="item${opens ? ' opens' : ''}" data-r="${i}">
    ${art}
    <div class="meta"><div class="t" dir="auto">${esc(r.kind === 'liked' ? 'Liked songs' : d.name)}</div><div class="s" dir="auto">${esc(sub)}</div></div>
    ${r.kind !== 'liked' ? `<button class="icon-btn sm fav-btn" data-fav="${esc(d.uri)}" aria-pressed="${isFav(d.uri)}" title="Favorite">${ICON_HEART}</button>` : ''}
    ${r.kind === 'episode' || r.kind === 'show' ? `<button class="icon-btn sm speed-btn" data-speed title="Open with speed control">1×</button>` : ''}
    ${list === 'queue' ? `<button class="icon-btn sm" data-rm title="Remove">${ICON_RM}</button>`
      : r.kind === 'track' || r.kind === 'episode' ? `<button class="icon-btn sm" data-add title="Add to sleep queue">${ICON_ADD}</button>` : ''}
    <button class="icon-btn sm" data-play title="Play">${ICON_PLAY}</button>
  </li>`;
}
function renderRows(el, rows, { head = '', list = '' } = {}) {
  REG[el.id] = rows;
  el.innerHTML = head + (rows.length ? rows.map((r, i) => r.sep ? `<li class="sep">${esc(r.sep)}</li>` : rowHtml(r, i, list)).join('') : '<li class="muted small">Nothing here.</li>');
}
const sepRow = label => ({ sep: label });

// Row factories. `ctx` = playlist/show URI so playback continues after the chosen item.
const trackR = (t, siblings, ctx) => ({ kind: 'track', data: t, play: () => ctx
  ? sp.play({ context_uri: ctx, offset: { uri: t.uri } })
  : sp.play({ uris: siblings.map(x => x.uri), offset: { uri: t.uri } }) });
const episodeR = (ep, ctx) => ({ kind: 'episode', data: ep, play: () => ctx
  ? sp.play({ context_uri: ctx, offset: { uri: ep.uri } }) : sp.play({ uris: [ep.uri] }) });
const playlistR = p => ({ kind: 'playlist', data: p, play: () => sp.play({ context_uri: p.uri }), open: () => openPlaylist(p) });
const showR = sh => ({ kind: 'show', data: sh, play: () => sp.play({ context_uri: sh.uri }), open: () => openShow(sh) });

// Drill-in views stack per panel
const VIEW = { spResults: [], spLibrary: [] };
function pushView(elId, title, loader, playAll) {
  const el = $('#' + elId);
  VIEW[elId].push({ title, loader, playAll });
  el.innerHTML = '<li class="muted small">Loading…</li>';
  showTop(elId);
}
async function showTop(elId) {
  const el = $('#' + elId), v = VIEW[elId].at(-1);
  if (!v) { if (elId === 'spResults') renderSearch(); else renderLibrary(); return; }
  const head = `<li class="drill-head"><button class="btn ghost sm" data-back>← Back</button><span class="np-title" dir="auto">${esc(v.title)}</span>${v.playAll ? `<button class="btn sm" data-playall>Play all</button>` : ''}</li>`;
  try { renderRows(el, await v.loader(), { head }); }
  catch (e) { el.innerHTML = head + `<li class="muted small">${esc(e.message)}</li>`; }
  el.scrollTop = 0;
}
function openPlaylist(p) {
  pushView(currentListId(), p.name, async () => {
    const items = await sp.playlistItems(p.id);
    const tracks = items.filter(x => x.type === 'track');
    return items.map(x => x.type === 'episode' ? episodeR(x, p.uri) : trackR(x, tracks, p.uri));
  }, () => sp.play({ context_uri: p.uri }));
}
function openShow(sh) {
  pushView(currentListId(), sh.name, async () => (await sp.showEpisodes(sh.id)).map(ep => episodeR({ ...ep, show: { name: sh.name } }, sh.uri)),
    () => sp.play({ context_uri: sh.uri }));
}
function openLiked() {
  pushView('spLibrary', 'Liked songs', async () => { liked ||= await sp.liked(); return liked.map(t => trackR(t, liked)); },
    async () => { liked ||= await sp.liked(); return sp.play({ uris: liked.map(t => t.uri) }); });
}
const currentListId = () => ($('[data-panel="library"]').hidden ? 'spResults' : 'spLibrary');

// tabs (Spotify)
$$('[data-tab]').forEach(b => b.addEventListener('click', () => {
  $$('[data-tab]').forEach(x => x.setAttribute('aria-selected', x === b));
  $$('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== b.dataset.tab; });
  if (b.dataset.tab === 'library') loadLibrary();
}));

// Search
let searchRes = null, searchFilter = 'all';
const doSearch = debounce(async q => {
  VIEW.spResults = [];
  if (!q.trim()) { searchRes = null; $('#spResults').innerHTML = ''; return; }
  try {
    const j = await sp.search(q);
    const clean = k => (j[k]?.items || []).filter(Boolean);
    searchRes = { tracks: clean('tracks'), episodes: clean('episodes'), shows: clean('shows'), playlists: clean('playlists') };
    renderSearch();
  } catch (e) { toast(e.message, 'err'); }
}, 400);
function renderSearch() {
  if (!searchRes) { $('#spResults').innerHTML = ''; return; }
  const { tracks, episodes, shows, playlists } = searchRes;
  const groups = [
    ['tracks', 'Tracks', tracks.map(t => trackR(t, tracks))],
    ['podcasts', 'Podcast episodes', episodes.map(ep => episodeR(ep))],
    ['podcasts', 'Podcasts', shows.map(showR)],
    ['playlists', 'Playlists', playlists.map(playlistR)],
  ].filter(([f, , rows]) => rows.length && (searchFilter === 'all' || searchFilter === f));
  const rows = [];
  for (const [, label, rs] of groups) rows.push(sepRow(label), ...(searchFilter === 'all' ? rs.slice(0, 5) : rs));
  renderRows($('#spResults'), rows);
}
$('#spSearch').addEventListener('input', e => doSearch(e.target.value));
$('#spFilters').addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  searchFilter = c.dataset.f;
  $$('#spFilters .chip').forEach(x => x.setAttribute('aria-pressed', x === c));
  VIEW.spResults = []; renderSearch();
});

// Library
let library = null, libShows = [], liked = null;
async function loadLibrary() {
  if (library) return;
  $('#spLibrary').innerHTML = '<li class="muted small">Loading…</li>';
  try {
    [library, libShows] = await Promise.all([sp.myPlaylists(), sp.myShows().catch(() => [])]);
    renderLibrary();
  } catch (e) { library = null; $('#spLibrary').innerHTML = `<li class="muted small">${esc(e.message)}</li>`; }
}
function renderLibrary() {
  if (!library) return;
  const rows = [{ kind: 'liked', data: {}, play: async () => { liked ||= await sp.liked(); return sp.play({ uris: liked.map(t => t.uri) }); }, open: openLiked }];
  if (libShows.length) rows.push(sepRow('Your podcasts'), ...libShows.map(showR));
  rows.push(sepRow('Your playlists'), ...library.map(playlistR));
  renderRows($('#spLibrary'), rows);
}

// Queue
function renderQueue() {
  renderRows($('#spQueue'), S.queue.map(t => (t.type === 'episode' ? episodeR(t) : trackR(t, S.queue))).map(r => ({ ...r, play: () => sp.play({ uris: S.queue.map(t => t.uri), offset: { uri: r.data.uri } }) })), { list: 'queue' });
  $('#queueEmpty').hidden = S.queue.length > 0;
  $('#queueCount').textContent = S.queue.length || '';
}
const slim = t => ({ uri: t.uri, type: t.type, name: t.name, artists: t.artists?.map(a => ({ name: a.name })), album: t.album ? { images: t.album.images?.slice(-1) } : undefined, images: t.images?.slice(-1), show: t.show ? { name: t.show.name } : undefined, duration_ms: t.duration_ms });

// Spotify episode → same episode via RSS, where speed control works
async function openWithSpeed(r) {
  let showName = r.kind === 'show' ? r.data.name : r.data.show?.name;
  try {
    if (!showName && r.kind === 'episode') showName = (await sp.api('GET', `/episodes/${r.data.id}?market=from_token`))?.show?.name;
    if (!showName) throw new Error('Could not tell which podcast this is.');
    toast(`Looking up "${showName}" outside Spotify…`);
    $('#localCard').scrollIntoView({ behavior: 'smooth' });
    $$('[data-ltab]')[0].click();
    $('#podSearch').value = showName;
    const found = await searchPodcasts(showName);
    shows = found;
    if (!found.length) { renderShows([]); throw new Error(`"${showName}" isn't in the public podcast directory, so speed control isn't possible for it.`); }
    const show = found[0];
    const eps = await episodesFor(show);
    showEpisodes(show, eps);
    if (r.kind === 'episode') {
      const norm = s => (s || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
      const i = epItems.findIndex(x => norm(x.title) === norm(r.data.name)) >= 0
        ? epItems.findIndex(x => norm(x.title) === norm(r.data.name))
        : epItems.findIndex(x => norm(x.title).includes(norm(r.data.name)) || norm(r.data.name).includes(norm(x.title)));
      if (i >= 0) {
        if (spState && !spState.paused) await sp.pause().catch(() => {});
        items = epItems; await loadItem(i);
        toast('Playing here, so the speed control works.');
      } else toast('Found the podcast. Pick the episode from the list.');
    }
  } catch (e) { toast(e.message, 'err'); }
}

document.addEventListener('click', async e => {
  const li = e.target.closest('.spotify .list');
  if (!li) return;
  if (e.target.closest('[data-back]')) { VIEW[li.id]?.pop(); showTop(li.id); return; }
  if (e.target.closest('[data-playall]')) {
    try { await ensureAudio(); await VIEW[li.id].at(-1).playAll(); setDiag('last', true, `Playing on ${deviceName()}`); toast(`Playing on ${deviceName()}`); } catch (err) { spErr(err); }
    return;
  }
  const rowEl = e.target.closest('.item[data-r]'); if (!rowEl) return;
  const r = REG[li.id]?.[+rowEl.dataset.r]; if (!r) return;
  if (e.target.closest('[data-fav]')) { toggleFav(spotifyFav(r.kind, r.data)); return; }
  if (e.target.closest('[data-add]')) { S.queue.push(slim(r.data)); save(); renderQueue(); toast('Added to sleep queue'); return; }
  if (e.target.closest('[data-rm]')) { S.queue.splice(+rowEl.dataset.r, 1); save(); renderQueue(); return; }
  if (e.target.closest('[data-speed]')) { openWithSpeed(r); return; }
  if (!e.target.closest('[data-play]') && r.open) { r.open(); return; }
  if (!e.target.closest('[data-play]') && !e.target.closest('.meta')) return;
  try {
    await ensureAudio();
    if (!sp.deviceId) throw Object.assign(new Error('No Spotify device selected.'), { status: 404 });
    await r.play();
    toast(`Playing on ${deviceName()}`);
    if (!ambPlaying && Object.values(S.layers).some(s => s.on)) startAmbience();
    setDiag('last', true, `Playing on ${deviceName()}`);
  } catch (err) { spErr(err); }
});
$('#queuePlay').addEventListener('click', spAct(async () => {
  if (!S.queue.length) return;
  await ensureAudio(); await sp.play({ uris: S.queue.map(t => t.uri) });
}));
$('#queueClear').addEventListener('click', () => { S.queue = []; save(); renderQueue(); });

async function initSpotify() {
  try { if (await sp.handleRedirect()) toast('Connected to Spotify'); }
  catch (e) { toast(e.message, 'err'); $('#spSetupErr').textContent = `Last attempt failed: ${e.message}`; $('#spSetupErr').hidden = false; }
  renderSpotifyAuth(); renderQueue();
  if (!sp.loggedIn) return;
  try {
    const me = await sp.api('GET', '/me');
    $('#spUser').textContent = me.display_name || me.id || '';
    if (me.product && me.product !== 'premium') { toast('Spotify Premium is required to control playback.', 'warn'); setDiag('account', false, `${me.display_name || me.id}: not Premium, so playback can't be controlled.`); }
    else setDiag('account', true, `${me.display_name || me.id}${me.product ? ` (${me.product})` : ''}`);
  } catch (e) {
    const msg = e.status === 403 ? `Spotify refused access (${e.message}). Add your Spotify email under User Management in the developer dashboard.` : e.message;
    toast(msg, 'err'); setDiag('account', false, msg);
    if (!sp.loggedIn) { renderSpotifyAuth(); return; }
  }
  setDiag('player', true, 'Starting…');
  sp.initPlayer().catch(e => { toast(e.message, 'warn'); setDiag('player', false, e.message); });
  refreshDevices();
  sp.refresh();
}
setInterval(() => { if (sp.loggedIn && document.visibilityState === 'visible') sp.refresh(); }, 5000);

// ---------------- Podcasts & audio ----------------
const procEl = $('#localAudio');     // routed through Web Audio (effects available)
const directEl = $('#directAudio');  // plays hosts that block cross-origin processing
let chain = null, items = [], idx = -1, curEl = null, wantPlay = false;

async function ensureChain() {
  await ensureAudio();
  if (!chain) { chain = createMusicChain(engine, procEl); chain.setMuffle(S.muffle / 100); chain.setReverb(S.reverb / 100); }
}
function applyRate() {
  for (const el of [procEl, directEl]) {
    el.defaultPlaybackRate = S.rate / 100; el.playbackRate = S.rate / 100;
    el.preservesPitch = el.mozPreservesPitch = el.webkitPreservesPitch = S.pitch;
    el.loop = S.loop;
  }
}
function setFxAvailable(ok) {
  $$('.slider.fx input').forEach(i => { i.disabled = !ok; });
  $('#fxNote').hidden = ok;
}
function stopEl(el) { el.pause(); el.removeAttribute('src'); el.load(); }

async function loadItem(i, autoplay = true) {
  const it = items[i]; if (!it) return;
  savePos();
  idx = i; wantPlay = autoplay;
  await ensureChain();
  stopEl(procEl); stopEl(directEl);
  if (it.kind === 'file') procEl.removeAttribute('crossorigin'); else procEl.crossOrigin = 'anonymous';
  curEl = procEl; setFxAvailable(true);
  procEl.src = it.url;
  applyRate(); renderLocalMeta(); renderItemLists();
  if (autoplay) procEl.play().catch(() => {}); // CORS failures surface as an 'error' event
}
procEl.addEventListener('error', () => {
  const it = items[idx];
  if (!it || curEl !== procEl || !procEl.getAttribute('src')) return;
  if (it.kind === 'remote') {
    // Host doesn't send CORS headers: play it untouched instead (speed still works).
    curEl = directEl; setFxAvailable(false);
    directEl.src = it.url; applyRate(); applyDirectVol();
    if (wantPlay) directEl.play().catch(() => toast("Couldn't play this episode.", 'err'));
  } else toast("Couldn't play this file.", 'err');
});
directEl.addEventListener('error', () => { if (curEl === directEl && directEl.getAttribute('src')) toast("Couldn't load this episode. The link may have expired.", 'err'); });

for (const el of [procEl, directEl]) {
  el.addEventListener('loadedmetadata', () => {
    if (el !== curEl) return;
    const p = positions[items[idx]?.url];
    if (p && p.pos > 30 && el.duration && p.pos < el.duration - 60) { el.currentTime = p.pos - 5; toast(`Resuming at ${fmtTime(p.pos - 5)}`); }
    applyRate();
  });
  el.addEventListener('timeupdate', () => { if (el === curEl) { renderLocalProgress(); throttledSavePos(); } });
  el.addEventListener('play', () => { if (el === curEl) { renderPlayState(); updateMediaSession(); } });
  el.addEventListener('pause', () => { if (el === curEl) { savePos(); renderPlayState(); } });
  el.addEventListener('ended', () => {
    if (el !== curEl) return;
    const it = items[idx]; if (it) { delete positions[it.url]; savePositions(); }
    if (idx + 1 < items.length) loadItem(idx + 1); else renderPlayState();
  });
}

function savePos(force) {
  const it = items[idx];
  if (!it || it.kind !== 'remote' || !curEl || !curEl.duration) return;
  if (curEl.duration < 300 && !force) return;
  positions[it.url] = { pos: curEl.currentTime, t: Date.now() };
  savePositions();
}
let lastPosSave = 0;
function throttledSavePos() { if (Date.now() - lastPosSave > 10000) { lastPosSave = Date.now(); savePos(); } }

function renderLocalMeta() {
  const it = items[idx];
  $('#lTitle').textContent = it?.title || 'Nothing loaded';
  $('#lFav').hidden = it?.kind !== 'remote'; if (it?.kind === 'remote') { $('#lFav').dataset.fav = it.url; $('#lFav').setAttribute('aria-pressed', isFav(it.url)); }
  $('#lSub').textContent = it?.sub || '';
  const img = $('#lArt');
  if (it?.art) { img.src = it.art; img.hidden = false; } else img.hidden = true;
  updateMediaSession();
}
function renderLocalProgress() {
  const el = curEl, d = el?.duration || 0, p = el?.currentTime || 0;
  $('#lBar').style.width = d ? `${(p / d) * 100}%` : '0';
  $('#lPos').textContent = fmtTime(p); $('#lDur').textContent = fmtTime(d);
}
function updateMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const it = items[idx];
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: it?.title || 'Sleep Mix', artist: it?.sub || 'Sleep sounds', album: 'Sleep Mix',
      artwork: it?.art ? [{ src: it.art, sizes: '512x512' }] : [],
    });
  } catch {}
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const h = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
  h('play', () => playAll()); h('pause', () => pauseAll());
  h('seekbackward', () => skip(-15)); h('seekforward', () => skip(30));
  h('nexttrack', () => idx + 1 < items.length && loadItem(idx + 1));
  h('previoustrack', () => idx > 0 && loadItem(idx - 1));
}
const skip = s => { if (curEl?.duration) curEl.currentTime = clamp(curEl.currentTime + s, 0, curEl.duration - 1); };

$('#lPlay').addEventListener('click', async () => {
  if (idx < 0) { if (items.length) loadItem(0); else toast('Pick a podcast episode or add a file first.'); return; }
  await ensureAudio();
  if (curEl.paused) { wantPlay = true; curEl.play().catch(() => {}); } else curEl.pause();
});
$('#lPrev').addEventListener('click', () => { if (curEl && curEl.currentTime > 5) curEl.currentTime = 0; else if (idx > 0) loadItem(idx - 1); });
$('#lNext').addEventListener('click', () => { if (idx + 1 < items.length) loadItem(idx + 1); });
$('#lBack').addEventListener('click', () => skip(-15));
$('#lFwd').addEventListener('click', () => skip(30));
$('#lSeek').addEventListener('click', e => {
  if (!curEl?.duration) return;
  const r = e.currentTarget.getBoundingClientRect();
  curEl.currentTime = clamp((e.clientX - r.left) / r.width) * curEl.duration;
});

bindRange('localVol', 'localVol', applyMix);
bindRange('rate', 'rate', () => { applyRate(); renderRateChips(); }, v => `${(v / 100).toFixed(2)}×`);
bindRange('muffle', 'muffle', v => chain?.setMuffle(v / 100));
bindRange('reverb', 'reverb', v => chain?.setReverb(v / 100));
const RATES = [[75, '0.75×'], [85, 'Slowed'], [100, '1×'], [125, '1.25×'], [150, '1.5×']];
function renderRateChips() {
  $('#rateChips').innerHTML = RATES.map(([v, l]) => `<button class="chip" data-v="${v}" aria-pressed="${S.rate === v}">${l}</button>`).join('');
}
renderRateChips();
$('#rateChips').addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  S.rate = +c.dataset.v;
  if (c.textContent === 'Slowed') { S.pitch = false; $('#pitch').checked = false; }
  $('#rate').value = S.rate; $('#rate').nextElementSibling.textContent = `${(S.rate / 100).toFixed(2)}×`;
  applyRate(); renderRateChips(); save();
});
$('#pitch').checked = S.pitch;
$('#pitch').addEventListener('change', e => { S.pitch = e.target.checked; applyRate(); save(); });
$('#loopOne').checked = S.loop;
$('#loopOne').addEventListener('change', e => { S.loop = e.target.checked; applyRate(); save(); });

// tabs (podcasts/files)
$$('[data-ltab]').forEach(b => b.addEventListener('click', () => {
  $$('[data-ltab]').forEach(x => x.setAttribute('aria-selected', x === b));
  $$('[data-lpanel]').forEach(p => { p.hidden = p.dataset.lpanel !== b.dataset.ltab; });
}));

// Files & links
let fileItems = [];
$('#localFiles').addEventListener('change', e => {
  const add = [...e.target.files].map(f => ({ kind: 'file', url: URL.createObjectURL(f), title: f.name.replace(/\.[^.]+$/, ''), sub: 'Local file' }));
  fileItems.push(...add); e.target.value = '';
  items = fileItems; renderItemLists();
  if (idx < 0 || !localPlaying()) loadItem(fileItems.length - add.length, false);
});
$('#urlAdd').addEventListener('click', async () => {
  const url = $('#urlInput').value.trim(); if (!url) return;
  try {
    const res = await resolveUrl(url);
    if (res.type === 'audio') {
      fileItems.push({ kind: 'remote', url: res.url, title: res.title, sub: 'Link' });
      items = fileItems; renderItemLists(); loadItem(fileItems.length - 1, false);
    } else {
      showEpisodes({ name: res.title, art: res.art, artist: res.author }, res.episodes);
      $$('[data-ltab]')[0].click();
    }
    $('#urlInput').value = '';
  } catch (e) { toast(e.message, 'err'); }
});
function renderItemLists() {
  $('#localList').innerHTML = fileItems.map((it, i) =>
    `<li class="item${items === fileItems && i === idx ? ' current' : ''}" data-fi="${i}"><div class="meta"><div class="t" dir="auto">${esc(it.title)}</div><div class="s">${esc(it.sub)}</div></div><button class="icon-btn sm" data-play title="Play"><svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg></button></li>`).join('');
  $$('#podEpisodes .item').forEach(li => li.classList.toggle('current', items === epItems && +li.dataset.ei === idx));
}
$('#localList').addEventListener('click', e => {
  const li = e.target.closest('[data-fi]'); if (!li) return;
  items = fileItems; loadItem(+li.dataset.fi);
});

// Podcast search (Apple Podcasts directory)
let shows = [], epItems = [];
function renderShows(list, label) {
  $('#podEpisodesHead').hidden = true; $('#podEpisodes').hidden = true; $('#podShows').hidden = false;
  $('#podShows').innerHTML = (label ? `<div class="lab">${esc(label)}</div>` : '') + list.map((s, i) =>
    `<button class="show" data-si="${i}"><img src="${esc(s.art)}" alt="" loading="lazy"><span class="t" dir="auto">${esc(s.name)}</span><span class="s" dir="auto">${esc(s.artist)}</span></button>`).join('');
}
const doPodSearch = debounce(async q => {
  if (!q.trim()) { shows = S.shows; renderShows(shows, shows.length ? 'Recent' : ''); return; }
  try {
    shows = await searchPodcasts(q);
    if (!shows.length) $('#podShows').innerHTML = '<p class="muted small">No podcasts found. Try a different spelling, or paste the RSS feed under "Files & links".</p>';
    else renderShows(shows);
  } catch (e) { toast(e.message, 'err'); }
}, 450);
$('#podSearch').addEventListener('input', e => doPodSearch(e.target.value));
$('#podShows').addEventListener('click', async e => {
  const b = e.target.closest('[data-si]'); if (!b) return;
  const show = shows[+b.dataset.si];
  S.shows = [show, ...S.shows.filter(s => s.id !== show.id)].slice(0, 8); save();
  $('#podShows').innerHTML = '<p class="muted small">Loading episodes…</p>';
  try { showEpisodes(show, await episodesFor(show)); }
  catch (err) { toast(err.message, 'err'); renderShows(shows); }
});
function showEpisodes(show, eps) {
  epItems = eps.map(ep => ({ kind: 'remote', url: ep.url, title: ep.title, sub: show.name, art: ep.art || show.art, date: ep.date, dur: ep.dur }));
  $('#podShows').hidden = true; $('#podEpisodesHead').hidden = false; $('#podEpisodes').hidden = false;
  $('#podShowName').textContent = show.name;
  $('#podEpisodes').innerHTML = epItems.map((it, i) => {
    const p = positions[it.url];
    const prog = p && it.dur ? Math.min(100, (p.pos / (it.dur / 1000)) * 100) : 0;
    return `<li class="item" data-ei="${i}"><div class="meta"><div class="t" dir="auto">${esc(it.title)}</div>
      <div class="s">${it.date ? new Date(it.date).toLocaleDateString() : ''}${it.dur ? ` · ${Math.round(it.dur / 60000)} min` : ''}${prog ? ` · ${Math.round(prog)}% heard` : ''}</div>
      ${prog ? `<div class="mini-progress"><div style="width:${prog}%"></div></div>` : ''}</div>
      <button class="icon-btn sm fav-btn" data-fav="${esc(it.url)}" aria-pressed="${isFav(it.url)}" title="Favorite">${ICON_HEART}</button>
      <button class="icon-btn sm" data-play title="Play"><svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg></button></li>`;
  }).join('') || '<li class="muted small">No episodes found.</li>';
  renderItemLists();
}
$('#podEpisodes').addEventListener('click', e => {
  const li = e.target.closest('[data-ei]'); if (!li) return;
  if (e.target.closest('[data-fav]')) { toggleFav(podFav(epItems[+li.dataset.ei])); return; }
  items = epItems; loadItem(+li.dataset.ei);
});
$('#podBack').addEventListener('click', () => { if (shows.length) renderShows(shows); else renderShows(S.shows, 'Recent'); });



// ---------------- Choir editor ----------------
const CH_SLIDERS = {
  melody: [
    ['phraseMin', 'Shortest phrase', 1, 12, 0.5, v => `${v} s`],
    ['phraseMax', 'Longest phrase', 1, 15, 0.5, v => `${v} s`],
    ['gapMin', 'Shortest gap', 0, 8, 0.1, v => `${v} s`],
    ['gapMax', 'Longest gap', 0, 12, 0.1, v => `${v} s`],
    ['harmony', 'Harmony', 0, 1, 0.05, v => (v < 0.05 ? 'None' : `${Math.round(v * 100)}%`)],
    ['harmonyMax', 'Max extra voices', 0, 3, 1, v => v],
  ],
  sound: [
    ['ensemble', 'Singers per note', 1, 4, 1, v => v],
    ['detune', 'Detune', 0, 30, 1, v => `${v} cents`],
    ['vibDepth', 'Vibrato depth', 0, 30, 1, v => `${v} cents`],
    ['vibRate', 'Vibrato speed', 3, 7, 0.1, v => `${v} Hz`],
    ['attack', 'Fade in', 0.2, 5, 0.1, v => `${v} s`],
    ['release', 'Fade out', 0.5, 6, 0.1, v => `${v} s`],
    ['bright', 'Distance', 500, 8000, 50, v => (v < 1200 ? 'Far' : v < 2500 ? 'Distant' : v < 5000 ? 'Near' : 'Close')],
    ['reverb', 'Reverb', 0, 1.5, 0.05, v => `${Math.round(v * 100)}%`],
    ['width', 'Stereo width', 0, 1, 0.05, v => `${Math.round(v * 100)}%`],
    ['breath', 'Breath (synth only)', 0, 0.2, 0.01, v => `${Math.round(v * 500)}%`],
  ],
};
const choirCfg = () => S.layers.choir.cfg;
const pushChoir = debounce(() => engine.setLayerConfig('choir', { ...choirCfg() }), 120);
function choirChanged() {
  save(); pushChoir();
  const lbl = $('.layer[data-id="choir"] [data-src-label]'); if (lbl) lbl.textContent = CHOIR_SOURCES[choirCfg().source]?.label || '';
  renderChoirNotes();
}
function chStatus(msg, kind = '') { const el = $('#chStatus'); el.textContent = msg; el.className = `small ch-status ${kind}`; }

function sliderRow([key, label, min, max, step, fmt]) {
  const v = choirCfg()[key];
  return `<label class="slider"><span class="lab">${label}</span><input type="range" data-ch="${key}" min="${min}" max="${max}" step="${step}" value="${v}"><output>${esc(fmt(v))}</output></label>`;
}
function renderChoirEditor() {
  const c = choirCfg();
  const midiOpts = sel => Array.from({ length: 37 }, (_, i) => 43 + i).map(m => `<option value="${m}"${m === sel ? ' selected' : ''}>${midiName(m)}</option>`).join('');
  $('#chBody').innerHTML = `
    <section><h4>Voice</h4>
      <div class="sources">${Object.entries(CHOIR_SOURCES).map(([id, s]) => `
        <label class="source${c.source === id ? ' on' : ''}"><input type="radio" name="chsrc" value="${id}"${c.source === id ? ' checked' : ''}>
          <span><b>${esc(s.label)}</b><br><span class="muted small">${esc(s.hint || '')}</span></span></label>`).join('')}</div>
      <div class="custom-box"${c.source === 'custom' ? '' : ' hidden'}>
        <label class="btn sm file-btn"><input type="file" id="chFile" accept="audio/*" hidden>Upload a clip…</label>
        <div class="row"><input id="chUrl" class="text" placeholder="…or paste a link to an audio file" value="${esc(c.url || '')}"><button class="btn sm" id="chUrlLoad">Load</button></div>
        <div class="row"><span class="lab">Its note</span><select id="chRoot">${midiOpts(c.customRoot || 57)}</select><span class="muted small">detected automatically, change if it sings off-key</span></div>
        <p class="muted small">Best: 2–10 seconds of one steady sung “aah” or “ooh”, no music behind it. Uploaded files aren't stored, so you'd import them again next visit. Links are remembered.</p>
      </div>
      <p id="chStatus" class="small ch-status"></p>
      <details class="find"><summary>Where to find more voices</summary><ul>
        <li><a href="https://freesound.org/search/?q=female+vocal+aah&f=license:%22Creative+Commons+0%22" target="_blank" rel="noopener">Freesound, “female vocal aah”, CC0 only</a>. Free, needs a free login. Download, then use <i>Upload a clip</i>.</li>
        <li><a href="https://freesound.org/search/?q=female+voice+aah+sustained&f=license:%22Creative+Commons+0%22" target="_blank" rel="noopener">Freesound, soft sustained vocals</a>. Try 1–2 singers per note for a solo voice.</li>
        <li><a href="https://pixabay.com/sound-effects/search/vocal%20aah/" target="_blank" rel="noopener">Pixabay sound effects, “vocal aah”</a>. Free to use. Download, then upload.</li>
        <li>Your own voice: record a soft “aaah” for 5–10 seconds on your phone and upload it.</li>
      </ul></details>
    </section>
    <section><h4>Notes</h4>
      <div class="row wrap">
        <label class="inline"><span class="lab">Key</span><select id="chKey">${KEYS.map((k2, i) => `<option value="${i}"${i === c.key ? ' selected' : ''}>${k2}</option>`).join('')}</select></label>
        <label class="inline"><span class="lab">Scale</span><select id="chScale">${Object.entries(SCALES).map(([id, sc]) => `<option value="${id}"${id === c.scale ? ' selected' : ''}>${esc(sc.label)}</option>`).join('')}</select></label>
        <label class="inline"><span class="lab">Tuning</span><select id="chTuning"><option value="just"${c.tuning !== 'equal' ? ' selected' : ''}>Pure (matches the drone)</option><option value="equal"${c.tuning === 'equal' ? ' selected' : ''}>Piano (equal)</option></select></label>
      </div>
      <div class="lab">Notes it may sing (tap to switch off)</div>
      <div class="chips" id="chSteps"></div>
      <div class="row wrap">
        <label class="inline"><span class="lab">Lowest</span><select id="chLow">${midiOpts(c.low)}</select></label>
        <label class="inline"><span class="lab">Highest</span><select id="chHigh">${midiOpts(c.high)}</select></label>
        <span class="muted small" id="chRange"></span>
      </div>
      <p class="muted small" id="chKeyNote"></p>
    </section>
    <section><h4>Melody</h4>
      <label class="slider"><span class="lab">Movement</span><input type="range" id="chMove" min="0" max="100" value="${S.layers.choir.param}"><output>${esc(LAYERS.find(l => l.id === 'choir').param.fmt(S.layers.choir.param))}</output></label>
      ${CH_SLIDERS.melody.map(sliderRow).join('')}
    </section>
    <section><h4>Sound</h4>${CH_SLIDERS.sound.map(sliderRow).join('')}</section>`;
  renderChoirNotes();
}
function renderChoirNotes() {
  const c = choirCfg(), sc = SCALES[c.scale] || SCALES.measured, el = $('#chSteps');
  if (!el) return;
  el.innerHTML = sc.steps.map(st => `<button class="chip" data-step="${st}" aria-pressed="${!(c.off || []).includes(st)}">${KEYS[(c.key + st) % 12]}</button>`).join('');
  const n = choirNotes(c);
  $('#chRange').textContent = n.length ? `${n.length} notes: ${n.map(x => midiName(Math.round(69 + 12 * Math.log2(x.f / 440)))).join(' ')}` : 'No notes in this range.';
  $('#chKeyNote').textContent = c.key !== 9 && S.layers.drone.on ? 'Note: the Deep drone is in A, so other keys will clash with it.' : '';
}
function openChoirEditor() {
  renderChoirEditor();
  $('#choirDlg').showModal();
  if (engine.ready && isSampled(choirCfg().source)) preloadChoir(engine.ctx, choirCfg(), (d, n) => chStatus(d < n ? `Loading voices… ${d}/${n}` : `Voices ready (${n} notes)`));
  if (choirCfg().source === 'custom') chStatus(engine.choirVoice ? `Using “${choirCfg().customName || 'your clip'}”` : choirCfg().url ? 'Press Load to fetch your link again.' : 'Upload a clip or paste a link.');
}
$('#chBody').addEventListener('input', e => {
  const t = e.target, c = choirCfg();
  if (t.id === 'chMove') {
    S.layers.choir.param = +t.value; engine.setLayerParam('choir', +t.value);
    t.nextElementSibling.textContent = LAYERS.find(l => l.id === 'choir').param.fmt(+t.value); updateTile('choir'); save(); return;
  }
  const key = t.dataset.ch; if (!key) return;
  c[key] = +t.value;
  if (key === 'phraseMin' && c.phraseMax < c.phraseMin) c.phraseMax = c.phraseMin;
  if (key === 'phraseMax' && c.phraseMin > c.phraseMax) c.phraseMin = c.phraseMax;
  if (key === 'gapMin' && c.gapMax < c.gapMin) c.gapMax = c.gapMin;
  if (key === 'gapMax' && c.gapMin > c.gapMax) c.gapMin = c.gapMax;
  const spec = [...CH_SLIDERS.melody, ...CH_SLIDERS.sound].find(x => x[0] === key);
  t.nextElementSibling.textContent = spec[5](c[key]);
  for (const k2 of ['phraseMin', 'phraseMax', 'gapMin', 'gapMax']) {
    const el = $(`[data-ch="${k2}"]`); if (el && +el.value !== c[k2]) { el.value = c[k2]; el.nextElementSibling.textContent = `${c[k2]} s`; }
  }
  choirChanged();
});
$('#chBody').addEventListener('change', async e => {
  const t = e.target, c = choirCfg();
  if (t.name === 'chsrc') {
    c.source = t.value; choirChanged(); renderChoirEditor();
    if (isSampled(c.source)) { await ensureAudio(); preloadChoir(engine.ctx, c, (d, n) => chStatus(d < n ? `Loading voices… ${d}/${n}` : `Voices ready (${n} notes)`)); }
    else if (c.source === 'custom') chStatus(engine.choirVoice ? `Using “${c.customName || 'your clip'}”` : 'Upload a clip or paste a link.');
    else chStatus('Synthesized voices, nothing to download.');
    return;
  }
  if (t.id === 'chKey') c.key = +t.value;
  else if (t.id === 'chScale') { c.scale = t.value; c.off = []; }
  else if (t.id === 'chTuning') c.tuning = t.value;
  else if (t.id === 'chLow') { c.low = +t.value; if (c.high < c.low) { c.high = c.low; $('#chHigh').value = c.high; } }
  else if (t.id === 'chHigh') { c.high = +t.value; if (c.low > c.high) { c.low = c.high; $('#chLow').value = c.low; } }
  else if (t.id === 'chRoot') { c.customRoot = +t.value; if (engine.choirVoice) engine.choirVoice.root = midiHz(+t.value); }
  else if (t.id === 'chFile') {
    const f = t.files[0]; if (!f) return;
    try { await useChoirClip(await f.arrayBuffer(), f.name.replace(/\.[^.]+$/, '')); c.url = ''; $('#chUrl').value = ''; }
    catch { chStatus("Couldn't read that file as audio.", 'err'); }
    t.value = ''; return;
  } else return;
  choirChanged();
  if (isSampled(c.source) && engine.ready) preloadChoir(engine.ctx, c, (d, n) => chStatus(d < n ? `Loading voices… ${d}/${n}` : `Voices ready (${n} notes)`));
});
$('#chBody').addEventListener('click', async e => {
  const st = e.target.closest('[data-step]');
  if (st) {
    const c = choirCfg(), v = +st.dataset.step; c.off = c.off || [];
    c.off = c.off.includes(v) ? c.off.filter(x => x !== v) : [...c.off, v];
    if (!choirNotes(c).length) { c.off = c.off.filter(x => x !== v); toast('Keep at least one note.'); }
    choirChanged(); return;
  }
  if (e.target.closest('#chUrlLoad')) {
    const url = $('#chUrl').value.trim(); if (!url) return;
    chStatus('Loading…');
    try {
      const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await useChoirClip(await r.arrayBuffer(), decodeURIComponent(new URL(url).pathname.split('/').pop() || 'link'));
      choirCfg().url = url; choirChanged();
    } catch { chStatus("Couldn't load that link. Many sites block direct loading; download the file and use Upload instead.", 'err'); }
  }
});
async function useChoirClip(arrayBuf, name) {
  await ensureAudio();
  const buffer = await engine.ctx.decodeAudioData(arrayBuf);
  const f0 = detectPitch(buffer);
  const c = choirCfg();
  const rootMidi = f0 ? Math.round(69 + 12 * Math.log2(f0 / 440)) : 57;
  engine.choirVoice = { buffer, root: f0 || midiHz(57) };
  c.source = 'custom'; c.customName = name; c.customRoot = rootMidi;
  choirChanged(); renderChoirEditor();
  chStatus(f0 ? `Using “${name}”. Detected note ${midiName(rootMidi)} (${f0.toFixed(0)} Hz).` : `Using “${name}”. Couldn't detect its note; set it below.`, f0 ? '' : 'warn');
}
async function restoreChoirLink() { // remembered link: fetch again on start
  const c = choirCfg();
  if (c.source !== 'custom' || !c.url || engine.choirVoice) return;
  try { const r = await fetch(c.url); if (r.ok) { const b = await engine.ctx.decodeAudioData(await r.arrayBuffer()); engine.choirVoice = { buffer: b, root: c.customRoot ? midiHz(c.customRoot) : detectPitch(b) || midiHz(57) }; } } catch {}
}
$('#chPreview').addEventListener('click', async () => {
  if (!S.layers.choir.on) await toggleLayer('choir');
  else if (!ambPlaying) await startAmbience();
  const c = choirCfg();
  if (isSampled(c.source)) await preloadChoir(engine.ctx, c, (d, n) => chStatus(d < n ? `Loading voices… ${d}/${n}` : `Voices ready (${n} notes)`));
  engine.previewLayer('choir');
});
$('#chReset').addEventListener('click', () => {
  if (!confirm('Reset the voice to the settings that match the reference recording?')) return;
  S.layers.choir.cfg = { ...DEFAULT_CHOIR }; S.layers.choir.param = 40; engine.setLayerParam('choir', 40); updateTile('choir');
  choirChanged(); renderChoirEditor();
});

// ---------------- Favorites & bundles ----------------
const ICON_HEART = '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-9.2-8.6C1.4 8.6 3 5 6.5 5c2 0 3.3 1.1 4 2.3h3c.7-1.2 2-2.3 4-2.3C21 5 22.6 8.6 21.2 11.4 19 15.6 12 20 12 20z"/></svg>';
const isFav = key => !!key && S.favItems.some(f => f.key === key);
const spotifyFav = (kind, d, contextUri) => ({
  key: d.uri, src: 'spotify', kind, uri: d.uri, contextUri,
  title: d.name || d.title, art: imgOf(d) || d.art || '',
  sub: kind === 'track' ? d.artists?.map(a => a.name).join(', ') : kind === 'episode' ? (d.show?.name || 'Podcast episode') : kind === 'show' ? 'Podcast' : kind === 'playlist' ? 'Playlist' : (d.artist || ''),
});
const podFav = it => ({ key: it.url, src: 'pod', kind: 'episode', url: it.url, title: it.title, sub: it.sub, art: it.art, dur: it.dur });

function toggleFav(f) {
  if (!f?.key) return;
  const i = S.favItems.findIndex(x => x.key === f.key);
  if (i >= 0) S.favItems.splice(i, 1); else { S.favItems.unshift(f); toast(`♥ Saved "${f.title}"`); }
  save(); syncHearts(); renderFavItems();
}
function syncHearts() { $$('[data-fav]').forEach(b => b.setAttribute('aria-pressed', isFav(b.dataset.fav))); }
$('#npFav').addEventListener('click', () => {
  const s = spState; if (!s?.uri) return;
  toggleFav(spotifyFav(s.uri.includes(':episode:') ? 'episode' : 'track', { uri: s.uri, name: s.title, art: s.art, artist: s.artist, show: { name: s.artist } }, s.contextUri));
});
$('#lFav').addEventListener('click', () => { const it = items[idx]; if (it?.kind === 'remote') toggleFav(podFav(it)); });

function toggleFavLayer(id) {
  const i = S.favLayers.indexOf(id);
  if (i >= 0) S.favLayers.splice(i, 1); else S.favLayers.push(id);
  save();
  $(`.layer[data-id="${id}"] [data-star]`)?.setAttribute('aria-pressed', S.favLayers.includes(id));
  renderFavLayers();
}

function renderFavLayers() {
  const el = $('#favLayers');
  el.innerHTML = S.favLayers.map(id => {
    const l = LAYERS.find(x => x.id === id); if (!l) return '';
    return `<button class="chip fav-layer" data-layer="${id}" aria-pressed="${S.layers[id].on}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id] || ''}</svg>${esc(l.name)}</button>`;
  }).join('');
  $('#favLayersWrap').hidden = !S.favLayers.length;
  renderFavEmpty();
}
$('#favLayers').addEventListener('click', e => { const c = e.target.closest('[data-layer]'); if (c) toggleLayer(c.dataset.layer); });

function renderFavItems() {
  $('#favItems').innerHTML = S.favItems.map((f, i) => `<li class="item" data-fi="${i}">
    <img src="${esc(f.art || '')}" alt="" loading="lazy">
    <div class="meta"><div class="t" dir="auto">${esc(f.title)}</div><div class="s" dir="auto">${esc(f.src === 'spotify' ? `Spotify · ${f.sub || f.kind}` : `${f.sub || 'Podcast'} · speed control`)}</div></div>
    <button class="icon-btn sm fav-btn" data-unfav title="Remove from favorites" aria-pressed="true">${ICON_HEART}</button>
    <button class="icon-btn sm" data-play title="Play">${ICON_PLAY}</button></li>`).join('');
  $('#favItemsWrap').hidden = !S.favItems.length;
  renderFavEmpty();
}
$('#favItems').addEventListener('click', e => {
  const li = e.target.closest('[data-fi]'); if (!li) return;
  const f = S.favItems[+li.dataset.fi];
  if (e.target.closest('[data-unfav]')) { toggleFav(f); return; }
  playFav(f);
});

async function playFav(f) {
  try {
    await ensureAudio();
    if (f.src === 'spotify') {
      if (!sp.loggedIn) throw new Error('Connect Spotify first (Spotify card).');
      if (!sp.deviceId) await refreshDevices();
      if (!sp.deviceId) throw Object.assign(new Error('No Spotify device.'), { status: 404 });
      if (curEl && !curEl.paused) curEl.pause();
      if (f.kind === 'playlist' || f.kind === 'show') await sp.play({ context_uri: f.uri });
      else if (f.contextUri) await sp.play({ context_uri: f.contextUri, offset: { uri: f.uri } }).catch(() => sp.play({ uris: [f.uri] }));
      else await sp.play({ uris: [f.uri] });
      toast(`Playing on ${deviceName()}`);
    } else {
      if (spState && !spState.paused) await sp.pause().catch(() => {});
      items = [{ kind: 'remote', url: f.url, title: f.title, sub: f.sub, art: f.art, dur: f.dur }];
      await loadItem(0);
    }
  } catch (e) { if (e.status) spErr(e); else toast(e.message, 'err'); }
}

// Bundles: sounds + mix (+ effects, content, timer)
function currentContent() {
  const it = items[idx];
  const podIt = it?.kind === 'remote' ? podFav(it) : null;
  const spIt = spState?.uri ? spotifyFav(spState.uri.includes(':episode:') ? 'episode' : 'track', { uri: spState.uri, name: spState.title, art: spState.art, artist: spState.artist, show: { name: spState.artist } }, spState.contextUri) : null;
  if (localPlaying() && podIt) return podIt;
  if (spState && !spState.paused && spIt) return spIt;
  return podIt || spIt;
}
let pendingContent = null;
function openBundleDialog() {
  const on = Object.entries(S.layers).filter(([, st]) => st.on);
  if (!on.length && !currentContent()) { toast('Turn on some sounds or play something first.'); return; }
  pendingContent = currentContent();
  $('#bundleName').value = `My bundle ${S.bundles.length + 1}`;
  $('#bContentRow').hidden = !pendingContent;
  $('#bInclContent').checked = !!pendingContent;
  if (pendingContent) $('#bContentLabel').textContent = `What's playing: ${pendingContent.title}`;
  $('#bFxLabel').textContent = `Speed & effects (${(S.rate / 100).toFixed(2)}×${S.pitch ? '' : ', slowed pitch'}${S.muffle ? `, muffle ${S.muffle}` : ''}${S.reverb ? `, reverb ${S.reverb}` : ''})`;
  $('#bTimerLabel').textContent = `Start the sleep timer (${fmtMin(S.timerMin)}, ${S.fadeMin} min fade)`;
  $('#bInclTimer').checked = !!timer;
  $('#bundleDlg').showModal();
  $('#bundleName').select();
}
$('#saveBundle').addEventListener('click', openBundleDialog);
$('#bundleDlg').addEventListener('close', () => {
  if ($('#bundleDlg').returnValue !== 'ok') return;
  const layers = {};
  for (const [id, st] of Object.entries(S.layers)) if (st.on && id !== 'custom') layers[id] = st.cfg ? [st.vol, st.param, { ...st.x }, { ...st.cfg }] : [st.vol, st.param, { ...st.x }];
  const bn = {
    name: ($('#bundleName').value.trim() || `My bundle ${S.bundles.length + 1}`).slice(0, 40),
    layers,
    mix: { master: S.master, balance: S.balance, ambVol: S.ambVol, spVol: S.spVol, localVol: S.localVol },
  };
  if ($('#bInclFx').checked) bn.fx = { rate: S.rate, pitch: S.pitch, muffle: S.muffle, reverb: S.reverb, loop: S.loop };
  if ($('#bInclContent').checked && pendingContent) bn.content = pendingContent;
  if ($('#bInclTimer').checked) bn.timer = { min: S.timerMin, fade: S.fadeMin };
  S.bundles.push(bn); save(); renderBundles();
  toast(`♥ Saved bundle "${bn.name}"`);
});

const bundleSummary = bn => {
  const names = Object.keys(bn.layers || {}).map(id => LAYERS.find(l => l.id === id)?.name).filter(Boolean);
  const bits = [names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '')];
  if (bn.content) bits.push(bn.content.title);
  if (bn.fx && bn.fx.rate !== 100) bits.push(`${(bn.fx.rate / 100).toFixed(2)}×`);
  if (bn.timer) bits.push(`☾ ${fmtMin(bn.timer.min)}`);
  return bits.filter(Boolean).join(' · ');
};
function renderBundles() {
  $('#bundles').innerHTML = S.bundles.map((bn, i) => `<div class="bundle" data-bi="${i}">
    <button class="bundle-play" data-restore><span class="bundle-name" dir="auto">${esc(bn.name)}</span><span class="bundle-sub" dir="auto">${esc(bundleSummary(bn))}</span></button>
    <button class="x" data-del aria-label="Delete bundle ${esc(bn.name)}">×</button></div>`).join('');
  $('#bundlesWrap').hidden = !S.bundles.length;
  renderFavEmpty();
}
$('#bundles').addEventListener('click', async e => {
  const el = e.target.closest('[data-bi]'); if (!el) return;
  const i = +el.dataset.bi;
  if (e.target.closest('[data-del]')) {
    if (confirm(`Delete bundle "${S.bundles[i].name}"?`)) { S.bundles.splice(i, 1); save(); renderBundles(); }
    return;
  }
  await restoreBundle(S.bundles[i]);
});

function setRange(id, v, fmt = x => x) {
  const el = $('#' + id); el.value = v;
  const out = el.parentElement.querySelector('output'); if (out) out.textContent = fmt(v);
}
async function restoreBundle(bn) {
  const m = bn.mix || {};
  for (const k of ['master', 'spVol', 'localVol']) if (m[k] != null) { S[k] = m[k]; setRange(k, m[k]); }
  await applyPreset({ layers: bn.layers || {}, balance: m.balance, ambVol: m.ambVol });
  if (bn.fx) {
    Object.assign(S, bn.fx);
    setRange('rate', S.rate, v => `${(v / 100).toFixed(2)}×`); setRange('muffle', S.muffle); setRange('reverb', S.reverb);
    $('#pitch').checked = S.pitch; $('#loopOne').checked = S.loop;
    applyRate(); renderRateChips(); chain?.setMuffle(S.muffle / 100); chain?.setReverb(S.reverb / 100);
  }
  applyMix(); save();
  if (bn.content) await playFav(bn.content);
  if (bn.timer) {
    S.timerMin = bn.timer.min; S.fadeMin = bn.timer.fade; save();
    renderChips($('#timerChips'), TIMER_OPTS, 'timerMin', fmtMin);
    renderChips($('#fadeChips'), FADE_OPTS, 'fadeMin', v => `${v} min`);
    startTimer();
  }
  toast(`Restored "${bn.name}"`);
}

function renderFavEmpty() {
  $('#favEmpty').hidden = !!(S.bundles.length || S.favItems.length || S.favLayers.length);
}
function renderFavorites() { renderBundles(); renderFavLayers(); renderFavItems(); }

// ---------------- Boot ----------------
renderLayers(); renderPresets(); renderTimer(); renderPlayState(); renderFavorites();
shows = S.shows; renderShows(shows, shows.length ? 'Recent' : '');
setFxAvailable(true);
initSpotify();
setInterval(() => { tickTimer(); renderSpProgress(); }, 1000);
window.addEventListener('pagehide', () => savePos());
