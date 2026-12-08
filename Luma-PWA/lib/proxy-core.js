'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const zlib = require('zlib');
const { URL } = require('url');

const DEFAULT_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAX_PAGE_BYTES = 8_000_000;

// In-memory per-host cookie jar (for multi-request Inertia/site sessions)
const cookieJar = new Map();

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  const ipType = net.isIP(h);
  if (ipType === 4) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  } else if (ipType === 6) {
    if (h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

function parseSafeHttps(raw, base) {
  try {
    const u = base ? new URL(raw, base) : new URL(raw);
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
    if (isPrivateHost(u.hostname)) return null;
    return u;
  } catch (e) {
    return null;
  }
}

function storeCookies(hostname, setCookieHeaders) {
  if (!setCookieHeaders || !hostname) return;
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  let map = cookieJar.get(hostname);
  if (!map) { map = new Map(); cookieJar.set(hostname, map); }
  for (const raw of list) {
    const pair = String(raw || '').split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) {
      map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  if (cookieJar.size > 200) {
    const first = cookieJar.keys().next().value;
    cookieJar.delete(first);
  }
}

function getCookieHeader(hostname) {
  const map = cookieJar.get(hostname);
  if (!map || !map.size) return '';
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

function parseRetryAfter(val) {
  if (!val) return 0;
  const n = Number(String(val).trim());
  if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  const dt = Date.parse(String(val));
  if (Number.isFinite(dt)) return Math.max(0, Math.floor((dt - Date.now()) / 1000));
  return 0;
}

function toBase64Url(str) {
  return Buffer.from(String(str || ''), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromBase64Url(encoded) {
  if (!encoded || typeof encoded !== 'string') return '';
  let s = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  try {
    return Buffer.from(s, 'base64').toString('utf8');
  } catch (e) {
    return '';
  }
}

function rawHttpsRequest(urlObj, headers, method = 'GET', timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = https.request(urlObj, { method, headers }, res => resolve(res));
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

function readStreamLimited(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    stream.on('data', chunk => {
      total += chunk.length;
      if (maxBytes && total > maxBytes) {
        stream.destroy();
        reject(new Error('LIMIT_EXCEEDED'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

async function fetchSitePage({ address, archive = false, referer = '', inertiaVersion = '', partialComponent = '', partialData = '' }) {
  let current = parseSafeHttps(address);
  if (!current) {
    return { resolvedUrl: '', body: '', error: 'La pagina deve usare HTTPS.', direct: false, code: 0, retryAfter: 0 };
  }

  for (let hop = 0; hop <= 5; hop++) {
    const headers = {
      'User-Agent': DEFAULT_UA,
      'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7',
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept': archive
        ? 'application/json, text/plain, */*'
        : 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'
    };
    if (referer && parseSafeHttps(referer)) headers['Referer'] = referer;
    const ck = getCookieHeader(current.hostname);
    if (ck) headers['Cookie'] = ck;
    if (archive) headers['X-Requested-With'] = 'XMLHttpRequest';
    if (inertiaVersion) {
      headers['X-Inertia'] = 'true';
      headers['X-Inertia-Version'] = inertiaVersion;
      if (partialComponent && partialData) {
        headers['X-Inertia-Partial-Component'] = partialComponent;
        headers['X-Inertia-Partial-Data'] = partialData;
      }
    }

    let res;
    try {
      res = await rawHttpsRequest(current, headers, 'GET', 9000);
    } catch (e) {
      return { resolvedUrl: '', body: '', error: 'Impossibile leggere la pagina. Verifica il link e la connessione.', direct: false, code: 0, retryAfter: 0 };
    }

    storeCookies(current.hostname, res.headers['set-cookie']);
    const code = res.statusCode || 0;

    if ([301, 302, 303, 307, 308].includes(code)) {
      res.resume();
      const loc = res.headers.location;
      const next = loc ? parseSafeHttps(loc, current) : null;
      if (!next) break;
      current = next;
      continue;
    }

    if (code < 200 || code >= 300) {
      const retryAfter = parseRetryAfter(res.headers['retry-after']);
      res.resume();
      return { resolvedUrl: current.href, body: '', error: `Il sito ha risposto con errore ${code}.`, direct: false, code, retryAfter };
    }

    const ct = String(res.headers['content-type'] || '');
    const mime = ct.split(';')[0].trim().toLowerCase();
    if (mime.startsWith('video/') || mime === 'application/vnd.apple.mpegurl' || mime === 'application/x-mpegurl' || mime === 'audio/mpegurl') {
      res.destroy();
      return { resolvedUrl: current.href, body: '', error: '', direct: true, code, retryAfter: 0 };
    }

    try {
      let stream = res;
      const enc = String(res.headers['content-encoding'] || '').trim().toLowerCase();
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br' && typeof zlib.createBrotliDecompress === 'function') {
        stream = res.pipe(zlib.createBrotliDecompress());
      }
      const buf = await readStreamLimited(stream, MAX_PAGE_BYTES);
      return { resolvedUrl: current.href, body: buf.toString('utf8'), error: '', direct: false, code, retryAfter: 0 };
    } catch (err) {
      res.destroy();
      if (err.message === 'LIMIT_EXCEEDED') {
        return { resolvedUrl: current.href, body: '', error: 'La pagina supera il limite di 8 MB.', direct: false, code, retryAfter: 0 };
      }
      return { resolvedUrl: '', body: '', error: 'Errore nella lettura della risposta.', direct: false, code: 0, retryAfter: 0 };
    }
  }
  return { resolvedUrl: '', body: '', error: 'Il sito reindirizza troppe volte.', direct: false, code: 0, retryAfter: 0 };
}

async function isPlayableMedia(address, referer = '') {
  let current = parseSafeHttps(address);
  if (!current) return false;
  for (let hop = 0; hop <= 5; hop++) {
    const lowerPath = current.pathname.toLowerCase();
    const likelyPlaylist = lowerPath.endsWith('.m3u8') || lowerPath.includes('/playlist/');
    const headers = {
      'User-Agent': DEFAULT_UA,
      'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7'
    };
    if (referer && parseSafeHttps(referer)) headers['Referer'] = referer;
    const ck = getCookieHeader(current.hostname);
    if (ck) headers['Cookie'] = ck;
    if (!likelyPlaylist) headers['Range'] = 'bytes=0-2047';

    let res;
    try {
      res = await rawHttpsRequest(current, headers, 'GET', 5000);
    } catch (e) {
      return false;
    }
    storeCookies(current.hostname, res.headers['set-cookie']);
    const code = res.statusCode || 0;
    if ([301, 302, 303, 307, 308].includes(code)) {
      res.resume();
      const next = res.headers.location ? parseSafeHttps(res.headers.location, current) : null;
      if (!next) return false;
      current = next;
      continue;
    }
    if (code !== 200 && code !== 206) { res.resume(); return false; }
    const ct = String(res.headers['content-type'] || '');
    const mime = ct.split(';')[0].trim().toLowerCase();
    if (mime.startsWith('video/')) { res.destroy(); return true; }
    if (!mime.includes('mpegurl') && mime !== 'application/octet-stream' && mime !== 'text/plain' && mime !== '') {
      res.destroy();
      return false;
    }
    try {
      const buf = await readStreamLimited(res, 16384);
      return buf.subarray(0, 7).toString('ascii') === '#EXTM3U';
    } catch (e) {
      return false;
    }
  }
  return false;
}

async function verifyMediaList(addressesRaw, referer = '') {
  let list = [];
  if (Array.isArray(addressesRaw)) list = addressesRaw;
  else if (typeof addressesRaw === 'string' && addressesRaw.length <= 32000) {
    try { list = JSON.parse(addressesRaw); } catch (e) { list = []; }
  }
  for (const candidate of list.slice(0, 8)) {
    if (typeof candidate === 'string' && await isPlayableMedia(candidate, referer)) {
      return candidate;
    }
  }
  return '';
}

function rewriteM3U8(content, baseUrl, referer) {
  const refParam = referer ? `&r=${toBase64Url(referer)}` : '';
  const wrapUrl = raw => {
    const abs = parseSafeHttps(raw, baseUrl);
    if (!abs) return raw;
    return `/api/proxy?u=${toBase64Url(abs.href)}${refParam}`;
  };
  return content.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      if (trimmed.includes('URI="')) {
        return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${wrapUrl(u)}"`);
      }
      return line;
    }
    return wrapUrl(trimmed);
  }).join('\n');
}

async function handleProxyRequest(req, res, queryObj) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*'
    });
    res.end();
    return;
  }

  const targetRaw = fromBase64Url(queryObj.u || '');
  const refererRaw = fromBase64Url(queryObj.r || '');
  let current = parseSafeHttps(targetRaw);
  if (!current) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad proxy URL');
    return;
  }

  for (let hop = 0; hop <= 5; hop++) {
    const headers = {
      'User-Agent': DEFAULT_UA,
      'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7'
    };
    if (refererRaw && parseSafeHttps(refererRaw)) headers['Referer'] = refererRaw;
    const ck = getCookieHeader(current.hostname);
    if (ck) headers['Cookie'] = ck;
    if (req.headers.range) headers['Range'] = req.headers.range;

    let up;
    try {
      up = await rawHttpsRequest(current, headers, req.method === 'HEAD' ? 'HEAD' : 'GET', 15000);
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Upstream error');
      return;
    }

    storeCookies(current.hostname, up.headers['set-cookie']);
    const code = up.statusCode || 502;
    if ([301, 302, 303, 307, 308].includes(code)) {
      up.resume();
      const next = up.headers.location ? parseSafeHttps(up.headers.location, current) : null;
      if (!next) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Invalid redirect');
        return;
      }
      current = next;
      continue;
    }

    const ct = String(up.headers['content-type'] || 'application/octet-stream');
    const mime = ct.split(';')[0].trim().toLowerCase();
    const isPlaylist = mime.includes('mpegurl') || current.pathname.toLowerCase().endsWith('.m3u8');

    if (isPlaylist && req.method !== 'HEAD') {
      try {
        const buf = await readStreamLimited(up, 2_000_000);
        const text = buf.toString('utf8');
        const body = text.startsWith('#EXTM3U') ? Buffer.from(rewriteM3U8(text, current, refererRaw), 'utf8') : buf;
        res.writeHead(code, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Content-Length': String(body.length),
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache'
        });
        res.end(body);
      } catch (e) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Playlist error');
      }
      return;
    }

    const outHeaders = {
      'Content-Type': ct,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges'
    };
    if (up.headers['content-length']) outHeaders['Content-Length'] = up.headers['content-length'];
    if (up.headers['content-range']) outHeaders['Content-Range'] = up.headers['content-range'];
    if (up.headers['accept-ranges']) outHeaders['Accept-Ranges'] = up.headers['accept-ranges'];
    else outHeaders['Accept-Ranges'] = 'bytes';

    res.writeHead(code, outHeaders);
    if (req.method === 'HEAD') {
      up.resume();
      res.end();
    } else {
      up.pipe(res);
    }
    return;
  }

  res.writeHead(502, { 'Content-Type': 'text/plain' });
  res.end('Too many redirects');
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) { req.destroy(); reject(new Error('Body too large')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { resolve({}); }
    });
    req.on('error', reject);
  });
}

module.exports = {
  fetchSitePage,
  verifyMediaList,
  handleProxyRequest,
  readJsonBody,
  toBase64Url,
  fromBase64Url
};
