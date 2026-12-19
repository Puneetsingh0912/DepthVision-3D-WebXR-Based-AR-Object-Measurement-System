'use strict';

// DepthVision Node.js server + Python YOLO AI proxy.
// Node.js 20+ recommended. No Express dependency required.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const db = require('./database.cjs');

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const AI_BASE_URL = process.env.AI_BASE_URL || 'http://127.0.0.1:8001';
const ROOT = path.join(__dirname, 'public'); // browser files only (DB, scripts, node_modules are outside)
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const APP_VERSION = '2.4.1-demo'; // keep in sync with public/app.js

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        // FIX: do not destroy the socket (client then saw a network error instead of 413).
        // Stop buffering, discard the rest of the body, and let the caller send a proper 413.
        req.removeAllListeners('data');
        req.resume();
        chunks.length = 0;
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipartFile(contentType, body) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) throw Object.assign(new Error('Expected multipart/form-data with field named "frame"'), { statusCode: 400 });
  const boundary = Buffer.from('--' + (match[1] || match[2]).trim());
  const delimiter = Buffer.from('\r\n\r\n');
  let pos = 0;

  while (true) {
    const start = body.indexOf(boundary, pos);
    if (start < 0) break;
    let headerStart = start + boundary.length;
    if (body.subarray(headerStart, headerStart + 2).toString() === '--') break;
    if (body.subarray(headerStart, headerStart + 2).toString() === '\r\n') headerStart += 2;

    const headerEnd = body.indexOf(delimiter, headerStart);
    if (headerEnd < 0) break;
    const headers = body.subarray(headerStart, headerEnd).toString('utf8');
    const nextBoundary = body.indexOf(boundary, headerEnd + delimiter.length);
    if (nextBoundary < 0) break;

    let partEnd = nextBoundary;
    if (body.subarray(partEnd - 2, partEnd).toString() === '\r\n') partEnd -= 2;
    const dataStart = headerEnd + delimiter.length;
  

const disposition = /content-disposition:\s*form-data;\s*name="([^"]+)"(?:;\s*filename="([^"]*)")?/i.exec(headers);
const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headers);

    if (disposition && disposition[1] === 'frame' && disposition[2] !== undefined) {
      const mime = typeMatch ? typeMatch[1].trim().toLowerCase() : 'application/octet-stream';
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
        throw Object.assign(new Error('Only JPEG, PNG, or WebP images are allowed'), { statusCode: 415 });
      }
      const file = body.subarray(dataStart, partEnd);
      if (!file.length) throw Object.assign(new Error('Uploaded image is empty'), { statusCode: 400 });
      if (file.length > MAX_IMAGE_BYTES) throw Object.assign(new Error('Image exceeds 2 MB limit'), { statusCode: 413 });
      return { buffer: file, mime };
    }
    pos = nextBoundary + boundary.length;
  }
  throw Object.assign(new Error('Missing file field "frame"'), { statusCode: 400 });
}

async function proxyDetection(req, res) {
  let body;
  try {
    body = await readRequestBody(req, MAX_IMAGE_BYTES + 64 * 1024);
    const file = parseMultipartFile(req.headers['content-type'], body);
    const form = new FormData();
    form.append('file', new Blob([file.buffer], { type: file.mime }), `frame.${file.mime.split('/')[1]}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let upstream;
    let responseText;
    try {
      upstream = await fetch(`${AI_BASE_URL}/detect`, {
        method: 'POST',
        body: form,
        signal: controller.signal
      });
      // Keep the timeout active while reading the body too; a server can send
      // headers and then stall indefinitely while streaming its response.
      responseText = await upstream.text();
    } finally {
      clearTimeout(timeout);
    }

    let data;
    try { data = JSON.parse(responseText); }
    catch { data = { error: 'AI service returned a non-JSON response' }; }
    return sendJson(res, upstream.status, data);
  } catch (error) {
    const status = error.statusCode || 502;
    const message = error.name === 'AbortError'
      ? 'AI service timed out'
      : (status === 502 ? 'Could not reach Python AI service' : error.message);
    console.error(`[${new Date().toISOString()}] AI proxy error: ${error.message}`);
    if (!res.headersSent && !res.destroyed) return sendJson(res, status, { error: message });
  }
}

async function handle(req, res) {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch { return sendJson(res, 400, { error: 'Invalid URL' }); }

  // Same-origin status route; never exposes uploaded frames.
  if (req.method === 'GET' && url.pathname === '/api/ai/health') {
    try {
      const r = await fetch(`${AI_BASE_URL}/health`, { signal: AbortSignal.timeout(3000) });
      const data = await r.json();
      return sendJson(res, r.ok ? 200 : 502, { node: 'ok', ai: data });
    } catch {
      return sendJson(res, 502, { node: 'ok', ai: { status: 'unavailable' } });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/detect') {
    return proxyDetection(req, res);
  }

  if (req.method === 'POST' && url.pathname === '/api/telemetry') {
    try {
      const raw = await readRequestBody(req, 64 * 1024);
      const event = JSON.parse(raw.toString('utf8'));
      if (!event || typeof event !== 'object' || Array.isArray(event)) {
        return sendJson(res, 400, { error: 'Telemetry body must be a JSON object' });
      }

      const safe = {
        event: String(event.event || 'unknown').slice(0, 80),
        clientTime: event.clientTime == null ? null : String(event.clientTime).slice(0, 80),
        sessionId: String(event.sessionId || '').slice(0, 80),
        data: event.data && typeof event.data === 'object' ? event.data : {}
      };

      const saved = db.saveTelemetry(safe);
      console.log(`[telemetry saved] id=${saved.id} event=${safe.event} session=${safe.sessionId || '(none)'}`);
      return sendJson(res, 200, { status: 'ok', received: true, saved: true, id: saved.id });
    } catch (error) {
      console.error('[telemetry] save failed:', error.message);
      return sendJson(res, error.statusCode || 400, { error: error.statusCode === 413 ? 'Telemetry request too large' : 'Invalid telemetry JSON or database save failed' });
    }
  }


  if (req.method === 'GET' && url.pathname === '/api/telemetry/export') {
    try {
      const format = String(url.searchParams.get('format') || 'jsonl').toLowerCase();
      const step = String(url.searchParams.get('step') || 'all').toLowerCase();
      if (!['jsonl', 'csv'].includes(format)) return sendJson(res, 400, { error: 'format must be jsonl or csv' });
      const rows = db.listTelemetry(50000).filter(row => {
        if (step === 'all') return true;
        const event = String(row.event || '').toLowerCase();
        if (step === 'camera') return event.includes('camera');
        if (step === 'ai') return event.includes('ai_') || event.includes('yolo') || event.includes('detect');
        if (step === 'ar') return event.startsWith('ar_') || event.includes('xr_');
        if (step === 'depth') return event.includes('depth') || event.includes('sample');
        if (step === 'capture') return event.includes('capture') || event.includes('measurement');
        if (step === 'flow') return event.includes('flow');
        if (step === 'errors') return /error|fail|cancel|incomplete/.test(event);
        return false;
      });
      let body;
      if (format === 'jsonl') {
        body = rows.map(row => JSON.stringify(row)).join('\n');
      } else {
        const csvCell = value => '"' + String(value ?? '').replace(/"/g, '""') + '"';
        body = ['id,sessionId,event,clientTime,receivedAt,data',
          ...rows.map(row => [row.id,row.sessionId,row.event,row.clientTime,row.receivedAt,JSON.stringify(row.data)].map(csvCell).join(','))].join('\r\n');
      }
      if (!rows.length) return sendJson(res, 404, { error: 'No saved records for this step yet.' });
      res.writeHead(200, {
        'Content-Type': format === 'jsonl' ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="depthvision-${step}-diagnostics.${format}"`,
        'Cache-Control': 'no-store'
      });
      return res.end(body);
    } catch (error) {
      console.error('[telemetry export] failed:', error.message);
      return sendJson(res, 500, { error: 'Could not export SQLite telemetry' });
    }
  }

  // Session history APIs: return saved telemetry from the local SQLite database.
  if (req.method === 'GET' && url.pathname === '/api/sessions') {
    try {
      const limitRaw = Number(url.searchParams.get('limit') || 100);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.floor(limitRaw))) : 100;
      return sendJson(res, 200, { sessions: db.listSessions(limit) });
    } catch (error) {
      console.error('[sessions] query failed:', error.message);
      return sendJson(res, 500, { error: 'Could not read session history' });
    }
  }

  const sessionEventsMatch = /^\/api\/sessions\/([^/]+)\/events$/.exec(url.pathname);
  if (req.method === 'GET' && sessionEventsMatch) {
    try {
      const sessionId = decodeURIComponent(sessionEventsMatch[1]).slice(0, 80);
      const limitRaw = Number(url.searchParams.get('limit') || 1000);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, Math.floor(limitRaw))) : 1000;
      return sendJson(res, 200, { sessionId, events: db.listSessionEvents(sessionId, limit) });
    } catch (error) {
      console.error('[session events] query failed:', error.message);
      return sendJson(res, 500, { error: 'Could not read session events' });
    }
  }

  // v2.4 dashboard: newest geo measurement (phone = reference point) from SQLite.
  if (req.method === 'GET' && url.pathname === '/api/geo/latest') {
    try {
      const f = db.latestGeoFrame();
      if (!f) return sendJson(res, 200, { available: false });
      const d = f.data, c = d.geoContext || {};
      const ageMs = Math.max(0, Date.now() - Date.parse(f.receivedAt));
      const num = v => (Number.isFinite(v) ? v : null);
      const objects = (Array.isArray(d.liveDistances) ? d.liveDistances : []).map(o => ({
        id: String(o.id || '').slice(0, 40), label: String(o.label || 'object').replace(/[<>"'&]/g, '').slice(0, 40), hasDepth: Number.isFinite(o.meters),
        zMeters: num(o.zMeters ?? o.meters), rangeMeters: num(o.rangeMeters), groundMeters: num(o.groundMeters),
        heightMeters: num(o.heightMeters), bearingDeg: num(o.bearingDeg), eastMeters: num(o.eastMeters),
        northMeters: num(o.northMeters), lat: num(o.lat), lon: num(o.lon), uncertaintyM: num(o.uncertaintyM)
      }));
      return sendJson(res, 200, {
        available: true, live: ageMs < 5000, ageMs, receivedAt: f.receivedAt, sessionId: f.sessionId,
        appVersion: d.appVersion || null, referenceSpace: c.referenceSpace || null,
        phone: { lat: num(c.phoneLat), lon: num(c.phoneLon), accuracyM: num(c.gpsAccuracyM), gpsAgeMs: num(c.gpsAgeMs) },
        headingDeg: num(c.headingDeg), headingSpreadDeg: num(c.headingSpreadDeg),
        northOffsetDeg: num(c.yawOffsetDeg), northSpreadDeg: num(c.yawOffsetSpreadDeg),
        gravityCheckDeg: num(c.gravityCheck?.diffDeg), objects
      });
    } catch (error) {
      console.error('[geo latest] failed:', error.message);
      return sendJson(res, 500, { error: 'Could not read geo data' });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    let eventCount = null;
    try { eventCount = db.countTelemetry(); } catch (_) {} // FIX: health-dashboard.js expects eventCount
    return sendJson(res, 200, { status: 'ok', service: 'node-ai-proxy', version: APP_VERSION, port: PORT, eventCount });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // Static file serving: serves files from this folder only.
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { return sendJson(res, 400, { error: 'Invalid path' }); }
  if (pathname === '/') pathname = '/index.html';
  // FIX: static files come only from public/. Previously the whole folder was public over the
  // tunnel, including data/depthvision.db (+ -wal/-shm), telemetry CSVs, server.js and node_modules.
  const filePath = path.resolve(ROOT, '.' + pathname);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendJson(res, 404, { error: 'Not found' });
    const contentType = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => { if (!res.headersSent) sendJson(res, 500, { error: 'File read failed' }); else res.destroy(); });
    stream.pipe(res);
  });
}

const server = http.createServer((req, res) => {
  Promise.resolve(handle(req, res)).catch(err => {
    console.error('Unhandled request error:', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
    else res.destroy();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`DepthVision ${APP_VERSION} — Node server listening at http://${HOST}:${PORT}`);
  console.log(`Python AI endpoint: ${AI_BASE_URL}`);
  console.log('Routes: GET /api/health, GET /api/ai/health, POST /api/ai/detect, POST /api/telemetry, GET /api/sessions, GET /api/sessions/:id/events');
  console.log(`SQLite database: ${db.databasePath}`);
  console.log(`Laptop dashboard: http://127.0.0.1:${PORT}/dashboard.html`);
});
