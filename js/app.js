import { Engine, LAYERS, createMusicChain } from './ambience.js';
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
  layers: {}, userPresets: [], queue: [], shows: [],
};
let S;
try { S = { ...DEF, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { S = { ...DEF }; }
for (const l of LAYERS) S.layers[l.id] = { on: false, vol: l.vol ?? 50, param: l.param?.def ?? 50, ...(S.layers[l.id] || {}) };
if (S.layers.custom) S.layers.custom.on = false; // custom file isn't persisted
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
      <button class="layer-toggle" aria-pressed="${st.on}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[l.id] || ''}</svg>
        <span class="name">${esc(l.name)}</span>
        ${l.hint ? `<span class="hint">${esc(l.hint)}</span>` : ''}
        ${l.custom ? `<span class="hint" data-custom-name>${engine.customBuffer ? 'Loaded' : 'Pick a file'}</span>` : ''}
      </button>
      <label class="mini"><span>Volume</span><input type="range" min="0" max="100" value="${st.vol}" data-k="vol"><output>${st.vol}</output></label>
      ${l.param ? `<label class="mini"><span>${esc(l.param.label)}</span><input type="range" min="0" max="100" value="${st.param}" data-k="param"><output>${esc(l.param.fmt ? l.param.fmt(st.param) : st.param)}</output></label>` : ''}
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
}

$('#layers').addEventListener('click', async e => {
  const btn = e.target.closest('.layer-toggle'); if (!btn) return;
  const id = btn.closest('.layer').dataset.id, def = LAYERS.find(l => l.id === id), st = S.layers[id];
  if (def.custom && !engine.customBuffer) { $('#customFile').click(); return; }
  st.on = !st.on; save(); updateTile(id);
  if (st.on) {
    if (!ambPlaying) await startAmbience(); else engine.startLayer(def, st.vol, st.param);
  } else engine.stopLayer(id);
  renderPlayState();
});
$('#layers').addEventListener('input', e => {
  const inp = e.target.closest('input[data-k]'); if (!inp) return;
  const id = inp.closest('.layer').dataset.id, def = LAYERS.find(l => l.id === id), k = inp.dataset.k, v = +inp.value;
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
  ambPlaying = true;
  for (const l of LAYERS) { const st = S.layers[l.id]; if (st.on && (!l.custom || engine.customBuffer)) engine.startLayer(l, st.vol, st.param); }
  renderPlayState();
}
function stopAmbience() { ambPlaying = false; engine.stopAll(); renderPlayState(); }

// ---------------- Presets ----------------
const PRESETS = [
  { name: 'Sound bath', layers: { bowls: [60, 40], crystal: [45, 35], gong: [40, 30], chimes: [25, 30], drone: [30, 30] } },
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
    S.userPresets.map((p, i) => chip(p, i, true)).join('') +
    `<button class="preset add" id="savePreset">+ Save current</button>`;
}
async function applyPreset(p) {
  for (const l of LAYERS) {
    const st = S.layers[l.id], want = p.layers[l.id];
    const wasOn = st.on;
    if (want) { st.on = !(l.custom && !engine.customBuffer); st.vol = want[0]; st.param = want[1]; } else st.on = false;
    if (ambPlaying) {
      if (wasOn && !st.on) engine.stopLayer(l.id);
      else if (!wasOn && st.on) engine.startLayer(l, st.vol, st.param);
      else if (st.on) { engine.setLayerVol(l.id, st.vol); engine.setLayerParam(l.id, st.param); }
    }
    updateTile(l.id);
  }
  if (p.balance != null) { S.balance = p.balance; $('#balance').value = p.balance; showBalance(); }
  if (p.ambVol != null) { S.ambVol = p.ambVol; $('#ambVol').value = p.ambVol; $('#ambVol').nextElementSibling.textContent = p.ambVol; }
  applyMix(); save();
  if (!ambPlaying) await startAmbience();
  renderPlayState();
}
$('#presets').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) { S.userPresets.splice(+del.dataset.del, 1); save(); renderPresets(); return; }
  if (e.target.closest('#savePreset')) {
    const layers = {};
    for (const [id, st] of Object.entries(S.layers)) if (st.on) layers[id] = [st.vol, st.param];
    if (!Object.keys(layers).length) { toast('Turn on a few sounds first.'); return; }
    const name = prompt('Name this mix', `My mix ${S.userPresets.length + 1}`);
    if (!name) return;
    S.userPresets.push({ name: name.slice(0, 40), layers, balance: S.balance, ambVol: S.ambVol });
    save(); renderPresets(); return;
  }
  const b = e.target.closest('[data-preset]'); if (!b) return;
  const k = b.dataset.preset;
  applyPreset(k[0] === 'u' ? S.userPresets[+k.slice(1)] : PRESETS[+k.slice(1)]);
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

async function refreshDevices() {
  if (!sp.loggedIn) return;
  let list = [];
  try { list = await sp.devices(); } catch (e) { setDiag('devices', false, e.message); }
  if (sp.sdkDeviceId) setDiag('player', true, 'Ready. Music can play in this tab.');
  const n = list.filter(d => d.id !== sp.sdkDeviceId).length;
  setDiag('devices', n > 0 || !!sp.sdkDeviceId, n ? `${n} other device${n > 1 ? 's' : ''} found` : sp.sdkDeviceId ? 'Only this browser. Open the Spotify app on your phone to control it from here.' : 'None found. Open the Spotify app on this phone or computer, play anything for a second, then press ↻.');
  const opts = [];
  if (sp.sdkDeviceId) opts.push({ id: 'sdk', name: 'This browser' });
  for (const d of list) {
    if (d.id === sp.sdkDeviceId || !d.id) continue;
    opts.push({ id: d.id, name: `${d.name} (${d.type.toLowerCase()})${d.is_active ? ' · active' : ''}` });
  }
  const sel = $('#spDevice');
  if (!opts.length) { sel.innerHTML = '<option value="">No devices. Open Spotify somewhere.</option>'; return; }
  sel.innerHTML = opts.map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
  if (!opts.some(o => o.id === sp.target)) {
    const active = list.find(d => d.is_active && d.id !== sp.sdkDeviceId);
    sp.setTarget(active ? active.id : sp.sdkDeviceId ? 'sdk' : opts[0].id);
  }
  sel.value = sp.target;
}
$('#spDevice').addEventListener('change', async e => {
  sp.setTarget(e.target.value);
  try { if (spState) await sp.transfer(!spState.paused); applySpotifyVol(); setTimeout(() => sp.refresh(), 1200); }
  catch (err) { toast(err.message, 'err'); }
});
$('#spDevRefresh').addEventListener('click', refreshDevices);

function renderNowPlaying() {
  const s = spState;
  $('#npTitle').textContent = s?.title || 'Nothing playing';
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

const trackRow = (t, i, list) => `<li class="item" data-i="${i}" data-list="${list}">
  <img src="${esc(t.album?.images?.at(-1)?.url || '')}" alt="" loading="lazy">
  <div class="meta"><div class="t" dir="auto">${esc(t.name)}</div><div class="s" dir="auto">${esc(t.artists?.map(a => a.name).join(', '))}</div></div>
  ${list !== 'queue' ? `<button class="icon-btn sm" data-add title="Add to sleep queue"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>` : `<button class="icon-btn sm" data-rm title="Remove"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`}
  <button class="icon-btn sm" data-play title="Play"><svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg></button>
</li>`;
const ctxRow = (p, i, list, sub) => `<li class="item" data-i="${i}" data-list="${list}">
  <img src="${esc(p.images?.at(-1)?.url || p.images?.[0]?.url || '')}" alt="" loading="lazy">
  <div class="meta"><div class="t" dir="auto">${esc(p.name)}</div><div class="s">${esc(sub)}</div></div>
  <button class="icon-btn sm" data-play title="Play"><svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg></button>
</li>`;

let results = { tracks: [], playlists: [] }, library = [], liked = null;
const doSearch = debounce(async q => {
  if (!q.trim()) { $('#spResults').innerHTML = ''; return; }
  try {
    const j = await sp.search(q);
    results.tracks = (j.tracks?.items || []).filter(Boolean);
    results.playlists = (j.playlists?.items || []).filter(Boolean);
    $('#spResults').innerHTML =
      results.tracks.map((t, i) => trackRow(t, i, 'tracks')).join('') +
      (results.playlists.length ? '<li class="sep">Playlists</li>' : '') +
      results.playlists.map((p, i) => ctxRow(p, i, 'playlists', `Playlist · ${p.owner?.display_name || ''}`)).join('');
  } catch (e) { toast(e.message, 'err'); }
}, 400);
$('#spSearch').addEventListener('input', e => doSearch(e.target.value));

async function loadLibrary() {
  if (library.length) return;
  $('#spLibrary').innerHTML = '<li class="muted small">Loading…</li>';
  try {
    library = await sp.myPlaylists();
    $('#spLibrary').innerHTML =
      `<li class="item" data-list="liked" data-i="0"><div class="liked-art">♥</div><div class="meta"><div class="t">Liked songs</div><div class="s">Your latest 50</div></div><button class="icon-btn sm" data-play title="Play"><svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg></button></li>` +
      library.map((p, i) => ctxRow(p, i, 'library', `${p.tracks?.total ?? p.items?.total ?? ''} tracks`)).join('');
  } catch (e) { $('#spLibrary').innerHTML = `<li class="muted small">${esc(e.message)}</li>`; }
}

function renderQueue() {
  $('#spQueue').innerHTML = S.queue.map((t, i) => trackRow(t, i, 'queue')).join('');
  $('#queueEmpty').hidden = S.queue.length > 0;
  $('#queueCount').textContent = S.queue.length || '';
}
const slimTrack = t => ({ uri: t.uri, name: t.name, artists: t.artists?.map(a => ({ name: a.name })), album: { images: t.album?.images?.slice(-1) } });

document.addEventListener('click', async e => {
  const row = e.target.closest('.item[data-list]'); if (!row || !row.closest('.spotify')) return;
  const list = row.dataset.list, i = +row.dataset.i;
  try {
    if (e.target.closest('[data-add]')) {
      S.queue.push(slimTrack(results.tracks[i])); save(); renderQueue(); toast('Added to sleep queue'); return;
    }
    if (e.target.closest('[data-rm]')) { S.queue.splice(i, 1); save(); renderQueue(); return; }
    if (!e.target.closest('[data-play]') && !e.target.closest('.meta')) return;
    await ensureAudio();
    if (list === 'tracks') await sp.play({ uris: results.tracks.map(t => t.uri), offset: { position: i } });
    else if (list === 'queue') await sp.play({ uris: S.queue.map(t => t.uri), offset: { position: i } });
    else if (list === 'playlists') await sp.play({ context_uri: results.playlists[i].uri });
    else if (list === 'library') await sp.play({ context_uri: library[i].uri });
    else if (list === 'liked') { liked ||= await sp.liked(); await sp.play({ uris: liked.map(t => t.uri) }); }
    if (!ambPlaying && Object.values(S.layers).some(s => s.on)) startAmbience();
    setDiag('last', true, 'Playing');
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
      <button class="icon-btn sm" data-play title="Play"><svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg></button></li>`;
  }).join('') || '<li class="muted small">No episodes found.</li>';
  renderItemLists();
}
$('#podEpisodes').addEventListener('click', e => {
  const li = e.target.closest('[data-ei]'); if (!li) return;
  items = epItems; loadItem(+li.dataset.ei);
});
$('#podBack').addEventListener('click', () => { if (shows.length) renderShows(shows); else renderShows(S.shows, 'Recent'); });

// ---------------- Boot ----------------
renderLayers(); renderPresets(); renderTimer(); renderPlayState();
shows = S.shows; renderShows(shows, shows.length ? 'Recent' : '');
setFxAvailable(true);
initSpotify();
setInterval(() => { tickTimer(); renderSpProgress(); }, 1000);
window.addEventListener('pagehide', () => savePos());
