// Sleep Mix — Spotify client: PKCE auth (no server), Web API, and Web Playback SDK.

const ACC = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = [
  'streaming', 'user-read-email', 'user-read-private',
  'user-read-playback-state', 'user-modify-playback-state',
  'playlist-read-private', 'playlist-read-collaborative', 'user-library-read',
].join(' ');
const LS = {
  cid: 'sleepmix.sp.clientId', tok: 'sleepmix.sp.token', ver: 'sleepmix.sp.verifier',
  st: 'sleepmix.sp.state', target: 'sleepmix.sp.target',
};

// Client IDs are public (they appear in every login URL); the client *secret* is never used here.
const DEFAULT_CLIENT_ID = '5410659d4a224b8a90af653d5f2f0779';

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randStr = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a).slice(0, n); };

let sdkPromise = null;
function loadSdk() {
  if (window.Spotify?.Player) return Promise.resolve();
  sdkPromise ||= new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = resolve;
    const s = document.createElement('script');
    s.src = 'https://sdk.scdn.co/spotify-player.js';
    s.onerror = () => reject(new Error('Could not load the Spotify player script.'));
    document.head.appendChild(s);
  });
  return sdkPromise;
}

const normApi = j => (!j || !j.item ? null : {
  uri: j.item.uri, contextUri: j.context?.uri,
  title: j.item.name,
  artist: j.item.artists?.map(a => a.name).join(', ') || j.item.show?.name || '',
  art: j.item.album?.images?.[0]?.url || j.item.images?.[0]?.url || '',
  paused: !j.is_playing, pos: j.progress_ms || 0, dur: j.item.duration_ms || 0,
  device: j.device?.name || '', deviceId: j.device?.id, shuffle: j.shuffle_state, repeat: j.repeat_state,
  at: Date.now(),
});
const normSdk = s => {
  if (!s?.track_window?.current_track) return null;
  const t = s.track_window.current_track;
  return {
    uri: t.uri, contextUri: s.context?.uri || undefined,
    title: t.name, artist: t.artists.map(a => a.name).join(', '), art: t.album?.images?.[0]?.url || '',
    paused: s.paused, pos: s.position, dur: s.duration, device: 'This browser', deviceId: 'sdk',
    shuffle: s.shuffle, repeat: ['off', 'context', 'track'][s.repeat_mode] || 'off', at: Date.now(),
  };
};

export class SpotifyClient extends EventTarget {
  constructor() {
    super();
    try { this.tok = JSON.parse(localStorage.getItem(LS.tok) || 'null'); } catch { this.tok = null; }
    this.player = null;
    this.sdkDeviceId = null;
    this.target = localStorage.getItem(LS.target) || '';
    this.targetExplicit = !!this.target;
    this.vol = { sent: null, want: null, timer: null };
    this.volBlocked = false;
  }

  get clientId() { return localStorage.getItem(LS.cid) || DEFAULT_CLIENT_ID; }
  set clientId(v) { localStorage.setItem(LS.cid, v.trim()); }
  get redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  get loggedIn() { return !!this.tok?.access_token; }
  get deviceId() { return this.target === 'sdk' ? this.sdkDeviceId : this.target || null; }
  setTarget(id, explicit = false) {
    this.target = id; this.vol.sent = null; this.volBlocked = false;
    if (explicit) { this.targetExplicit = true; localStorage.setItem(LS.target, id); }
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // ---------- Auth (Authorization Code + PKCE) ----------
  async login() {
    if (!this.clientId) throw new Error('Paste your Spotify Client ID first.');
    const verifier = randStr(64);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const state = randStr(16);
    localStorage.setItem(LS.ver, verifier);
    localStorage.setItem(LS.st, state);
    const q = new URLSearchParams({
      client_id: this.clientId, response_type: 'code', redirect_uri: this.redirectUri,
      code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES, state,
    });
    location.assign(`${ACC}/authorize?${q}`);
  }

  async handleRedirect() {
    const p = new URLSearchParams(location.search);
    const code = p.get('code'), err = p.get('error');
    if (!code && !err) return false;
    history.replaceState(null, '', this.redirectUri);
    if (err) throw new Error(`Spotify login was not completed (${err}).`);
    if (p.get('state') !== localStorage.getItem(LS.st)) throw new Error('Login check failed — please connect again.');
    await this._tokenReq({
      grant_type: 'authorization_code', code, redirect_uri: this.redirectUri,
      client_id: this.clientId, code_verifier: localStorage.getItem(LS.ver) || '',
    });
    localStorage.removeItem(LS.ver); localStorage.removeItem(LS.st);
    return true;
  }

  async _tokenReq(params) {
    const r = await fetch(`${ACC}/api/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || `Token request failed (${r.status})`);
    this.tok = {
      access_token: j.access_token,
      refresh_token: j.refresh_token || this.tok?.refresh_token,
      expires_at: Date.now() + (j.expires_in - 60) * 1000,
    };
    localStorage.setItem(LS.tok, JSON.stringify(this.tok));
  }

  async token() {
    if (!this.tok) throw new Error('Not connected to Spotify.');
    if (Date.now() >= this.tok.expires_at) {
      this._refreshing ||= this._tokenReq({
        grant_type: 'refresh_token', refresh_token: this.tok.refresh_token, client_id: this.clientId,
      }).finally(() => { this._refreshing = null; });
      try { await this._refreshing; } catch (e) { this.logout(); throw e; }
    }
    return this.tok.access_token;
  }

  logout() {
    localStorage.removeItem(LS.tok);
    this.tok = null;
    try { this.player?.disconnect(); } catch {}
    this.player = null; this.sdkDeviceId = null;
    this.emit('auth');
  }

  async api(method, path, body, retry = true) {
    const t = await this.token();
    const r = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401 && retry) { this.tok.expires_at = 0; return this.api(method, path, body, false); }
    if (r.status === 204 || r.status === 202) return null;
    const txt = await r.text();
    let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
    if (!r.ok) {
      const e = new Error(j?.error?.message || `Spotify error ${r.status}`);
      e.status = r.status; e.reason = j?.error?.reason;
      throw e;
    }
    return j;
  }

  // ---------- In-browser player ----------
  async initPlayer() {
    if (this.player) return;
    await loadSdk();
    const player = new window.Spotify.Player({
      name: 'Sleep Mix',
      getOAuthToken: cb => { this.token().then(cb).catch(() => {}); },
      volume: 0.5,
    });
    player.addListener('ready', ({ device_id }) => {
      this.sdkDeviceId = device_id;
      if (!this.targetExplicit) this.setTarget('sdk');
      this.emit('devices');
    });
    player.addListener('not_ready', () => { this.sdkDeviceId = null; this.emit('devices'); });
    player.addListener('initialization_error', ({ message }) =>
      this.emit('sdkerror', `This browser can't play Spotify directly (${message}). Choose another device under "Play on".`));
    player.addListener('authentication_error', ({ message }) => this.emit('sdkerror', `Spotify auth: ${message}`));
    player.addListener('account_error', () => this.emit('sdkerror', 'Spotify Premium is required for playback control.'));
    player.addListener('playback_error', ({ message }) => this.emit('sdkerror', message));
    player.addListener('player_state_changed', s => { if (this.target === 'sdk') this.emit('state', normSdk(s)); });
    this.player = player;
    const ok = await player.connect();
    if (!ok) this.emit('sdkerror', 'Could not start the in-browser Spotify player.');
  }

  // ---------- Playback ----------
  q(extra = '') {
    const id = this.deviceId;
    const parts = [id ? `device_id=${encodeURIComponent(id)}` : '', extra].filter(Boolean);
    return parts.length ? `?${parts.join('&')}` : '';
  }
  devices() { return this.api('GET', '/me/player/devices').then(j => j?.devices || []); }
  async transfer(play) {
    if (!this.deviceId) return;
    await this.api('PUT', '/me/player', { device_ids: [this.deviceId], play: !!play });
  }
  async play(body) {
    if (this.target === 'sdk') await this.player?.activateElement?.();
    await this.api('PUT', `/me/player/play${this.q()}`, body);
    this.vol.sent = null; this.flushVolume();
    setTimeout(() => this.refresh(), 900);
  }
  async pause() { await this.api('PUT', `/me/player/pause${this.q()}`).catch(() => {}); setTimeout(() => this.refresh(), 500); }
  async resume() { return this.play(); }
  async next() { await this.api('POST', `/me/player/next${this.q()}`); setTimeout(() => this.refresh(), 700); }
  async prev() { await this.api('POST', `/me/player/previous${this.q()}`); setTimeout(() => this.refresh(), 700); }
  shuffle(on) { return this.api('PUT', `/me/player/shuffle${this.q(`state=${on}`)}`); }
  repeat(mode) { return this.api('PUT', `/me/player/repeat${this.q(`state=${mode}`)}`); }

  async refresh() {
    if (!this.loggedIn) return null;
    try {
      const s = normApi(await this.api('GET', '/me/player'));
      if (s && this.sdkDeviceId && s.deviceId === this.sdkDeviceId) { s.device = 'This browser'; s.deviceId = 'sdk'; }
      this.emit('state', s);
      return s;
    } catch { return null; }
  }

  // Volume is debounced and de-duplicated: the sleep-timer fade calls this every second.
  setVolume(pct) {
    pct = Math.max(0, Math.min(100, Math.round(pct)));
    this.vol.want = pct;
    clearTimeout(this.vol.timer);
    this.vol.timer = setTimeout(() => this.flushVolume(), this.target === 'sdk' ? 60 : 350);
  }
  async flushVolume() {
    const pct = this.vol.want;
    if (pct == null || pct === this.vol.sent) return;
    this.vol.sent = pct;
    try {
      if (this.target === 'sdk' && this.player) await this.player.setVolume(pct / 100);
      else if (this.deviceId && !this.volBlocked) await this.api('PUT', `/me/player/volume${this.q(`volume_percent=${pct}`)}`);
    } catch (e) {
      if (e.status === 403) { this.volBlocked = true; this.emit('volblocked'); }
      else this.vol.sent = null;
    }
  }

  // ---------- Library ----------
  search(q) {
    return this.api('GET', `/search?${new URLSearchParams({ q, type: 'track,episode,show,playlist', limit: '10', market: 'from_token' })}`);
  }
  async playlistItems(id) {
    // Newer API path first, older one as fallback.
    let j;
    try { j = await this.api('GET', `/playlists/${id}/items?limit=100&market=from_token`); }
    catch (e) { if (e.status !== 404 && e.status !== 400) throw e; j = await this.api('GET', `/playlists/${id}/tracks?limit=100&market=from_token`); }
    return (j?.items || []).map(i => i.item || i.track).filter(t => t && t.uri && !t.uri.startsWith('spotify:local'));
  }
  showEpisodes(id) {
    return this.api('GET', `/shows/${id}/episodes?limit=50&market=from_token`).then(j => (j?.items || []).filter(Boolean));
  }
  myShows() { return this.api('GET', '/me/shows?limit=50').then(j => (j?.items || []).map(i => i.show).filter(Boolean)); }
  myPlaylists() { return this.api('GET', '/me/playlists?limit=50').then(j => (j?.items || []).filter(Boolean)); }
  liked() { return this.api('GET', '/me/tracks?limit=50').then(j => (j?.items || []).map(i => i.track).filter(Boolean)); }
}
