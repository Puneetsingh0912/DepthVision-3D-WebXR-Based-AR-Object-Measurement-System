// Read-only: checks the latest (or given) phone session in SQLite after the bug-fix test.
// Usage:  node verify-fix.cjs            -> latest session
//         node verify-fix.cjs <sessionId>     (run from node-server: npm run verify)
const path = require('node:path');
const Database = require('better-sqlite3');
const db = new Database(path.join(__dirname, '..', 'data', 'depthvision.db'), { readonly: true, fileMustExist: true });

const sessionId = process.argv[2] || db.prepare(`
  SELECT session_id FROM telemetry_events
  WHERE session_id IS NOT NULL AND session_id NOT LIKE 'smoke-%' AND session_id NOT LIKE 'test-%'
  ORDER BY id DESC LIMIT 1`).get()?.session_id;
if (!sessionId) { console.log('No phone session found yet.'); process.exit(1); }

const count = ev => db.prepare('SELECT COUNT(*) n FROM telemetry_events WHERE session_id=? AND event=?').get(sessionId, ev).n;
const c = Object.fromEntries(['ar_start_requested', 'ar_start_error', 'ar_start_ignored_duplicate', 'ar_session_started',
  'ar_session_ended', 'capture_started', 'measurement_incomplete', 'target_selected', 'yolo_multi_object_detections']
  .map(e => [e, count(e)]));

const frames = db.prepare(`SELECT data_json FROM telemetry_events WHERE session_id=? AND event='xr_frame_telemetry' ORDER BY id`)
  .all(sessionId).map(r => { try { return JSON.parse(r.data_json); } catch { return {}; } });
const sampled = frames.filter(f => f.depthDiagnostics?.reason === 'depth-sampled');
const withDepth = sampled.filter(f => (f.depthDiagnostics.validBoxes || 0) > 0);
const durations = db.prepare(`SELECT data_json FROM telemetry_events WHERE session_id=? AND event='ar_session_ended'`)
  .all(sessionId).map(r => JSON.parse(r.data_json).sessionElapsedMs).filter(Number.isFinite);

console.log(`Session: ${sessionId}\n`);
console.table(c);
const checks = [
  ['AR start: no duplicate-session error', c.ar_start_error === 0],
  ['AR session started at least once', c.ar_session_started >= 1],
  ['One requestSession per tap (requested == started)', c.ar_start_requested === c.ar_session_started],
  ['No legacy 10 s capture in multi-object mode', c.capture_started === 0 && c.measurement_incomplete === 0],
  ['No hidden-selector spam (target_selected)', c.target_selected === 0],
  ['YOLO detections received', c.yolo_multi_object_detections > 0],
  ['Frame telemetry has real per-box diagnostics', sampled.length > 0],
  ['At least one YOLO box got a WebXR depth value', withDepth.length > 0],
  ['Phone ran v2.2+ code (appVersion in telemetry)', frames.some(f => String(f.appVersion || '').startsWith('2.'))],
  ['Live smoothed distances logged', frames.some(f => (f.liveDistances || []).some(x => x.meters != null))],
  ['v2.3: straight-line range logged', frames.some(f => (f.liveDistances || []).some(x => Number.isFinite(x.rangeMeters)))],
  ['v2.3: AR local frame used (gravity aligned)', frames.some(f => f.geoContext?.referenceSpace === 'local')],
  ['v2.3: gravity check |pose pitch - sensor pitch| < 10 deg', (() => { const g = frames.map(f => f.geoContext?.gravityCheck?.diffDeg).filter(Number.isFinite); return g.length > 0 && g.filter(d => Math.abs(d) < 10).length / g.length > 0.8; })()],
  ['v2.3: phone GPS fix received', frames.some(f => Number.isFinite(f.geoContext?.phoneLat))],
  ['v2.3: north calibrated from compass', frames.some(f => Number.isFinite(f.geoContext?.yawOffsetDeg))],
  ['v2.3: object lat/lon computed', frames.some(f => (f.liveDistances || []).some(x => Number.isFinite(x.lat)))],
  ['No stale distance while pose unavailable', !frames.some(f => f.poseAvailable === false && (f.depthDiagnostics?.validBoxes || 0) > 0)],
];
console.log('');
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
if (durations.length) console.log(`\nAR session length(s): ${durations.map(ms => (ms / 1000).toFixed(1) + ' s').join(', ')}  (should be > 10 s if you kept it running)`);

const boxes = withDepth.flatMap(f => f.depthDiagnostics.boxes.filter(b => b.distanceMeters != null));
const byLabel = {};
for (const b of boxes) (byLabel[b.label] ||= []).push(b.distanceMeters);
if (Object.keys(byLabel).length) {
  console.log('\nPer-object WebXR distance (median of logged frames):');
  for (const [label, v] of Object.entries(byLabel)) {
    const s = [...v].sort((a, b) => a - b), m = s[Math.floor(s.length / 2)];
    console.log(`  ${label.padEnd(14)} ${m.toFixed(2)} m   (min ${s[0].toFixed(2)}, max ${s.at(-1).toFixed(2)}, ${v.length} frames)`);
  }
}

const geoRows = frames.flatMap(f => (f.liveDistances || []).filter(x => Number.isFinite(x.rangeMeters)).map(x => ({ ...x, ctx: f.geoContext })));
if (geoRows.length) {
  const med = a => { const s = a.filter(Number.isFinite).sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const fmt = (v, d = 2) => (v == null ? '  —  ' : v.toFixed(d));
  console.log('\nPer-object v2.3 geo (median over logged seconds):');
  const by = {}; for (const r of geoRows) (by[r.label] ||= []).push(r);
  for (const [label, rows] of Object.entries(by)) {
    console.log(`  ${label.padEnd(10)} Z ${fmt(med(rows.map(r => r.zMeters)))} m | seedhi ${fmt(med(rows.map(r => r.rangeMeters)))} m | zameen ${fmt(med(rows.map(r => r.groundMeters)))} m | bearing ${fmt(med(rows.map(r => r.bearingDeg)), 0)}° | lat ${fmt(med(rows.map(r => r.lat)), 7)} lon ${fmt(med(rows.map(r => r.lon)), 7)} | ±${fmt(med(rows.map(r => r.uncertaintyM)), 1)} m  (${rows.length} s)`);
  }
  const c = geoRows.at(-1).ctx || {};
  console.log(`  phone: lat ${c.phoneLat ?? '—'} lon ${c.phoneLon ?? '—'} GPS ±${c.gpsAccuracyM != null ? Math.round(c.gpsAccuracyM) : '—'} m | north offset ${c.yawOffsetDeg != null ? c.yawOffsetDeg.toFixed(1) : '—'}° ±${c.yawOffsetSpreadDeg != null ? c.yawOffsetSpreadDeg.toFixed(1) : '—'}°`);
}
db.close();
