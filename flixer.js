// Flixer for Nuvio, converted from FlixerProvider.kt
const BASES = ['https://vidrock.net', 'https://vidrock.ru'];
const KEY_HEX = '7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f';
const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

function toBytes(b64url) {
  let text = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (text.length % 4) text += '=';
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function decrypt(value) {
  const keyBytes = new Uint8Array(KEY_HEX.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
  const data = toBytes(value);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
  return new TextDecoder().decode(plain);
}

const isFile = url => /\.(mp4|mkv|webm)$/i.test(url.split('?')[0]);

// Same order as the Kotlin source: blank name first (what the servers want).
const HEADER_SETS = [
  { 'User-Agent': ' ' },
  { 'User-Agent': UA },
  { 'User-Agent': UA, Referer: BASES[0] + '/', Origin: BASES[0] }
];

// Nuvio shows "name", so put server, language and quality there.
function link(server, url, height, headers, audio) {
  const quality = height ? height + 'p' : 'Unknown quality';
  const label = [server, audio || 'Unknown language', quality].join(' · ');
  return {
    name: label,
    title: label,
    url: url,
    quality: height ? height + 'p' : 'Auto',
    headers: headers || HEADER_SETS[0]
  };
}

// Reads the best resolution and the audio track names from a playlist.
function playlistInfo(text, language) {
  const heights = (text.match(/RESOLUTION=\d+x\d+/g) || []).map(x => Number(x.split('x')[1]));
  const tracks = text.split('\n')
    .filter(line => line.includes('TYPE=AUDIO'))
    .map(line => (line.match(/NAME="([^"]+)"/) || [])[1])
    .filter(Boolean);
  return {
    height: heights.length ? Math.max.apply(null, heights) : 0,
    audio: Array.from(new Set(tracks)).join('/') || language
  };
}

// Notes about what went wrong, shown as a DEBUG entry when nothing is found.
async function serverLinks(server, encrypted, language, notes) {
  try {
    const url = await decrypt(encrypted);
    if (!url) { notes.push(server + ': empty'); return []; }
    if (isFile(url)) return [link(server, url, 0, null, language)];
    for (const headers of HEADER_SETS) {
      const response = await fetch(url, { headers: headers });
      if (!response.ok) { notes.push(server + ': ' + response.status); continue; }
      const text = (await response.text()).trim();
      if (text.startsWith('[')) {
        return JSON.parse(text).filter(x => x.url).map(x => link(server, x.url, x.resolution, headers, language));
      }
      if (text.startsWith('#EXTM3U')) {
        const info = playlistInfo(text, language);
        return [link(server, url, info.height, headers, info.audio)];
      }
    }
    return [];
  } catch (e) {
    notes.push(server + ': ' + e.message);
    return [];
  }
}

function debugEntry(notes) {
  const text = 'DEBUG ' + (notes.join(' | ') || 'no servers listed');
  return [{ name: text, title: text, url: 'https://example.com/debug.m3u8', quality: 'Auto' }];
}

// The site needs the TMDB number, but Nuvio can pass an IMDb id (tt...).
const TMDB_KEY = '8476a7ab80ad76f0936744df0430e67c'; // same key as your Vidora source

async function toTmdbId(id, isMovie) {
  if (!String(id).startsWith('tt')) return id;
  const response = await fetch('https://api.themoviedb.org/3/find/' + id +
    '?external_source=imdb_id&api_key=' + TMDB_KEY);
  const data = JSON.parse(await response.text());
  const match = (isMovie ? data.movie_results : data.tv_results) || [];
  if (!match.length) throw new Error('no TMDB match for ' + id);
  return match[0].id;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  const notes = [];
  const isMovie = mediaType === 'movie';
  let id;
  try {
    id = await toTmdbId(tmdbId, isMovie);
  } catch (e) {
    return debugEntry(['ID lookup: ' + e.message]);
  }
  const path = isMovie
    ? 'movie/' + id
    : 'tv/' + id + '/' + (season || 1) + '/' + (episode || 1);
  for (const base of BASES) {
    try {
      const response = await fetch(base + '/api/' + path, {
        headers: { 'User-Agent': UA, Referer: base + '/', Origin: base, Accept: 'application/json, text/plain, */*' }
      });
      const body = (await response.text()).trim();
      if (!body.startsWith('{')) {
        notes.push(base + ' ' + response.status + ' ' + body.slice(0, 40));
        continue;
      }
      const servers = JSON.parse(body);
      const lists = await Promise.all(Object.keys(servers)
        .filter(name => servers[name] && servers[name].url)
        .map(name => serverLinks(name, servers[name].url, servers[name].language, notes)));
      const found = [].concat(...lists);
      if (!found.length) notes.push(path + ' -> ' + body.slice(0, 160));
      return found.length ? found : debugEntry(notes);
    } catch (e) {
      notes.push(base + ': ' + e.message);
    }
  }
  return debugEntry(notes);
}

module.exports = { getStreams };
