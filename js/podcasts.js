// Podcast lookup via the public Apple Podcasts directory (iTunes Search API, JSONP — no key, no CORS issues).

function jsonp(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const cb = `__sm_${Math.random().toString(36).slice(2)}`;
    const s = document.createElement('script');
    const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
    const t = setTimeout(() => { done(); reject(new Error('Podcast directory timed out.')); }, timeout);
    window[cb] = data => { done(); resolve(data); };
    s.onerror = () => { done(); reject(new Error('Could not reach the podcast directory.')); };
    s.src = `${url}${url.includes('?') ? '&' : '?'}callback=${cb}`;
    document.head.append(s);
  });
}

const hasHebrew = s => /[֐-׿]/.test(s);
const regionFromLocale = () => (navigator.language.split('-')[1] || '').toUpperCase();

function countriesFor(q) {
  const set = new Set();
  if (hasHebrew(q) || navigator.language.startsWith('he')) set.add('IL');
  const r = regionFromLocale(); if (r) set.add(r);
  set.add('US');
  return [...set].slice(0, 2);
}

export async function searchPodcasts(q) {
  const out = new Map();
  const runs = countriesFor(q).map(country =>
    jsonp(`https://itunes.apple.com/search?${new URLSearchParams({ media: 'podcast', entity: 'podcast', term: q, limit: '15', country })}`)
      .then(j => (j.results || []).forEach(r => {
        if (!out.has(r.collectionId)) out.set(r.collectionId, {
          id: r.collectionId, name: r.collectionName, artist: r.artistName,
          art: r.artworkUrl600 || r.artworkUrl100, feed: r.feedUrl, country,
        });
      }))
      .catch(() => {}));
  await Promise.all(runs);
  if (!out.size && runs.length) {
    // distinguish "nothing found" from "directory unreachable"
    await jsonp('https://itunes.apple.com/search?media=podcast&term=sleep&limit=1');
  }
  return [...out.values()];
}

export async function episodesFor(show) {
  const j = await jsonp(`https://itunes.apple.com/lookup?${new URLSearchParams({
    id: show.id, entity: 'podcastEpisode', limit: '200', country: show.country || 'US',
  })}`);
  const eps = (j.results || [])
    .filter(r => r.wrapperType === 'podcastEpisode' && r.episodeUrl)
    .map(r => ({ url: r.episodeUrl, title: r.trackName, date: r.releaseDate, dur: r.trackTimeMillis, art: r.artworkUrl600 || r.artworkUrl160 }))
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  if (eps.length) return eps;
  if (show.feed) { try { return (await parseFeed(show.feed)).episodes; } catch {} }
  throw new Error('No playable episodes listed for this show.');
}

async function parseFeed(url) {
  let r;
  try { r = await fetch(url); } catch { throw new Error("That feed doesn't let browsers read it. Search for the show by name instead."); }
  if (!r.ok) throw new Error(`Feed returned ${r.status}.`);
  const ct = r.headers.get('content-type') || '';
  if (ct.startsWith('audio/')) return { type: 'audio', url, title: decodeURIComponent(url.split('/').pop().split('?')[0]) };
  const xml = new DOMParser().parseFromString(await r.text(), 'text/xml');
  const ch = xml.querySelector('channel');
  if (!ch) throw new Error("That link isn't a podcast feed or audio file.");
  const txt = (el, sel) => el.querySelector(sel)?.textContent?.trim() || '';
  const art = ch.querySelector('image url')?.textContent || [...ch.children].find(n => n.localName === 'image' && n.getAttribute('href'))?.getAttribute('href') || '';
  const episodes = [...ch.querySelectorAll('item')].map(it => {
    const enc = it.querySelector('enclosure');
    const durTxt = [...it.children].find(n => n.localName === 'duration')?.textContent || '';
    const parts = durTxt.split(':').map(Number);
    const secs = parts.length > 1 ? parts.reduce((a, b) => a * 60 + b, 0) : Number(durTxt) || 0;
    return { url: enc?.getAttribute('url'), title: txt(it, 'title'), date: txt(it, 'pubDate'), dur: secs * 1000 };
  }).filter(e => e.url);
  return { type: 'feed', title: txt(ch, 'title'), author: '', art, episodes };
}

export async function resolveUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error("That doesn't look like a link."); }
  if (/\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i.test(u.pathname)) {
    return { type: 'audio', url: u.href, title: decodeURIComponent(u.pathname.split('/').pop()) };
  }
  try { return await parseFeed(u.href); }
  catch (e) {
    if (!/rss|feed|xml/i.test(u.href)) return { type: 'audio', url: u.href, title: u.hostname };
    throw e;
  }
}
