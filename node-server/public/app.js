const $ = id => document.getElementById(id);
let cameraStream = null, xrSession = null, xrRefSpace = null, xrGL = null, xrLayer = null;
let frameLoopActive = false, measurementActive = false, stableSince = 0;
let captureStartedAt = 0, captureDeadlineAt = 0, measurementTimer = null, sampleValues = [], lastPose = null;
let finishingMeasurement = false, selectedTarget = { x: 0.5, y: 0.5, size: 0.22 }, targetChosen = false;
let adaptiveSelectorEnabled = false, selectorMode = 'manual';
let selectedTargetLabel = 'TARGET', selectedTargetScore = null;
const TARGET_MIN_SIZE = 0.10, TARGET_MAX_SIZE = 0.66, TARGET_GROW_STEP = 0.04, TARGET_SHRINK_STEP = 0.02, GRID_STEPS = 9, ADAPT_EVERY_FRAMES = 15;
let lastAdaptFrame = 0, lastAdaptDirection = 'initial';
let fullViewScanAttempted = false;
const telemetrySessionId = (globalThis.crypto?.randomUUID?.() || `session-${Date.now()}-${Math.random().toString(16).slice(2)}`);
let lastLiveTelemetryAt = 0, lastDepthTelemetryAt = 0, telemetryOnline = false;
let arSessionStartedAt = 0, arSessionWallStart = null, captureWallStart = null, holdPointerId = null, xrFrameCount = 0, lastFramePerf = 0, frameDeltaSum = 0, frameDeltaCount = 0, lastFrameSummaryAt = 0, lastDepthDiagForHealth = null;
let telemetryInFlight = 0;
let arStarting = false; // FIX: guards against concurrent requestSession() calls
// Multi-object YOLO + WebXR depth mode: no selector/target lock.
let multiObjectDepthMode = true;
let latestYoloDetections = [];
let multiObjectDepths = new Map();
let lastMultiDepthUiAt = 0;
// v2.2 live mode: no 10-second capture. Distances are shown live on the AR screen,
// smoothed over a short window, and expire when depth stops arriving.
const APP_VERSION = '2.4.1-demo';
const LIVE_WINDOW_MS = 1000;   // median of valid per-frame distances in the last 1 s
const LIVE_STALE_MS = 1000;    // hide a distance if no valid depth for 1 s
const WARMUP_HINT_MS = 1500;   // show "move phone" hint after 1.5 s without any depth
const liveBuffers = new Map(); // trackId -> [{t, v}]
let nextTrackId = 0, lastAnyValidDepthAt = 0, lastArOverlayRenderAt = 0;
function boxIoU(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const uni = a.width * a.height + b.width * b.height - inter;
  return uni > 0 ? inter / uni : 0;
}
function pushLiveSample(id, value, now, rangeMeters = null, world = null) {
  let buf = liveBuffers.get(id); if (!buf) { buf = []; liveBuffers.set(id, buf); }
  buf.push({ t: now, v: value, r: rangeMeters, w: world });
  while (buf.length && now - buf[0].t > LIVE_WINDOW_MS) buf.shift();
}
function liveDistance(id, now = performance.now()) {
  const buf = liveBuffers.get(id);
  if (!buf || !buf.length) return null;
  const ageMs = now - buf[buf.length - 1].t;
  if (ageMs > LIVE_STALE_MS) return null;
  const win = buf.filter(s => now - s.t <= LIVE_WINDOW_MS);
  if (!win.length) return null;
  const ranges = win.map(s => s.r).filter(Number.isFinite), worlds = win.map(s => s.w).filter(Boolean);
  return { meters: median(win.map(s => s.v)), rangeMeters: ranges.length ? median(ranges) : null,
    world: worlds.length ? { x: median(worlds.map(w => w.x)), y: median(worlds.map(w => w.y)), z: median(worlds.map(w => w.z)) } : null,
    samples: win.length, ageMs };
}

// ---- v2.3 geo: phone = reference point. AR-local -> true north via compass, then GPS offset. ----
const GeoM = window.DepthVisionGeoMath;
const YAW_WINDOW_MS = 5000;
let yawSamples = [], phoneLocal = null, refSpaceType = null, lastGravityCheck = null;
function updateYawCalibration(view, now) {
  const m = view?.transform?.matrix; if (!m) return;
  phoneLocal = { x: m[12], y: m[13], z: m[14] };
  const o = window.depthvisionGeo?.getLatestOrientation?.();
  if (!GeoM || !o) return;
  const posePitch = GeoM.poseCameraPitchDeg(m);
  if (Number.isFinite(o.pitch)) lastGravityCheck = { posePitchDeg: posePitch, sensorPitchDeg: o.pitch, diffDeg: posePitch - o.pitch };
  const fx = -m[8], fy = -m[9], fz = -m[10];
  if (o.h == null || Math.abs(fy) > 0.85) return; // camera near vertical: yaw undefined
  yawSamples.push({ t: now, off: GeoM.normDeg(o.h - GeoM.localBearingDeg(fx, fz)) });
  while (yawSamples.length && now - yawSamples[0].t > YAW_WINDOW_MS) yawSamples.shift();
}
function yawOffset() {
  if (!GeoM || yawSamples.length < 10) return null;
  const cm = GeoM.circularMeanDeg(yawSamples.map(s => s.off));
  return { deg: cm.mean, spreadDeg: cm.spread, samples: yawSamples.length };
}
function liveGeo(id, now = performance.now()) {
  const live = liveDistance(id, now);
  if (!live || !live.world || !phoneLocal || !GeoM || refSpaceType !== 'local') return live ? { live, geo: null } : null;
  const yaw = yawOffset(), gps = window.depthvisionGeo?.getFix?.() || null;
  const geo = GeoM.objectGeo(live.world, phoneLocal, yaw ? yaw.deg : NaN, gps);
  geo.uncertaintyM = gps && yaw ? GeoM.positionUncertaintyM(geo.groundMeters, gps.accuracy, yaw.spreadDeg) : null;
  return { live, geo, yaw, gps };
}
function sendTelemetry(event, data = {}) {
  const payload = { event, clientTime: new Date().toISOString(), sessionId: telemetrySessionId, page: location.pathname, device: { userAgent: navigator.userAgent, platform: navigator.platform, language: navigator.language, screen: `${screen.width}x${screen.height}`, viewport: `${innerWidth}x${innerHeight}`, pixelRatio: devicePixelRatio, secureContext: isSecureContext }, data };
  telemetryInFlight++;
  fetch('/api/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive: true, cache: 'no-store' })
    .then(async r => {
      let result = {};
      try { result = await r.json(); } catch (_) {}
      if (!r.ok || result.saved === false) throw new Error(result.error || `HTTP ${r.status}`);
      telemetryOnline = true;
      const el = $('telemetryStatus');
      if (el) el.textContent = result.saved ? `SQLite connected · event saved (#${result.id})` : 'Telemetry server connected';
    })
    .catch(err => {
      telemetryOnline = false;
      const el = $('telemetryStatus');
      if (el) el.textContent = `SQLite telemetry save failed: ${err.message || 'network error'} — check server/database`;
    })
    .finally(() => { telemetryInFlight = Math.max(0, telemetryInFlight - 1); });
}
function escapeHistoryText(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
async function loadSQLiteSessionHistory() {
  const list = $('sqliteSessionHistory');
  const status = $('sqliteHistoryStatus');
  if (!list || !status) return;
  status.textContent = 'Loading saved sessions from SQLite…';
  try {
    const response = await fetch('/api/sessions?limit=100', { cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    const sessions = Array.isArray(result.sessions) ? result.sessions : [];
    list.replaceChildren();
    if (!sessions.length) {
      status.textContent = 'SQLite is reachable, but no sessions have been saved yet. Start the camera/AR flow to create records.';
      return;
    }
    status.textContent = `${sessions.length} saved session(s) · newest first`;
    for (const session of sessions) {
      const item = document.createElement('details');
      item.className = 'sqlite-session-item';
      const summary = document.createElement('summary');
      const sessionId = String(session.sessionId || '');
      summary.textContent = `${sessionId} · ${session.status || 'unknown'} · ${session.eventCount ?? 0} events`;
      const meta = document.createElement('p');
      meta.className = 'muted small';
      meta.textContent = `Started: ${session.startedAt || '—'} | Last event: ${session.lastSeenAt || '—'}${session.endedAt ? ` | Ended: ${session.endedAt}` : ''}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = 'Load events';
      const events = document.createElement('pre');
      events.className = 'sqlite-event-list';
      events.hidden = true;
      button.addEventListener('click', async () => {
        if (!events.hidden) { events.hidden = true; button.textContent = 'Load events'; return; }
        button.disabled = true;
        button.textContent = 'Loading…';
        try {
          const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/events?limit=500`, { cache: 'no-store' });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          events.textContent = (data.events || []).map(e => JSON.stringify({id:e.id,event:e.event,clientTime:e.clientTime,receivedAt:e.receivedAt,data:e.data}, null, 2)).join('\n\n') || 'No events found.';
          events.hidden = false;
          button.textContent = 'Hide events';
        } catch (error) {
          events.textContent = `Could not load events: ${error.message || error}`;
          events.hidden = false;
          button.textContent = 'Hide events';
        } finally { button.disabled = false; }
      });
      item.append(summary, meta, button, events);
      list.appendChild(item);
    }
  } catch (error) {
    status.textContent = `SQLite history unavailable: ${error.message || error}. Check that the updated Node server is running.`;
  }
}
function telemetrySnapshot(extra = {}) { const now=performance.now(); return { camera: !!cameraStream, target: { ...selectedTarget, chosen: targetChosen }, selectorMode, adaptiveSelectorEnabled, arActive: !!xrSession, depthUsage: xrSession?.depthUsage || null, depthDataFormat: xrSession?.depthDataFormat || null, captureActive: measurementActive, captureState: $('measureState')?.textContent || '', latestDepthText: $('depthValue')?.textContent || '', sampleCount: sampleValues.length, timer: $('timer')?.textContent || '', arSessionStartedAt: arSessionWallStart, arSessionElapsedMs: arSessionStartedAt ? now-arSessionStartedAt : null, captureStartedAt: captureWallStart, captureElapsedMs: captureStartedAt ? now-captureStartedAt : null, captureRemainingMs: captureStartedAt ? Math.max(0,CAPTURE_MS-(now-captureStartedAt)) : null, xrFrameCount, result: $('resultDistance')?.textContent || '', ...extra }; }
const CAPTURE_MS = 10000, STABLE_MS = 800, POSITION_MOVE_M = 0.018, ROTATION_MOVE_DEG = 1.5, MIN_VALID_SAMPLES = 12;
const $status = (id, message) => { $(id).textContent = message; };

window.loadSQLiteSessionHistory = loadSQLiteSessionHistory;

async function startCamera() {
  if (cameraStream && cameraStream.active) return true;
  if (!navigator.mediaDevices?.getUserMedia) return $status('cameraStatus', 'Camera API unavailable. Open this page over HTTPS in a supported browser.');
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    window.depthvisionGeo?.start?.(); // v2.3: phone GPS = reference point, compass = north
    $('cameraPreview').srcObject = cameraStream; await $('cameraPreview').play();
    $('startCamera').disabled = true; $('stopCamera').disabled = false;
    // The HTML's overlay controls are only visible in this class; enable it once camera is live.
    document.body.classList.add('camera-live-fullscreen');
    $('cameraHint').textContent = 'Camera live — tick YOLO consent, then tap Start YOLO + AR Depth';
    const trackSettings = cameraStream.getVideoTracks()[0]?.getSettings?.() || {};
    $status('cameraStatus', 'Camera running. This preview helps you aim; the depth measurement is taken in the WebXR AR view.');
    sendTelemetry('camera_started', { trackSettings, ...telemetrySnapshot() });
    return true;
  } catch (e) { $status('cameraStatus', `Camera failed: ${e.message || e.name}. Check camera permission.`); sendTelemetry('camera_error', { name: e.name, message: e.message }); throw e; }
}
function stopCamera() {
  if (cameraStream) cameraStream.getTracks().forEach(t => t.stop());
  cameraStream = null; $('cameraPreview').srcObject = null;
  $('startCamera').disabled = false; $('stopCamera').disabled = true;
  $('targetMarker').hidden = true; $status('cameraStatus', 'Camera preview stopped.');
  $('cameraHint').textContent = 'Camera preview not started';
  sendTelemetry('camera_stopped', telemetrySnapshot());
}
$('startCamera').addEventListener('click', () => { startCamera().catch(() => {}); });
$('stopCamera').addEventListener('click', stopCamera);

// Keep the consent control shown on the camera overlay and the main GPU panel
// synchronized. multi-gpu-yolo-client.js checks #gpuYoloConsent specifically.
const cameraConsent = $('cameraGpuConsent');
const gpuConsent = $('gpuYoloConsent');
if (cameraConsent && gpuConsent) {
  cameraConsent.checked = gpuConsent.checked;
  cameraConsent.addEventListener('change', () => {
    gpuConsent.checked = cameraConsent.checked;
    gpuConsent.dispatchEvent(new Event('change', { bubbles: true }));
  });
  gpuConsent.addEventListener('change', () => {
    cameraConsent.checked = gpuConsent.checked;
  });
}

// Wire the controls rendered over the full-screen camera preview.
// FIX: orientation-diagnostics.js already routes #cameraStartFlowBtn -> #startFullFlow -> startMultiObjectDepth.
// A second direct listener here made one tap call navigator.xr.requestSession() twice
// (telemetry: paired ar_start_requested + ar_start_error 'already an active, immersive XRSession').
$('cameraEndARBtn')?.addEventListener('click', () => { endAR(); });
// v2.4.1: during immersive AR only the DOM overlay is visible/tappable, so End AR must live inside it.
$('overlayEndAR')?.addEventListener('click', e => { e.stopPropagation(); endAR(); });
$('cameraExitFullscreenBtn')?.addEventListener('click', () => {
  document.body.classList.remove('camera-live-fullscreen', 'landscape-mode');
});

function placeSelector(clientX, clientY) {
  const rect = $('arSelectorStage').getBoundingClientRect();
  selectedTarget.x = Math.max(0.08, Math.min(0.92, (clientX - rect.left) / rect.width));
  selectedTarget.y = Math.max(0.08, Math.min(0.92, (clientY - rect.top) / rect.height));
  targetChosen = true; selectorMode = 'manual'; adaptiveSelectorEnabled = false; updateSelector(); updateSelectorSizeUI();
  sendTelemetry('target_selected', { x: selectedTarget.x, y: selectedTarget.y, size: selectedTarget.size, selectorMode:'manual', aiAutoRepositionBlocked:true });
  $('targetStatus').textContent = `Square selected at ${(selectedTarget.x*100).toFixed(0)}% horizontal, ${(selectedTarget.y*100).toFixed(0)}% vertical. In AR, align this square with the target.`;
}
function updateSelector() {
  const m = $('targetMarker');
  const markerLabel = $('targetMarkerLabel'); if (markerLabel) markerLabel.textContent = selectedTargetLabel;
  const overlayLabel = $('overlayTargetLabel'); if (overlayLabel) overlayLabel.textContent = selectedTargetLabel; m.style.left = `${selectedTarget.x*100}%`; m.style.top = `${selectedTarget.y*100}%`; m.hidden = false;
  const stage = $('arSelectorStage').getBoundingClientRect();
  const markerPx = Math.max(44, Math.min(stage.width * 0.82, stage.width * selectedTarget.size));
  m.style.width = `${markerPx}px`; m.style.height = `${markerPx}px`;
  $('arSquare').style.left = `${selectedTarget.x*100}%`; $('arSquare').style.top = `${selectedTarget.y*100}%`;
  const arSizeVw = Math.max(22, Math.min(70, selectedTarget.size * 100));
  $('arSquare').style.width = `${arSizeVw}vw`; $('arSquare').style.height = `${arSizeVw}vw`;
  const overlaySquare = $('overlaySquare');
  if (overlaySquare) { overlaySquare.style.width = `${arSizeVw}vw`; overlaySquare.style.height = `${arSizeVw}vw`; }
}
// AI detector integration: receives normalized preview bounding boxes only.
// The preview and immersive WebXR view are separate coordinate spaces, so this is an aiming aid;
// users must visually confirm alignment in AR before capturing depth.
window.applyAIDetection = function(detection) {
  if (!detection || measurementActive || (targetChosen && selectorMode === 'manual') || !Number.isFinite(detection.x) || !Number.isFinite(detection.y) || !Number.isFinite(detection.width) || !Number.isFinite(detection.height)) return false;
  const label = String(detection.label || 'object').slice(0, 60);
  const cx = Math.max(0.08, Math.min(0.92, detection.x + detection.width / 2));
  const cy = Math.max(0.08, Math.min(0.92, detection.y + detection.height / 2));
  // Make a square that contains the full detected box where possible. If the
  // detector box is larger than the selector limit, tell the user to reframe.
  const requiredSize = Math.max(detection.width, detection.height) * 1.12;
  const size = Math.max(TARGET_MIN_SIZE, Math.min(TARGET_MAX_SIZE, requiredSize));
  const before = { x: selectedTarget.x, y: selectedTarget.y, size, label: selectedTargetLabel };
  selectedTarget.x = cx; selectedTarget.y = cy; selectedTarget.size = size; targetChosen = true;
  selectedTargetLabel = label + (Number.isFinite(detection.score) ? ` ${(detection.score*100).toFixed(0)}%` : '');
  selectedTargetScore = Number.isFinite(detection.score) ? detection.score : null;
  adaptiveSelectorEnabled = false; selectorMode = 'ai-detected';
  updateSelector(); updateSelectorSizeUI();
  const confidence = selectedTargetScore;
  const tooLarge = requiredSize > TARGET_MAX_SIZE;
  $('targetStatus').textContent = `YOLO target locked: ${label} (${confidence === null ? 'confidence unavailable' : (confidence*100).toFixed(0)+'%'}). ${tooLarge ? 'Object box exceeds selector limit; move closer or reframe.' : 'Keep this same object inside the AR selector before measuring.'}`;
  sendTelemetry('ai_object_detected', { label, score: confidence, bbox: { x: detection.x, y: detection.y, width: detection.width, height: detection.height }, selectorBefore: before, selectorAfter: { x: cx, y: cy, size }, processing: detection.source || 'on-device', imagesUploaded: detection.source === 'laptop-gpu' });
  window.dispatchEvent(new CustomEvent('depthvision-target-locked', { detail: { label, score: confidence, source: detection.source || 'on-device', selector: { ...selectedTarget } } }));
  return true;
};
window.getARCaptureActive = () => measurementActive;
window.getSelectedTarget = () => ({ ...selectedTarget, label: selectedTargetLabel, score: selectedTargetScore, chosen: targetChosen });
let dragging = false;
$('arSelectorStage').addEventListener('pointerdown', e => { if (measurementActive || multiObjectDepthMode) return; dragging = true; $('arSelectorStage').setPointerCapture?.(e.pointerId); placeSelector(e.clientX,e.clientY); });
$('arSelectorStage').addEventListener('pointermove', e => { if (dragging && !measurementActive) placeSelector(e.clientX,e.clientY); });
$('arSelectorStage').addEventListener('pointerup', () => { dragging = false; });
$('arSelectorStage').addEventListener('pointercancel', () => { dragging = false; });
$('selectCenter').addEventListener('click', () => { if (measurementActive) return; const r=$('arSelectorStage').getBoundingClientRect(); placeSelector(r.left+r.width/2,r.top+r.height/2); });
function updateSelectorSizeUI() {
  const slider = $('selectorSize');
  if (slider) slider.value = String(Math.round(selectedTarget.size * 100));
  const label = $('selectorSizeLabel'); if (label) label.textContent = `${Math.round(selectedTarget.size * 100)}%`;
  const mode = $('selectorModeStatus'); if (mode) mode.textContent = adaptiveSelectorEnabled
    ? 'Auto mode enabled. Selector adapts to valid depth-point counts.'
    : 'Manual override active. Automatic size changes are paused.';
}
$('selectorSize').addEventListener('input', e => {
  if (measurementActive) { e.target.value = String(Math.round(selectedTarget.size * 100)); return; }
  const before = selectedTarget.size;
  selectedTarget.size = Math.max(TARGET_MIN_SIZE, Math.min(TARGET_MAX_SIZE, Number(e.target.value) / 100));
  adaptiveSelectorEnabled = false; selectorMode = 'manual'; updateSelector(); updateSelectorSizeUI();
  sendTelemetry('selector_size_changed', { source: 'manual_slider', before, after: selectedTarget.size, selectorMode, adaptiveSelectorEnabled, reason: 'manual override pauses automatic adaptation' });
});
$('adaptiveSelector').addEventListener('change', e => {
  if (measurementActive) { e.target.checked = adaptiveSelectorEnabled; return; }
  adaptiveSelectorEnabled = !!e.target.checked; selectorMode = adaptiveSelectorEnabled ? 'automatic' : 'manual';
  updateSelectorSizeUI();
  sendTelemetry('selector_mode_changed', { selectorMode, adaptiveSelectorEnabled, selectorSize: selectedTarget.size, reason: adaptiveSelectorEnabled ? 'automatic adaptation enabled by user' : 'automatic adaptation disabled by user' });
});
updateSelectorSizeUI();

function median(values) { if (!values.length) return null; const a=[...values].sort((x,y)=>x-y),m=Math.floor(a.length/2); return a.length%2?a[m]:(a[m-1]+a[m])/2; }
function filteredMedian(values) {
  if (values.length < 3) return { value: median(values), kept: [...values] };
  const center=median(values), mad=median(values.map(v=>Math.abs(v-center)));
  const limit=Math.max(0.08,3*1.4826*(mad||0)); const kept=values.filter(v=>Math.abs(v-center)<=limit);
  return { value: median(kept), kept };
}
function resetCaptureForMovement() {
  if (!measurementActive) return;
  sendTelemetry('movement_detected_samples_reset', telemetrySnapshot({ discardedSamples: sampleValues.length }));
  sampleValues=[]; stableSince=0;
  $('depthValue').textContent='—'; $('sampleCount').textContent='0'; $('measureState').textContent='Movement detected'; $('resultDistance').textContent='—';
  $('resultQuality').textContent='Movement detected. Samples cleared; keep holding and stay still. The 10-second hold countdown continues.';
  $status('arStatus','Movement detected — samples cleared. Keep holding the target and steady the phone; the 10-second countdown continues.');
  $('overlayStatus').textContent='Movement detected · samples cleared · keep holding steady';
}

function poseMotion(pose) {
  const t=pose.transform,p=t.position,q=t.orientation; const cur={p:[p.x,p.y,p.z],q:[q.x,q.y,q.z,q.w]};
  if(!lastPose){lastPose=cur;return false;}
  const d=Math.hypot(cur.p[0]-lastPose.p[0],cur.p[1]-lastPose.p[1],cur.p[2]-lastPose.p[2]);
  const dot=Math.min(1,Math.abs(cur.q.reduce((s,v,i)=>s+v*lastPose.q[i],0)));
  const angle=2*Math.acos(dot)*180/Math.PI; lastPose=cur;
  return d>POSITION_MOVE_M || angle>ROTATION_MOVE_DEG;
}
function sampleDepthSquare(frame, pose) {
  const diag = {
    depthInfoAvailable: false, getterAvailable: false, rawFallbackUsed: false,
    depthWidth: null, depthHeight: null, rawValueToMeters: null,
    gridPoints: 0, validPoints: 0, zeroPoints: 0, invalidPoints: 0,
    outOfRangePoints: 0, transformOutOfBounds: 0, getterErrors: 0,
    selectorSize: Number(selectedTarget.size.toFixed(3)), selectorCenter: { x: selectedTarget.x, y: selectedTarget.y },
    adaptiveAction: 'none', reason: '', fullViewScanAttempted: false, fullViewValidPoints: 0
  };
  try {
    if (!pose?.views?.length) { diag.reason = 'viewer pose has no views'; return { values: [], diag }; }
    if (typeof frame.getDepthInformation !== 'function') { diag.reason = 'XRFrame.getDepthInformation is unavailable'; return { values: [], diag }; }
    const info = frame.getDepthInformation(pose.views[0]);
    if (!info) { diag.reason = 'getDepthInformation returned null for this frame'; return { values: [], diag }; }
    diag.depthInfoAvailable = true;
    diag.getterAvailable = typeof info.getDepthInMeters === 'function';
    diag.depthWidth = info.width ?? null; diag.depthHeight = info.height ?? null;
    diag.rawValueToMeters = info.rawValueToMeters ?? null;
    const half = selectedTarget.size / 2, coords = [];
    // Evenly sample a 9 x 9 grid inside the current selector. Wider selector = more spatial coverage.
    for (let gy = 0; gy < GRID_STEPS; gy++) for (let gx = 0; gx < GRID_STEPS; gx++) {
      const fx = GRID_STEPS === 1 ? 0.5 : gx / (GRID_STEPS - 1);
      const fy = GRID_STEPS === 1 ? 0.5 : gy / (GRID_STEPS - 1);
      coords.push([
        Math.max(0.001, Math.min(0.999, selectedTarget.x - half + fx * selectedTarget.size)),
        Math.max(0.001, Math.min(0.999, selectedTarget.y - half + fy * selectedTarget.size))
      ]);
    }
    diag.gridPoints = coords.length;
    const points = [];
    const classify = raw => {
      const v = Number(raw);
      if (!Number.isFinite(v)) { diag.invalidPoints++; return; }
      if (v === 0) { diag.zeroPoints++; return; }
      if (v <= 0.05 || v >= 20) { diag.outOfRangePoints++; return; }
      points.push(v);
    };
    if (diag.getterAvailable) {
      for (const [x,y] of coords) {
        try { classify(info.getDepthInMeters(x,y)); }
        catch (_) { diag.getterErrors++; diag.invalidPoints++; }
      }
    }
    // If the standard getter returns no usable points, inspect the exposed CPU buffer with the spec transform.
    if (!points.length && info.data && info.width > 0 && info.height > 0 && Number.isFinite(info.rawValueToMeters)) {
      const m = info.normDepthBufferFromNormView?.matrix;
      if (m && m.length >= 16) {
        diag.rawFallbackUsed = true;
        const raw = xrSession?.depthDataFormat === 'float32' ? new Float32Array(info.data)
          : xrSession?.depthDataFormat === 'luminance-alpha' ? new Uint16Array(info.data) : null;
        if (raw) {
          // The fallback pass gets its own counters so getter failures are not double-counted.
          diag.zeroPoints = 0; diag.invalidPoints = 0; diag.outOfRangePoints = 0; diag.getterErrors = 0;
          for (const [x,y] of coords) {
            const tx=m[0]*x+m[4]*y+m[12], ty=m[1]*x+m[5]*y+m[13], tw=m[3]*x+m[7]*y+m[15];
            const nx=tw?tx/tw:tx, ny=tw?ty/tw:ty;
            if (!Number.isFinite(nx)||!Number.isFinite(ny)||nx<0||nx>1||ny<0||ny>1) { diag.transformOutOfBounds++; continue; }
            const col=Math.min(info.width-1,Math.max(0,Math.floor(nx*info.width)));
            const row=Math.min(info.height-1,Math.max(0,Math.floor(ny*info.height)));
            const idx=row*info.width+col;
            if (idx < 0 || idx >= raw.length) { diag.invalidPoints++; continue; }
            classify(Number(raw[idx])*info.rawValueToMeters);
          }
        }
      } else if (m) diag.reason = 'depth buffer transform matrix has an unexpected format';
    }
    // Recovery for the common failure seen in field logs: the selector is still at
    // the default centre (targetChosen=false), while every point there is zero. Scan
    // the whole normalized view once using the WebXR getter and move to the centroid
    // of valid depth points. Never fabricate a distance; if the whole scan is zero,
    // the regular capture will correctly report insufficient data.
    if (!points.length && !targetChosen && !fullViewScanAttempted && diag.getterAvailable) {
      fullViewScanAttempted = true;
      diag.fullViewScanAttempted = true;
      const hits = [];
      for (let gy=0; gy<9; gy++) for (let gx=0; gx<9; gx++) {
        const x=0.05 + gx*0.1125, y=0.05 + gy*0.1125;
        try {
          const v=Number(info.getDepthInMeters(x,y));
          if (Number.isFinite(v) && v>0.05 && v<20) hits.push({x,y,v});
        } catch (_) {}
      }
      diag.fullViewValidPoints = hits.length;
      if (hits.length >= 3) {
        selectedTarget.x = hits.reduce((a,h)=>a+h.x,0)/hits.length;
        selectedTarget.y = hits.reduce((a,h)=>a+h.y,0)/hits.length;
        selectedTarget.size = Math.max(TARGET_MIN_SIZE, Math.min(0.30, selectedTarget.size));
        targetChosen = true;
        updateSelector(); updateSelectorSizeUI();
        sendTelemetry('full_view_depth_recovery', { validPoints:hits.length, center:{x:selectedTarget.x,y:selectedTarget.y}, selectorSize:selectedTarget.size, reason:'default selector region had no valid depth; relocated to valid-depth centroid' });
        diag.selectorCenter = {x:selectedTarget.x,y:selectedTarget.y};
        diag.selectorSize = Number(selectedTarget.size.toFixed(3));
        diag.reason = `Full-view recovery found ${hits.length} valid depth points; selector moved to their centroid. Recheck distance on next frame.`;
      } else {
        diag.reason = `No depth in selected region and full-view scan found ${hits.length} valid points. Keep a textured object in view, move phone slowly, and restart AR if this persists.`;
      }
    }
    diag.validPoints=points.length;
    if (!diag.reason.startsWith('Full-view recovery') && !diag.reason.startsWith('No depth in selected')) {
      diag.reason=points.length
        ? `${points.length}/${diag.gridPoints} valid grid points${diag.rawFallbackUsed?' (raw-buffer fallback)':''}`
        : `0/${diag.gridPoints} valid points; zero=${diag.zeroPoints}, invalid=${diag.invalidPoints}, out-of-range=${diag.outOfRangePoints}, transform-outside=${diag.transformOutOfBounds}`;
    }
    adaptSelectorSize(diag);
    diag.selectorSizeAfter = Number(selectedTarget.size.toFixed(3));
    diag.adaptiveAction = lastAdaptDirection;
    return { values: points, diag };
  } catch(e) {
    diag.reason=`${e.name||'Error'}: ${e.message||String(e)}`;
    $('depthDebug').textContent=`Depth read error: ${diag.reason}`;
    return { values: [], diag };
  }
}
function adaptSelectorSize(diag) {
  if (measurementActive) { lastAdaptDirection = 'selector locked during capture'; diag.reason += '; selector size/position locked during capture'; return; }
  if (!adaptiveSelectorEnabled) { lastAdaptDirection = 'manual override; adaptation paused'; diag.reason += '; manual override active'; return; }
  // Adapt at most once every 15 XR frames. Grow when the sample is mostly invalid;
  // gently shrink only when many points are valid, keeping a minimum target size.
  if (xrFrameCount - lastAdaptFrame < ADAPT_EVERY_FRAMES) return;
  lastAdaptFrame = xrFrameCount;
  const before = selectedTarget.size;
  if (diag.validPoints < 8 && selectedTarget.size < TARGET_MAX_SIZE) {
    selectedTarget.size = Math.min(TARGET_MAX_SIZE, selectedTarget.size + TARGET_GROW_STEP);
    lastAdaptDirection = selectedTarget.size > before ? 'expanded selector to seek valid depth' : 'selector at maximum';
  } else if (diag.validPoints >= 55 && selectedTarget.size > TARGET_MIN_SIZE) {
    selectedTarget.size = Math.max(TARGET_MIN_SIZE, selectedTarget.size - TARGET_SHRINK_STEP);
    lastAdaptDirection = selectedTarget.size < before ? 'reduced selector; enough valid points' : 'selector at minimum';
  } else {
    lastAdaptDirection = 'kept selector size';
  }
  if (selectedTarget.size !== before) {
    updateSelector(); updateSelectorSizeUI();
    sendTelemetry('adaptive_selector_changed', { before, after: selectedTarget.size, validPoints: diag.validPoints, gridPoints: diag.gridPoints, selectorMode, adaptiveSelectorEnabled, reason: diag.reason });
  }
}

function startMeasurement(source='ar-overlay') {
  if(!xrSession || measurementActive) return;
  measurementActive=true; finishingMeasurement=false; sampleValues=[]; captureStartedAt=performance.now(); captureDeadlineAt=captureStartedAt+CAPTURE_MS; captureWallStart=new Date().toISOString(); stableSince=0; lastPose=null; holdPointerId=null;
  $('depthValue').textContent='—'; $('sampleCount').textContent='0'; $('resultDistance').textContent='—';
  $('resultQuality').textContent='Holding target: collecting depth samples for 10 seconds…'; $('measureState').textContent='Hold to measure'; $('timer').textContent='10.0 s'; $('meterFill').style.width='0%';
  $('holdMeasure').disabled=true;
  $('selectorSize').disabled=true; $('adaptiveSelector').disabled=true;
  $('arDomOverlay').classList.add('capturing'); $('overlayHoldTitle').textContent='Keep holding the target'; $('overlayHoldText').textContent='Do not release until the countdown reaches zero.'; $('overlayCountdown').textContent='10.0 s'; $('overlayMeterFill').style.width='0%'; $('overlayStatus').textContent='Capture active · keep holding for 10 seconds';
  sendTelemetry('capture_started', telemetrySnapshot({ captureDurationMs: CAPTURE_MS, minimumRequiredSamples: MIN_VALID_SAMPLES, source, selectorLocked: true, selectorSizeAtCaptureStart: selectedTarget.size, selectorCenterAtCaptureStart: {x:selectedTarget.x,y:selectedTarget.y} }));
  $status('arStatus','10-second capture started by target touch. Keep holding and keep the phone steady. Releasing early cancels capture.');
  clearInterval(measurementTimer);
  measurementTimer=setInterval(()=>{
    if(!measurementActive||!captureStartedAt||!captureDeadlineAt)return;
    const now=performance.now(), elapsed=Math.max(0,now-captureStartedAt), rem=Math.max(0,captureDeadlineAt-now),pct=Math.min(100,elapsed/CAPTURE_MS*100);
    const text=`${(rem/1000).toFixed(1)} s`;
    $('timer').textContent=text; $('meterFill').style.width=`${pct}%`; $('overlayCountdown').textContent=text; $('overlayMeterFill').style.width=`${pct}%`;
    $('overlaySessionTime').textContent=`Session ${formatElapsed(arSessionStartedAt?performance.now()-arSessionStartedAt:0)}`;
    if(rem<=0)finishMeasurement(false);
  },50);
  sendTelemetry('capture_timer_started',{deadlineMs:CAPTURE_MS,deadlineAt:captureDeadlineAt,source});
}
function formatElapsed(ms){if(!Number.isFinite(ms)||ms<0)return '00:00.0';const sec=ms/1000;return `${String(Math.floor(sec/60)).padStart(2,'0')}:${String(Math.floor(sec%60)).padStart(2,'0')}.${Math.floor((sec%1)*10)}`;}
function cancelMeasurement(reason='Touch released before 10 seconds; capture cancelled.') {
  if(!measurementActive||finishingMeasurement)return;
  measurementActive=false; clearInterval(measurementTimer); measurementTimer=null; sampleValues=[]; captureStartedAt=0; captureDeadlineAt=0; captureWallStart=null; stableSince=0; holdPointerId=null;
  $('measureState').textContent='Capture cancelled'; $('sampleCount').textContent='0'; $('timer').textContent='10.0 s'; $('meterFill').style.width='0%'; $('overlayMeterFill').style.width='0%';
  $('overlayHoldTitle').textContent=multiObjectDepthMode?'Multi-object depth running':'Tap and hold the target'; $('overlayHoldText').textContent=multiObjectDepthMode?'YOLO boxes are measured independently. No selector or hold gesture is needed.':'Touch anywhere on the target and keep holding for 10 seconds.'; $('overlayCountdown').textContent='10.0 s'; $('overlayStatus').textContent=reason; $('arDomOverlay').classList.remove('capturing');
  $('holdMeasure').disabled=!xrSession; $('selectorSize').disabled=false; $('adaptiveSelector').disabled=false; $status('arStatus',reason+' AR session remains active.');
  sendTelemetry('capture_cancelled',telemetrySnapshot({reason}));
}
function finishMeasurement(manual=false) {
  if(!measurementActive||finishingMeasurement)return; finishingMeasurement=true; measurementActive=false; clearInterval(measurementTimer); measurementTimer=null;
  const captureElapsedMs=captureStartedAt?performance.now()-captureStartedAt:null;
  captureDeadlineAt=0;
  if (!manual) { $('meterFill').style.width='100%'; $('timer').textContent='0.0 s'; $('overlayMeterFill').style.width='100%'; $('overlayCountdown').textContent='0.0 s'; }
  $('measureState').textContent='Calculating…';
  const rawCount=sampleValues.length,{value,kept}=filteredMedian(sampleValues);
  if(value==null||kept.length<MIN_VALID_SAMPLES){$('resultDistance').textContent='—';$('measureState').textContent='Insufficient data';$('resultQuality').textContent=`Only ${kept.length} valid samples remained after filtering; at least ${MIN_VALID_SAMPLES} are required. No distance was invented.`;$status('arStatus','10-second hold ended, but there were not enough valid depth samples. AR depth will now stop; check diagnostics and try again.');$('overlayHoldTitle').textContent='Capture finished';$('overlayHoldText').textContent='Not enough valid depth samples for a distance result.';$('overlayStatus').textContent='10 seconds complete · insufficient valid depth';}
  else {const min=Math.min(...kept),max=Math.max(...kept),spread=max-min;const quality=kept.length>=40&&spread<0.15?'More stable estimate':'Estimate available; verify against a known distance';$('resultDistance').textContent=`${value.toFixed(2)} m`;$('resultQuality').textContent=`${quality}. ${kept.length} filtered samples from ${rawCount} raw samples; range ${min.toFixed(2)}–${max.toFixed(2)} m.`;$('measureState').textContent='Complete';$status('arStatus','10-second hold completed. Result calculated from real valid depth samples; ending AR session.');$('overlayHoldTitle').textContent='Capture complete';$('overlayHoldText').textContent=`Result: ${value.toFixed(2)} m. AR depth is stopping.`;$('overlayStatus').textContent='10 seconds complete · calculating finished · stopping AR depth';}
  $('holdMeasure').disabled=true; $('selectorSize').disabled=false; $('adaptiveSelector').disabled=false;
  const finalStatus=$('measureState').textContent;
  sendTelemetry('measurement_finished', telemetrySnapshot({ manual, finalStatus, rawSamples: rawCount, filteredSamples: kept.length, medianMeters: value, minimumRequired: MIN_VALID_SAMPLES, captureElapsedMs, captureStartedAt: captureWallStart, autoStopAR: !manual }));
  sendTelemetry(finalStatus==='Complete'?'measurement_complete':'measurement_incomplete',telemetrySnapshot({finalStatus,rawSamples:rawCount,filteredSamples:kept.length,medianMeters:value,captureElapsedMs}));
  captureStartedAt=0; captureWallStart=null; finishingMeasurement=false;
  if(!manual) setTimeout(()=>{ if(xrSession) endAR({fromCapture:true}); },350);
}

function sampleDepthForYoloBoxes(frame, pose) {
  const results = [];
  const depthApiAvailable = typeof frame?.getDepthInformation === 'function';
  let info = null;
  let depthError = null;
  if (pose?.views?.length && depthApiAvailable) {
    try { info = frame.getDepthInformation(pose.views[0]); }
    catch (error) { depthError = String(error?.message || error || 'getDepthInformation threw'); }
  }
  const canReadDepth = !!info && typeof info.getDepthInMeters === 'function';
  if (!pose?.views?.length || !canReadDepth) {
    const reason = !pose?.views?.length ? 'viewer-pose-unavailable'
      : !depthApiAvailable ? 'getDepthInformation-api-unavailable'
      : depthError ? `getDepthInformation-error: ${depthError}`
      : !info ? 'depth-information-null'
      : 'getDepthInMeters-api-unavailable';
    // Keep each YOLO detection visible with an explicit unavailable state. Never invent a distance.
    for (let index = 0; index < latestYoloDetections.length; index++) {
      const d = latestYoloDetections[index];
      const key = d.id || `${d.label}-${index}`;
      const record = { id:key, label:d.label || 'object', score:d.score,
        bbox:{x:d.x,y:d.y,width:d.width,height:d.height}, distanceMeters:null,
        validSamples:0, filteredSamples:0, totalSamples:25, reason, timestamp:Date.now() };
      multiObjectDepths.set(key, record);
      results.push(record);
    }
    lastDepthDiagForHealth = { mode:'multi-object-yolo', reason, poseAvailable:!!pose,
      viewCount:pose?.views?.length || 0, depthApiAvailable, depthInformationAvailable:!!info,
      depthReaderAvailable:!!info && typeof info.getDepthInMeters === 'function',
      depthDataFormat:xrSession?.depthDataFormat || null, detections:latestYoloDetections.length, validBoxes:0 };
    renderMultiObjectDepths(results);
    return results;
  }
  // Use a grid wholly inside each normalized YOLO box. Values are genuine WebXR depth samples.
  for (let index = 0; index < latestYoloDetections.length; index++) {
    const d = latestYoloDetections[index];
    const x0 = Math.max(0.005, Math.min(0.995, d.x));
    const y0 = Math.max(0.005, Math.min(0.995, d.y));
    const x1 = Math.max(x0 + 0.005, Math.min(0.999, d.x + d.width));
    const y1 = Math.max(y0 + 0.005, Math.min(0.999, d.y + d.height));
    const values = [];
    const steps = 5;
    // Sample only points inside the YOLO box. Reject zero, non-finite, and
    // implausible readings before robust outlier filtering.
    for (let gy = 0; gy < steps; gy++) for (let gx = 0; gx < steps; gx++) {
      const x = x0 + (x1 - x0) * ((gx + 0.5) / steps);
      const y = y0 + (y1 - y0) * ((gy + 0.5) / steps);
      try {
        const v = Number(info.getDepthInMeters(x, y));
        if (Number.isFinite(v) && v > 0.05 && v < 20) values.push(v);
      } catch (_) {}
    }
    // Median/MAD filtering helps suppress background and edge-depth outliers.
    // Require at least 3 valid in-box samples for a displayed distance; otherwise
    // report depth unavailable rather than presenting a fragile single-pixel result.
    const filtered = filteredMedian(values);
    const keptValues = filtered.kept.filter(v => Number.isFinite(v) && v > 0.05 && v < 20);
    const distance = keptValues.length >= 3 ? median(keptValues) : null;
    const key = d.id || `${d.label}-${index}`;
    let rangeMeters = null, worldPoint = null;
    if (distance != null && GeoM && pose.views[0].projectionMatrix && pose.views[0].transform?.matrix) {
      const cam = GeoM.cameraPointFromDepth((x0 + x1) / 2, (y0 + y1) / 2, distance, pose.views[0].projectionMatrix);
      rangeMeters = GeoM.rangeFromCameraPoint(cam);
      worldPoint = GeoM.transformPoint(pose.views[0].transform.matrix, cam);
    }
    const record = { id: key, label: d.label || 'object', score: d.score, bbox: { x: d.x, y: d.y, width: d.width, height: d.height }, distanceMeters: distance, rangeMeters, worldPoint, validSamples: values.length, filteredSamples: keptValues.length, totalSamples: steps * steps, reason: distance == null ? 'fewer-than-3-filtered-depth-samples' : null, timestamp: Date.now() };
    multiObjectDepths.set(key, record);
    results.push(record);
  }
  lastDepthDiagForHealth = { mode:'multi-object-yolo', reason:'depth-sampled', poseAvailable:true,
    viewCount:pose.views.length, depthApiAvailable:true, depthInformationAvailable:true,
    depthReaderAvailable:true, depthDataFormat:xrSession?.depthDataFormat || null,
    detections:results.length, validBoxes:results.filter(r=>r.distanceMeters!=null).length,
    boxes:results.map(r=>({label:r.label,validSamples:r.validSamples,filteredSamples:r.filteredSamples,
      totalSamples:r.totalSamples,distanceMeters:r.distanceMeters,reason:r.reason})) };
  renderMultiObjectDepths(results);
  return results;
}
function renderMultiObjectDepths(frameResults = null) {
  const now = performance.now();
  if (now - lastMultiDepthUiAt < 100) return;
  lastMultiDepthUiAt = now;
  const list = $('multiObjectDepthResults');
  if (!list) return;
  const detections = latestYoloDetections;
  if (!detections.length) { list.textContent = 'Waiting for YOLO detections…'; return; }
  list.replaceChildren();
  detections.forEach((d, index) => {
    const key = d.id || `${d.label}-${index}`;
    const rec = multiObjectDepths.get(key);
    const row = document.createElement('div'); row.className = 'multi-depth-row';
    const title = document.createElement('strong'); title.textContent = `${d.label || 'object'} · ${Math.round((d.score || 0) * 100)}%`;
    const distance = document.createElement('span');
    const live = liveDistance(key);
    distance.textContent = live ? `${(live.rangeMeters ?? live.meters).toFixed(2)} m` : 'Depth unavailable';
    const detail = document.createElement('small'); detail.textContent = rec
      ? `${rec.validSamples}/${rec.totalSamples} valid · ${rec.filteredSamples ?? rec.validSamples} after filtering${rec.reason ? ` · ${rec.reason}` : ''}`
      : 'Waiting for AR depth frame';
    row.append(title, distance, detail); list.appendChild(row);
  });
}
window.depthvisionSetYoloDetections = (detections) => {
  // Stable track ids: match each new box to the previous box with the same label and IoU >= 0.3.
  // (The YOLO client numbers boxes by score order, which can swap two chairs between frames.)
  const previous = latestYoloDetections, used = new Set();
  latestYoloDetections = (Array.isArray(detections) ? detections.slice(0, 8) : []).map(d => {
    let best = null, bestIoU = 0;
    for (const p of previous) {
      if (used.has(p.id) || p.label !== d.label) continue;
      const v = boxIoU(p, d); if (v > bestIoU) { bestIoU = v; best = p; }
    }
    const id = best && bestIoU >= 0.3 ? best.id : `${String(d.label || 'object').toLowerCase()}#${++nextTrackId}`;
    used.add(id);
    return { ...d, id };
  });
  const active = new Set(latestYoloDetections.map(d => d.id));
  for (const key of multiObjectDepths.keys()) if (!active.has(key)) multiObjectDepths.delete(key);
  for (const key of liveBuffers.keys()) if (!active.has(key)) liveBuffers.delete(key);
  renderYoloBoxes();
  renderMultiObjectDepths();
  sendTelemetry('yolo_multi_object_detections', { count: latestYoloDetections.length, detections: latestYoloDetections.map(d => ({id:d.id,label:d.label,score:d.score,bbox:{x:d.x,y:d.y,width:d.width,height:d.height}})) });
};
function renderArLiveOverlay(now) {
  const layer = $('arLiveBoxes'); if (!layer || !xrSession) return;
  if (now - lastArOverlayRenderAt < 100) return; lastArOverlayRenderAt = now;
  layer.replaceChildren();
  let shown = 0;
  // Labels must not hide the top bar: boxes touching the top get their label just below it.
  const topBarH = (document.querySelector('#arDomOverlay .ar-overlay-top')?.offsetHeight || 0) + 4;
  const layerH = layer.clientHeight || innerHeight;
  for (const d of latestYoloDetections) {
    const live = liveDistance(d.id, now);
    const box = document.createElement('div');
    const boxTopPx = d.y * layerH, labelAbove = boxTopPx - 34 >= topBarH;
    box.className = 'ar-live-box' + (live ? '' : ' nodepth') + (labelAbove ? '' : ' label-inside');
    box.style.left = `${d.x * 100}%`; box.style.top = `${d.y * 100}%`;
    box.style.width = `${d.width * 100}%`; box.style.height = `${d.height * 100}%`;
    const label = document.createElement('span'); label.className = 'ar-live-label';
    const lg = live ? liveGeo(d.id, now) : null, shownM = live ? (live.rangeMeters ?? live.meters) : null;
    label.textContent = `${d.label || 'object'} · ${live ? shownM.toFixed(2) + ' m' : 'depth…'}`;
    if (lg?.geo) {
      const sub = document.createElement('small'); sub.className = 'ar-live-sub';
      sub.textContent = `zameen ${lg.geo.groundMeters.toFixed(2)} m` + (lg.geo.bearingDeg != null ? ` · ${GeoM.compassName(lg.geo.bearingDeg)} ${Math.round(lg.geo.bearingDeg)}°` : '');
      label.appendChild(sub);
    }
    if (!labelAbove) label.style.top = `${Math.max(2, topBarH - boxTopPx)}px`;
    box.appendChild(label); layer.appendChild(box);
    if (live) shown++;
  }
  const hint = $('arDepthHint');
  if (hint) {
    const since = Math.max(lastAnyValidDepthAt, arSessionStartedAt || 0);
    let msg = '';
    if (!latestYoloDetections.length) msg = 'YOLO object dhoondh raha hai…';
    else if (!shown && now - since > WARMUP_HINT_MS) msg = 'Depth ban rahi hai — phone ko 10–15 cm left-right dheere hilao';
    hint.textContent = msg; hint.hidden = !msg;
  }
  // FIX v2.4.1: the session clock was only updated by the removed 10-second capture timer.
  const clock = $('overlaySessionTime'); if (clock && arSessionStartedAt) clock.textContent = `Session ${formatElapsed(now - arSessionStartedAt)}`;
  const st = $('overlayStatus');
  if (st) st.textContent = `Live depth · ${shown}/${latestYoloDetections.length} objects · v${APP_VERSION}`;
  // v2.4 demo panel: actual distance, direction and object lat/lon for each object.
  const panel = $('arObjectPanel');
  if (panel) {
    panel.replaceChildren();
    for (const d of latestYoloDetections.slice(0, 4)) {
      const lg = liveGeo(d.id, now), l = lg?.live, g = lg?.geo;
      const row = document.createElement('div'); row.className = 'ar-obj-row';
      const name = document.createElement('b'); name.textContent = d.label || 'object';
      const main = document.createElement('span');
      main.textContent = l ? `${(l.rangeMeters ?? l.meters).toFixed(2)} m` + (g?.bearingDeg != null ? ` · ${GeoM.compassName(g.bearingDeg)} ${Math.round(g.bearingDeg)}°` : '') : 'depth…';
      const coord = document.createElement('small');
      coord.textContent = g?.lat != null ? `${g.lat.toFixed(6)}, ${g.lon.toFixed(6)} ±${Math.round(g.uncertaintyM ?? 0)} m`
        : l ? (window.depthvisionGeo?.getFix?.() ? 'lat/lon: North calibrating…' : 'lat/lon: GPS waiting…') : '';
      row.append(name, main, coord); panel.appendChild(row);
    }
    panel.hidden = !latestYoloDetections.length;
  }
  const gs = $('geoStatus');
  if (gs) { const s = window.depthvisionGeo?.status?.() || { gps: 'off', heading: 'off' }; const y = yawOffset();
    gs.textContent = `GPS ${s.gps} · Compass ${s.heading} · North ${y ? 'ok ±' + Math.round(y.spreadDeg) + '°' : 'calibrating…'}${refSpaceType && refSpaceType !== 'local' ? ' · no gravity frame' : ''}`; }
}
function renderYoloBoxes() {
  const stage = $('arSelectorStage'); if (!stage) return;
  let layer = $('yoloBoundingBoxes');
  if (!layer) { layer = document.createElement('div'); layer.id = 'yoloBoundingBoxes'; layer.setAttribute('aria-label','YOLO object bounding boxes'); stage.appendChild(layer); }
  layer.replaceChildren();
  latestYoloDetections.forEach((d, index) => {
    const key = d.id || `${d.label}-${index}`;
    const box = document.createElement('div'); box.className = 'yolo-box';
    box.style.left = `${d.x * 100}%`; box.style.top = `${d.y * 100}%`; box.style.width = `${d.width * 100}%`; box.style.height = `${d.height * 100}%`;
    const label = document.createElement('span'); label.className = 'yolo-box-label';
    const rec = multiObjectDepths.get(key);
    const live = liveDistance(key);
    label.textContent = `${d.label || 'object'} ${(d.score * 100).toFixed(0)}% · ${live ? live.meters.toFixed(2)+' m' : '— m'}`;
    box.appendChild(label); layer.appendChild(box);
  });
}
function startMultiObjectDepth() {
  if (!cameraStream || !cameraStream.active || !$('cameraPreview')?.videoWidth) {
    // First tap is dedicated to getUserMedia permission. Ask for a second tap
    // to start immersive AR, because the permission prompt may consume the
    // browser's transient user activation required by navigator.xr.requestSession().
    $('fullFlowStatus').textContent = 'Camera permission maang rahe hain… Allow karo; camera preview aane ke baad Start YOLO + AR Depth dobara tap karo.';
    startCamera().then(ok => {
      if (ok) {
        $('fullFlowStatus').textContent = 'Camera ready. Ab Start YOLO + AR Depth dobara tap karo, phir AR permission allow karo.';
        $('cameraHint').textContent = 'Camera live — tap Start YOLO + AR Depth again to begin AR';
        sendTelemetry('camera_ready_waiting_for_ar_tap', telemetrySnapshot());
      }
    }).catch((error) => {
      $('fullFlowStatus').textContent = `Camera start nahi hua: ${error?.message || 'permission/device error'}. Chrome site settings mein Camera = Allow check karo.`;
      $('cameraHint').textContent = 'Camera failed — check Chrome camera permission';
    });
    return;
  }
  if (!$('gpuYoloConsent')?.checked) {
    $status('fullFlowStatus','Camera ready hai. Ab “Send camera frames to my laptop for YOLO” checkbox tick karo, phir Start YOLO + AR Depth dobara tap karo.');
    $('cameraGpuConsent')?.focus();
    return;
  }
  if (!navigator.xr) { $status('fullFlowStatus','Is browser mein WebXR available nahi hai. Camera preview chal sakta hai, lekin AR depth nahi.'); return; }
  multiObjectDepthMode = true;
  if (xrSession || arStarting) { $('gpuYoloStart')?.click(); return; } // FIX: AR already running/starting
  $('fullFlowStatus').textContent = 'Starting WebXR depth session and laptop YOLO…';
  // Call requestSession directly from this second user gesture.
  const arPromise = startAR(false);
  $('gpuYoloStart')?.click();
  arPromise.then(() => {
    if (xrSession) {
      const title = $('overlayHoldTitle'); if (title) title.textContent = 'Multi-object depth running';
      const hint = $('overlayHoldText'); if (hint) hint.textContent = 'YOLO boxes are measured independently. No selector or hold gesture is needed.';
      const overlayStatus = $('overlayStatus'); if (overlayStatus) overlayStatus.textContent = 'Live YOLO boxes + WebXR depth samples';
      $('fullFlowStatus').textContent = 'AR depth active. Har detected bounding box ka distance live update hoga.';
    }
  });
}

function onXRFrame(time,frame) {
  if(!xrSession||!frameLoopActive)return; xrSession.requestAnimationFrame(onXRFrame);
  const perfNow=performance.now(); xrFrameCount++;
  const frameTimeMs=lastFramePerf?perfNow-lastFramePerf:null; lastFramePerf=perfNow;
  if(Number.isFinite(frameTimeMs)&&frameTimeMs>0&&frameTimeMs<1000){frameDeltaSum+=frameTimeMs;frameDeltaCount++;}
  const pose=frame.getViewerPose(xrRefSpace);
  if (xrGL && xrLayer) {
    xrGL.bindFramebuffer(xrGL.FRAMEBUFFER, xrLayer.framebuffer); xrGL.clearColor(0,0,0,0); xrGL.clear(xrGL.COLOR_BUFFER_BIT | xrGL.DEPTH_BUFFER_BIT);
    if (pose) for (const view of pose.views) { const vp=xrLayer.getViewport(view); xrGL.viewport(vp.x,vp.y,vp.width,vp.height); xrGL.clear(xrGL.COLOR_BUFFER_BIT | xrGL.DEPTH_BUFFER_BIT); }
  }
  let sampled={values:[],diag:{depthInfoAvailable:false,reason:!pose?'viewer pose unavailable':'depth not sampled'}};
  let multiResults=[];
  if(multiObjectDepthMode && !pose?.views?.length){
    // FIX (Problem C): never report the previous frame's/session's distances when pose is missing.
    lastDepthDiagForHealth = { mode:'multi-object-yolo', reason:'viewer-pose-unavailable', poseAvailable:false,
      viewCount:0, detections:latestYoloDetections.length, validBoxes:0, boxes:[] };
  }
  if(pose?.views?.length){
    if (multiObjectDepthMode) {
      multiResults = sampleDepthForYoloBoxes(frame, pose);
      updateYawCalibration(pose.views[0], perfNow);
      for (const r of multiResults) if (r.distanceMeters != null) { pushLiveSample(r.id, r.distanceMeters, perfNow, r.rangeMeters, r.worldPoint); lastAnyValidDepthAt = perfNow; }
    }
    else { sampled=sampleDepthSquare(frame,pose); lastDepthDiagForHealth=sampled.diag; }
  }
  const vals=sampled.values||[], depthDiag=multiObjectDepthMode?(lastDepthDiagForHealth||{depthInfoAvailable:false,reason:'no YOLO boxes yet'}):(sampled.diag||{});
  if (multiObjectDepthMode) {
    const valid = multiResults.filter(r => r.distanceMeters != null);
    $('depthValue').textContent = valid.length ? `${valid.length}/${multiResults.length} boxes measured` : 'Waiting for depth';
    $('sampleCount').textContent = String(valid.reduce((n,r)=>n+r.validSamples,0));
    $('depthDebug').textContent = `Multi-object mode · ${multiResults.length} YOLO boxes · ${valid.length} with valid depth · WebXR ${xrSession?.depthDataFormat || 'depth format pending'}`;
    renderArLiveOverlay(perfNow);
  }
  const sessionElapsedMs=arSessionStartedAt?Math.max(0,perfNow-arSessionStartedAt):null;
  if (!multiObjectDepthMode) {
    if(vals.length){const v=median(vals);if(v!=null&&v>.05&&v<20){$('depthValue').textContent=`${v.toFixed(2)} m`; if(measurementActive) {sampleValues.push(v);$('sampleCount').textContent=String(sampleValues.length);} $('depthDebug').textContent=`Depth grid ${depthDiag.gridPoints||0} · valid ${depthDiag.validPoints||0} · zero ${depthDiag.zeroPoints||0} · invalid ${depthDiag.invalidPoints||0} · out-of-range ${depthDiag.outOfRangePoints||0} · selector ${(selectedTarget.size*100).toFixed(0)}% · ${depthDiag.depthWidth}×${depthDiag.depthHeight}${depthDiag.rawFallbackUsed?' · raw-buffer fallback':''}`;}}
    else $('depthDebug').textContent=`Depth unavailable · grid ${depthDiag.gridPoints||0} · valid 0 · zero ${depthDiag.zeroPoints||0} · invalid ${depthDiag.invalidPoints||0} · out-of-range ${depthDiag.outOfRangePoints||0} · selector ${(selectedTarget.size*100).toFixed(0)}% · ${depthDiag.reason||'no valid points'}`;
  }
  if(measurementActive){
    if(!pose){resetCaptureForMovement();}
    else if(poseMotion(pose)){resetCaptureForMovement();}
    else {
      const now=performance.now(); if(!stableSince)stableSince=now;
      if(now-stableSince>=STABLE_MS && $('measureState').textContent==='Hold to measure'){
        $('measureState').textContent='Measuring'; $('resultQuality').textContent='Phone stable; collecting depth samples.';
        $('overlayStatus').textContent='Phone stable · depth samples collecting';
      }
    }
  }
  if(perfNow-lastFrameSummaryAt>=1000){
    lastFrameSummaryAt=perfNow;
    const estimatedFps=frameDeltaCount?1000/(frameDeltaSum/frameDeltaCount):null;frameDeltaSum=0;frameDeltaCount=0;
    const liveDistances=multiObjectDepthMode?latestYoloDetections.map(o=>{const lg=liveGeo(o.id,perfNow);const l=lg?.live,g=lg?.geo;return{id:o.id,label:o.label,bbox:{x:o.x,y:o.y,width:o.width,height:o.height},meters:l?l.meters:null,zMeters:l?l.meters:null,rangeMeters:l?.rangeMeters??null,groundMeters:g?.groundMeters??null,heightMeters:g?.heightMeters??null,bearingDeg:g?.bearingDeg??null,eastMeters:g?.eastMeters??null,northMeters:g?.northMeters??null,lat:g?.lat??null,lon:g?.lon??null,uncertaintyM:g?.uncertaintyM??null,samplesInWindow:l?l.samples:0,ageMs:l?Math.round(l.ageMs):null};}):[];
    const gfix=window.depthvisionGeo?.getFix?.()||null, yo=yawOffset(), gh=window.depthvisionGeo?.getHeading?.()||null;
    const geoContext={referenceSpace:refSpaceType,phoneLat:gfix?.lat??null,phoneLon:gfix?.lon??null,gpsAccuracyM:gfix?.accuracy??null,gpsAgeMs:gfix?.ageMs??null,headingDeg:gh?.deg??null,headingSpreadDeg:gh?.spreadDeg??null,yawOffsetDeg:yo?.deg??null,yawOffsetSpreadDeg:yo?.spreadDeg??null,yawSamples:yo?.samples??0,phoneLocal,gravityCheck:lastGravityCheck};
    const d={appVersion:APP_VERSION,liveDistances,geoContext,frameCount:xrFrameCount,frameTimeMs,estimatedFps,sessionElapsedMs,poseAvailable:!!pose,viewCount:pose?.views?.length||0,depthUsage:xrSession?.depthUsage||null,depthDataFormat:xrSession?.depthDataFormat||null,validPixelsInFrame:vals.length,frameMedianMeters:vals.length?median(vals):null,rawDepthValuesMeters:vals.slice(0,25),depthDiagnostics:depthDiag,...telemetrySnapshot()};
    sendTelemetry('xr_frame_telemetry',d);
    window.dispatchEvent(new CustomEvent('ar-depth-telemetry',{detail:{event:'xr_frame_telemetry',clientTime:new Date().toISOString(),sessionId:telemetrySessionId,data:d}}));
  }
  if(measurementActive&&perfNow-lastDepthTelemetryAt>=1000){lastDepthTelemetryAt=perfNow;sendTelemetry(vals.length?'depth_sample':'depth_frame_diagnostic',telemetrySnapshot({frameCount:xrFrameCount,sessionElapsedMs,frameTimeMs,estimatedFps:frameDeltaCount?1000/(frameDeltaSum/Math.max(1,frameDeltaCount)):null,poseAvailable:!!pose,validPixelsInFrame:vals.length,frameMedianMeters:vals.length?median(vals):null,rawDepthValuesMeters:vals.slice(0,25),depthDiagnostics:depthDiag}));}
}
async function startAR(autoMeasure=false) {
  if(!navigator.xr){$status('arStatus','WebXR unavailable. Use HTTPS in a compatible browser.');return;}
  // FIX: ignore duplicate start requests while a session exists or is being created. Without this,
  // the failing second call's catch block could also end the first, healthy session.
  if(xrSession||arStarting){sendTelemetry('ar_start_ignored_duplicate',{arActive:!!xrSession,arStarting});return;}
  // Clear previous session's AR depth measurements (incl. smoothing buffers and diagnostics).
    multiObjectDepths.clear(); liveBuffers.clear(); lastDepthDiagForHealth = null; lastAnyValidDepthAt = 0; lastArOverlayRenderAt = 0; yawSamples = []; phoneLocal = null; lastGravityCheck = null; refSpaceType = null;
    lastMultiDepthUiAt = 0;
    renderYoloBoxes();
renderMultiObjectDepths();
  arStarting=true;
  try {
    const init={requiredFeatures:['depth-sensing'],optionalFeatures:['local-floor','local','dom-overlay'],domOverlay:{root:$('arDomOverlay')},depthSensing:{usagePreference:['cpu-optimized'],dataFormatPreference:['luminance-alpha','float32']}};
    sendTelemetry('ar_start_requested', { sessionMode: 'immersive-ar', init, ...telemetrySnapshot() });
    xrSession=await navigator.xr.requestSession('immersive-ar',init);
    // Create an XR-compatible WebGL context and XRWebGLLayer; without this, some runtimes
    // accept a session but stop delivering a useful immersive frame loop.
    xrGL=document.createElement('canvas').getContext('webgl',{xrCompatible:true,alpha:true,antialias:false});
    if(!xrGL) throw new Error('WebGL context unavailable');
    await xrGL.makeXRCompatible();
    xrLayer=new XRWebGLLayer(xrSession,xrGL,{alpha:true,depth:true,antialias:false});
    xrSession.updateRenderState({baseLayer:xrLayer});
    $('startAR').disabled=true; $('endAR').disabled=false;
    arSessionStartedAt=performance.now(); arSessionWallStart=new Date().toISOString(); $('arDomOverlay').hidden=false; $('overlaySessionTime').textContent='Session 00:00.0'; updateSelector(); $('overlayHoldTitle').textContent=multiObjectDepthMode?'Multi-object depth running':'Tap and hold the target'; $('overlayHoldText').textContent=multiObjectDepthMode?'YOLO boxes are measured independently. No selector or hold gesture is needed.':'Touch anywhere on the target and keep holding for 10 seconds.'; $('overlayCountdown').textContent='10.0 s'; $('overlayMeterFill').style.width='0%'; $('overlayStatus').textContent=multiObjectDepthMode?'AR active · waiting for YOLO boxes':'AR session active · waiting for target touch'; xrFrameCount=0; fullViewScanAttempted=false; lastFramePerf=0; frameDeltaSum=0; frameDeltaCount=0; lastFrameSummaryAt=0;
    try{xrRefSpace=await xrSession.requestReferenceSpace('local');refSpaceType='local';}catch(_){xrRefSpace=await xrSession.requestReferenceSpace('viewer');refSpaceType='viewer';}
    $('depthDebug').textContent=`Session depth format: ${xrSession.depthDataFormat||'browser-selected'}; usage: ${xrSession.depthUsage||'browser-selected'}; XR WebGL layer active.`;
    sendTelemetry('ar_session_started', { depthUsage: xrSession.depthUsage || null, depthDataFormat: xrSession.depthDataFormat || null, enabledFeatures: xrSession.enabledFeatures ? [...xrSession.enabledFeatures] : null, referenceSpace: xrRefSpace?.type || 'local-or-viewer', sessionStartedAt: arSessionWallStart, ...telemetrySnapshot() });
    frameLoopActive=true; xrSession.addEventListener('end',onSessionEnd,{once:true}); xrSession.requestAnimationFrame(onXRFrame);
    $status('arStatus', multiObjectDepthMode ? 'AR depth active. Sampling every detected YOLO bounding box; no selector needed.' : (autoMeasure ? 'AR session active. Waiting for a stable AI target lock before automatic capture.' : 'AR session active. Touch and hold the target on the AR screen for 10 seconds to start data collection.'));
    window.dispatchEvent(new CustomEvent('depthvision-ar-ready'));
  } catch(e){window.dispatchEvent(new CustomEvent('depthvision-ar-failed',{detail:{name:e.name,message:e.message}}));sendTelemetry('ar_start_error', { name: e.name, message: e.message, ...telemetrySnapshot() });if(xrSession){try{await xrSession.end();}catch(_){}}xrSession=null;xrGL=null;xrLayer=null;$('startAR').disabled=false;$('endAR').disabled=true;$status('arStatus',`AR depth session could not start: ${e.message||e.name}. This browser/device may not expose WebXR depth sensing.`);$('cameraHint').textContent='AR depth unavailable — check compatibility';}
  finally{arStarting=false;}
}
async function endAR(options={}){if(measurementActive){if(options.fromCapture)finishMeasurement(true);else cancelMeasurement('AR session ended by user; active capture cancelled.');}$('holdMeasure').disabled=true;const s=xrSession;if(s){try{await s.end();}catch(_){}}onSessionEnd();}
function onSessionEnd(){
  // XRSession 'end' event and endAR() can both reach this handler; make cleanup idempotent.
  if (!xrSession && !arSessionStartedAt && !frameLoopActive) return;
  const finalSessionElapsedMs=arSessionStartedAt?performance.now()-arSessionStartedAt:null;
  sendTelemetry('ar_session_ended', telemetrySnapshot({sessionElapsedMs:finalSessionElapsedMs,sessionStartedAt:arSessionWallStart,sessionEndedAt:new Date().toISOString(),frameCount:xrFrameCount,lastDepthDiagnostics:lastDepthDiagForHealth}));
  arSessionStartedAt=0; arSessionWallStart=null;
  $('arDomOverlay').hidden=true; $('arDomOverlay').classList.remove('capturing');
  frameLoopActive=false; xrSession=null; xrRefSpace=null; xrGL=null; xrLayer=null; lastPose=null;
  if(measurementActive){measurementActive=false;clearInterval(measurementTimer);measurementTimer=null;captureStartedAt=0;captureDeadlineAt=0;captureWallStart=null;finishingMeasurement=false;$('timer').textContent='—';sendTelemetry('capture_aborted_session_end',{reason:'WebXR session ended while capture was active'});}
  // Keep live YOLO boxes/labels, but remove AR distances because they are no longer current.
  multiObjectDepths.clear(); liveBuffers.clear(); lastDepthDiagForHealth=null;
  { const l=$('arLiveBoxes'); if(l) l.replaceChildren(); const h=$('arDepthHint'); if(h) h.hidden=true; }
  lastMultiDepthUiAt=0;
  renderYoloBoxes();
  renderMultiObjectDepths();
  $('startAR').disabled=false; $('endAR').disabled=true; $('holdMeasure').disabled=true;
  $('selectorSize').disabled=false; $('adaptiveSelector').disabled=false;
  if(!['Complete','Stopped manually','Insufficient data','Capture cancelled'].includes($('measureState').textContent))$('measureState').textContent='Session ended';
  $status('arStatus','AR session ended. YOLO detections remain live; AR distances cleared until the next AR session.');
  const depthValue=$('depthValue'); if(depthValue) depthValue.textContent='AR inactive';
  const depthDebug=$('depthDebug'); if(depthDebug) depthDebug.textContent='AR session ended. Start AR again to calculate fresh WebXR depth distances.';
}
$('startAR').addEventListener('click',()=>{ if(!multiObjectDepthMode) startAR(false); else startMultiObjectDepth(); }); $('endAR').addEventListener('click',endAR); 
const arOverlay=$('arDomOverlay');
// v2.2: 10-second hold-to-measure removed. Live distances need no touch gesture.

// Unified one-button flow. requestSession is invoked immediately from the click handler
// (before any await) to preserve the browser's transient user activation requirement.
let fullFlowRunning = false;
function fullFlowStatus(message) { const el=$('fullFlowStatus'); if(el) el.textContent=message; }
function waitForEvent(name, timeoutMs) {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{window.removeEventListener(name,onEvent);reject(new Error(`${name} timed out after ${Math.round(timeoutMs/1000)} seconds`));},timeoutMs);
    function onEvent(event){clearTimeout(timer);window.removeEventListener(name,onEvent);resolve(event);}
    window.addEventListener(name,onEvent,{once:true});
  });
}
async function startFullMeasurementFlow() {
  if(fullFlowRunning) return;
  fullFlowRunning=true; const btn=$('startFullFlow'); if(btn) btn.disabled=true;
  fullFlowStatus('Step 1/4: requesting AR session and camera permission…');
  sendTelemetry('single_button_flow_started',telemetrySnapshot());
  // Register target listener before detection can start. AR request begins directly in this click turn.
  const targetPromise=waitForEvent('depthvision-target-locked',30000);
  targetPromise.catch(()=>{}); // avoid an unhandled timeout if AR/camera fails earlier
  const arPromise=startAR(true);
  const cameraPromise=startCamera();
  try {
    await Promise.all([arPromise,cameraPromise]);
    if(!xrSession) throw new Error('WebXR AR depth session did not start. Check browser/device support and permissions.');
    fullFlowStatus('Step 2/4: AR is active; loading object detector…');
    if($('gpuYoloConsent')?.checked) {
      fullFlowStatus('Step 2/4: consent enabled; starting laptop GPU YOLO. Camera frames will be sent to your laptop.');
      $('gpuYoloStart')?.click();
    } else {
      if(typeof window.startOnDeviceAI!=='function') throw new Error('On-device AI module is not ready. Reload the page and try again.');
      await window.startOnDeviceAI();
    }
    fullFlowStatus('Step 3/4: waiting for a stable object detection (up to 30 seconds)…');
    const targetEvent=await targetPromise;
    if(!xrSession) throw new Error('AR session ended before target lock.');
    fullFlowStatus(`Step 4/4: locked ${targetEvent.detail?.label||'target'}; starting 10-second depth capture automatically…`);
    sendTelemetry('single_button_target_locked', { ...targetEvent.detail, ...telemetrySnapshot() });
    startMeasurement('single-button-auto');
    fullFlowStatus('Capture running. Keep the phone steady and keep the same object aligned with the AR square until the countdown finishes.');
  } catch(e) {
    fullFlowStatus(`Flow stopped: ${e.message||e}. Check the status messages below. You can use the individual controls for diagnosis.`);
    sendTelemetry('single_button_flow_error',{name:e.name||'Error',message:e.message||String(e),...telemetrySnapshot()});
    if(measurementActive) cancelMeasurement('Single-button flow failed; capture cancelled.');
    if(xrSession) { try { await endAR(); } catch(_) {} }
  } finally { fullFlowRunning=false; if(btn) btn.disabled=false; }
}
$('startFullFlow')?.removeEventListener('click',startFullMeasurementFlow);
$('startFullFlow')?.addEventListener('click', startMultiObjectDepth);
// In multi-object mode the explicit AR button starts the same YOLO + depth workflow.
// startAR click handler is routed through startMultiObjectDepth above.
window.isDepthVisionARActive = () => !!xrSession;

loadSQLiteSessionHistory();
sendTelemetry('page_loaded', { appVersion: APP_VERSION, webXRAvailable: !!navigator.xr, mediaDevicesAvailable: !!navigator.mediaDevices?.getUserMedia, ...telemetrySnapshot() });
(async()=>{if(!window.isSecureContext)$status('supportStatus','Not secure. Use HTTPS or localhost.');else if(!navigator.xr)$status('supportStatus','WebXR not detected. Camera preview may work, but AR depth may not.');else{try{$status('supportStatus',await navigator.xr.isSessionSupported('immersive-ar')?'Immersive AR supported; depth samples still need to be available.':'Immersive AR not supported by this browser/device.');}catch(_){$status('supportStatus','Could not verify WebXR support.');}}})();

// A low-rate heartbeat makes the phone's connection label recover after transient tunnel failures
// and gives the laptop dashboard a fresh last-seen timestamp even when AR is idle.
setInterval(() => {
  if (document.visibilityState === 'visible') {
    sendTelemetry('client_heartbeat', telemetrySnapshot({ telemetryInFlight, onlineBeforeHeartbeat: telemetryOnline }));
  }
}, 5000);
