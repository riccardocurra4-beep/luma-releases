'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const { fetchSitePage, verifyMediaList, handleProxyRequest, readJsonBody } = require('./lib/proxy-core');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, obj) {
  const data = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store'
  });
  res.end(data);
}

function serveStatic(req, res, pathname) {
  const cleanRel = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, '.' + cleanRel);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': String(stat.size)
    };
    if (cleanRel === '/sw.js') {
      headers['Cache-Control'] = 'no-cache';
      headers['Service-Worker-Allowed'] = '/';
    } else if (ext === '.png' || ext === '.svg') {
      headers['Cache-Control'] = 'public, max-age=86400';
    } else {
      headers['Cache-Control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(resolved).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsed.pathname;

    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true, app: 'Luma PWA', version: '1.25' });
      return;
    }
    if (pathname === '/api/fetch' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await fetchSitePage(body || {});
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/verify' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const accepted = await verifyMediaList(body?.addresses, body?.referer || '');
      sendJson(res, 200, { accepted });
      return;
    }
    if (pathname === '/api/proxy') {
      const q = Object.fromEntries(parsed.searchParams.entries());
      await handleProxyRequest(req, res, q);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname);
      return;
    }
    res.writeHead(405);
    res.end('Method Not Allowed');
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Errore interno del server.' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  LUMA PWA avviata su http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) {
        console.log(`  Rete locale (iPhone/Android): http://${ni.address}:${PORT}`);
      }
    }
  }
  console.log('');
});
