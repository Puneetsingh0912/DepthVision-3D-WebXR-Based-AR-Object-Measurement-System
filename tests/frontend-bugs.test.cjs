// Frontend regression test (fake WebXR + jsdom). Run: cd tests && npm install && node frontend-bugs.test.cjs
// Reproduces the two bugs seen in the SQLite telemetry using a fake WebXR runtime.
const { JSDOM } = require('jsdom');
const fs = require('fs'); const path = require('path');
const dir = process.argv[2] || path.join(__dirname, '..', 'node-server', 'public');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, '');
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://localhost/' });
const w = dom.window;
const events = [];
w.isSecureContext = true;
w.fetch = async (url, opt) => { if (url === '/api/telemetry') { const b = JSON.parse(opt.body); events.push(b.event); if (b.event==='xr_frame_telemetry') global.lastXR=b.data; if (b.event==='page_loaded') global.appVer=b.data.appVersion; } return { ok: true, status: 200, json: async () => ({ sessions: [] }), text: async () => '' }; };
let active = null, requestCalls = 0;
class FakeSession extends w.EventTarget {
  constructor(){ super(); this.depthUsage='cpu-optimized'; this.depthDataFormat='luminance-alpha'; }
  updateRenderState(){} requestAnimationFrame(){ return 1; }
  async requestReferenceSpace(){ return { type:'local' }; }
  async end(){ active = null; this.dispatchEvent(new w.Event('end')); }
}
Object.defineProperty(w.navigator, 'xr', { value: {
  isSessionSupported: async () => true,
  requestSession: async () => { requestCalls++; if (active) { const e = new Error("There is already an active, immersive XRSession."); e.name='InvalidStateError'; throw e; } active = new FakeSession(); return active; }
}});
w.XRWebGLLayer = function(){ this.framebuffer = null; this.getViewport = () => ({x:0,y:0,width:1,height:1}); };
w.HTMLCanvasElement.prototype.getContext = () => ({ makeXRCompatible: async () => {}, bindFramebuffer(){}, clearColor(){}, clear(){}, viewport(){}, FRAMEBUFFER:0, COLOR_BUFFER_BIT:0, DEPTH_BUFFER_BIT:0 });
const stream = { active: true, getTracks: () => [], getVideoTracks: () => [{ getSettings: () => ({}) }] };
let geoCb = null;
Object.defineProperty(w.navigator, 'geolocation', { value: { watchPosition: (ok) => { geoCb = ok; return 1; }, clearWatch() {} } });
w.navigator.mediaDevices = { getUserMedia: async () => stream };
Object.defineProperty(w.HTMLMediaElement.prototype, 'play', { value: async () => {} });
Object.defineProperty(w.HTMLVideoElement.prototype, 'videoWidth', { get: () => 480 });
Object.defineProperty(w.HTMLMediaElement.prototype, 'readyState', { get: () => 4 });
w.Element.prototype.setPointerCapture = () => {};
for (const f of ['geo-math.js','geo-sensors.js','app.js','multi-gpu-yolo-client.js','orientation-diagnostics.js']) { const s = w.document.createElement('script'); s.textContent = fs.readFileSync(path.join(dir, f), 'utf8') + (f==='app.js' ? '\nwindow.__mA = () => measurementActive; window.__dets = () => latestYoloDetections;' : ''); w.document.body.appendChild(s); }
const $ = id => w.document.getElementById(id);
const tick = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  await w.startCamera(); console.log('status:', $('fullFlowStatus').textContent);
  $('gpuYoloConsent').checked = true;
  // Bug 1: tap the floating full-camera "Start YOLO + AR Depth" button once.
  $('cameraStartFlowBtn').click(); await tick(50); console.log('status after tap:', $('fullFlowStatus').textContent);
  const startErrors = events.filter(e => e === 'ar_start_error').length;
  console.log(`[Bug1] one tap -> requestSession calls=${requestCalls}, ar_start_error=${startErrors}`);
  // Bug 2: with exactly one healthy AR session, touch the AR overlay once.
  if (active) await active.end(); await tick(20);
  await w.startAR(false); await tick(20);
  console.log(`[Bug2] AR active before touch=${w.isDepthVisionARActive()}`);
  $('arDomOverlay').dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true }));
  await tick(20);
  const captured = events.includes('capture_started');
  console.log(`[Bug2] AR overlay touch in multi-object mode -> legacy 10s capture started=${captured}, measurementActive=${w.__mA()}`);
  // fast-forward: let the 10 s capture timer run out
  if (w.__mA()) { await new Promise(r => setTimeout(r, 10400)); console.log(`[Bug2] after 10 s: result="${$('measureState').textContent}", AR still active=${w.isDepthVisionARActive()}`); }
  // Fix 4: per-box depth diagnostics in xr_frame_telemetry
  w.depthvisionSetYoloDetections([{label:'bottle',score:0.9,x:0.4,y:0.1,width:0.2,height:0.8}]);
  const frame={getViewerPose:()=>({views:[{}],transform:{position:{x:0,y:0,z:0},orientation:{x:0,y:0,z:0,w:1}}}),getDepthInformation:()=>({getDepthInMeters:()=>0.85})};
  await tick(1100); w.onXRFrame(0, frame);
  const d=global.lastXR?.depthDiagnostics;
  console.log(`[Diag] xr_frame_telemetry reason=${d?.reason}, validBoxes=${d?.validBoxes}, box0=${JSON.stringify(d?.boxes?.[0])}`);
  // ---- v2.2 live mode tests ----
  const label = () => [...w.document.querySelectorAll('#arLiveBoxes .ar-live-label')].map(e => e.textContent);
  const hintText = () => $('arDepthHint').hidden ? '(hidden)' : $('arDepthHint').textContent;
  const depthFrame = v => ({getViewerPose:()=>({views:[{}],transform:{position:{x:0,y:0,z:0},orientation:{x:0,y:0,z:0,w:1}}}),getDepthInformation:()=>({getDepthInMeters:()=>v})});
  const noPose = {getViewerPose:()=>null,getDepthInformation:()=>null};
  const zeroDepth = depthFrame(0);
  for (let i = 0; i < 5; i++) { w.onXRFrame(0, depthFrame(0.95 + i*0.01)); await tick(30); }
  await tick(120); w.onXRFrame(0, depthFrame(0.97));
  console.log(`[Live] AR overlay labels: ${JSON.stringify(label())}`);
  await tick(1100); w.onXRFrame(0, noPose); await tick(120); w.onXRFrame(0, noPose);
  console.log(`[Live] after 1.1 s with no pose: labels=${JSON.stringify(label())}`);
  await tick(1100); w.onXRFrame(0, noPose);
  console.log(`[ProblemC] telemetry reason with no pose=${global.lastXR?.depthDiagnostics?.reason}, validBoxes=${global.lastXR?.depthDiagnostics?.validBoxes}, live=${JSON.stringify(global.lastXR?.liveDistances?.map(x=>x.meters))}`);
  for (let i = 0; i < 3; i++) { w.onXRFrame(0, zeroDepth); await tick(150); }
  console.log(`[ProblemA] hint with pose but empty depth: "${hintText()}"`);
  w.depthvisionSetYoloDetections([{label:'chair',score:0.9,x:0.1,y:0.3,width:0.2,height:0.5},{label:'chair',score:0.8,x:0.6,y:0.3,width:0.2,height:0.5}]);
  const ids1 = w.eval ? null : null;
  const before = global.lastIds = null;
  w.depthvisionSetYoloDetections([{label:'chair',score:0.95,x:0.61,y:0.3,width:0.2,height:0.5},{label:'chair',score:0.7,x:0.11,y:0.3,width:0.2,height:0.5}]);
  console.log(`[Tracking] score order swapped -> ids still follow position: ${JSON.stringify(w.__dets().map(d=>d.id+'@x'+d.x))}`);
  console.log(`[Timer] legacy capture after overlay touch: ${(() => { $('arDomOverlay').dispatchEvent(new w.MouseEvent('pointerdown',{bubbles:true})); return events.includes('capture_started'); })()}`);
  console.log(`[Version] page_loaded appVersion sent: ${global.appVer}`);
  // ---- v2.3 geo tests: phone = reference point ----
  const LAT = 28.4595, LON = 77.0266;
  geoCb({ coords: { latitude: LAT, longitude: LON, accuracy: 4, altitude: null }, timestamp: Date.now() });
  const DEGR = Math.PI / 180, f = 1 / Math.tan(30 * DEGR), aspect = 393 / 873;
  const P = new Float32Array(16); P[0] = f / aspect; P[5] = f; P[10] = -1.0002; P[11] = -1; P[14] = -0.02;
  const I = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  const compass = (alpha) => { const e = new w.Event('deviceorientation'); Object.assign(e, { alpha, beta: 90, gamma: 0, absolute: true }); w.dispatchEvent(e); };
  const geoFrame = (z) => ({ getViewerPose: () => ({ views: [{ projectionMatrix: P, transform: { matrix: I } }], transform: { position: {x:0,y:0,z:0}, orientation: {x:0,y:0,z:0,w:1} } }),
                             getDepthInformation: () => ({ getDepthInMeters: () => z }) });
  // Box centred on screen, Z-depth 2.00 m; camera faces EAST (alpha 270)
  w.depthvisionSetYoloDetections([{ label: 'bottle', score: 0.9, x: 0.45, y: 0.3, width: 0.1, height: 0.4 }]);
  for (let i = 0; i < 15; i++) { compass(270); w.onXRFrame(0, geoFrame(2.0)); await tick(20); }
  await tick(1050); compass(270); w.onXRFrame(0, geoFrame(2.0)); await tick(150); compass(270); w.onXRFrame(0, geoFrame(2.0));
  const L1 = global.lastXR?.liveDistances?.[0], C1 = global.lastXR?.geoContext;
  console.log(`[Geo1] centre, Z 2.00, facing East -> AR label ${JSON.stringify(label())}`);
  console.log(`[Geo1] range ${L1?.rangeMeters?.toFixed(3)} ground ${L1?.groundMeters?.toFixed(3)} bearing ${L1?.bearingDeg?.toFixed(1)} E ${L1?.eastMeters?.toFixed(3)} N ${L1?.northMeters?.toFixed(3)}`);
  const expLon = LON + 2 / (6371000 * Math.cos(LAT * DEGR)) / DEGR;
  console.log(`[Geo1] object lat ${L1?.lat?.toFixed(7)} (phone ${LAT}) lon ${L1?.lon?.toFixed(7)} (expected ${expLon.toFixed(7)}) ±${L1?.uncertaintyM?.toFixed(1)} m; yaw offset ${C1?.yawOffsetDeg?.toFixed(1)}`);
  // Box near right edge: Z 2.00 m -> range > 2, bearing a bit right of East (towards SE)
  w.depthvisionSetYoloDetections([{ label: 'chair', score: 0.9, x: 0.80, y: 0.3, width: 0.1, height: 0.4 }]);
  for (let i = 0; i < 15; i++) { compass(270); w.onXRFrame(0, geoFrame(2.0)); await tick(20); }
  await tick(1050); compass(270); w.onXRFrame(0, geoFrame(2.0));
  const L2 = global.lastXR?.liveDistances?.[0];
  const ang = Math.atan((2 * 0.85 - 1) / P[0]) / DEGR;
  console.log(`[Geo2] right edge (u=0.85, ${ang.toFixed(1)} deg): Z ${L2?.zMeters?.toFixed(3)} -> range ${L2?.rangeMeters?.toFixed(3)} (expected ${(2 / Math.cos(ang * DEGR)).toFixed(3)}), bearing ${L2?.bearingDeg?.toFixed(1)} (expected ${(90 + ang).toFixed(1)})`);
  console.log(`[Panel] AR object panel rows: ${JSON.stringify([...w.document.querySelectorAll('#arObjectPanel .ar-obj-row')].map(r => r.textContent))}`);
  console.log(`[Geo] overlay status: "${$('geoStatus').textContent}"`);
  process.exit(0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
