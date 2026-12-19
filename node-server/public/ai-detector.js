const $ = id => document.getElementById(id);
let detector = null, loopHandle = 0, lastInferenceAt = 0, lastVideoTime = -1, busy = false;
let lastBox = null, consistentCount = 0, aiActive = false;
const MIN_SCORE = 0.60, INFERENCE_INTERVAL_MS = 180, REQUIRED_CONSISTENT = 3;
const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite';
function status(text) { const el=$('aiStatus'); if(el) el.textContent=text; }
function sameBox(a,b) { if(!a||!b) return false; return Math.abs(a.x-b.x)<0.10 && Math.abs(a.y-b.y)<0.10 && Math.abs(a.width-b.width)<0.14 && Math.abs(a.height-b.height)<0.14 && a.label===b.label; }
async function startAI() {
  if (aiActive) return;
  const video=$('cameraPreview');
  if (!video || !video.srcObject || video.readyState < 2) { status('Start camera preview first, then start AI detection.'); return; }
  $('startAI').disabled=true; status('Loading on-device AI model… first start needs internet to download the model and runtime. No camera frames are uploaded.');
  try {
    const vision=await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm');
    const files=await vision.FilesetResolver.forVisionTasks(WASM);
    detector=await vision.ObjectDetector.createFromOptions(files, { baseOptions:{ modelAssetPath:MODEL, delegate:'CPU' }, runningMode:'VIDEO', maxResults:8, scoreThreshold:MIN_SCORE });
    aiActive=true; $('stopAI').disabled=false; status('AI ready. Detecting locally at about 5 FPS. Keep the desired object visible in the preview.');
    window.dispatchEvent(new CustomEvent('local-ai-status',{detail:{active:true, model:'EfficientDet-Lite0', delegate:'CPU', minScore:MIN_SCORE, inferenceIntervalMs:INFERENCE_INTERVAL_MS, requiredConsistent:REQUIRED_CONSISTENT, maxResults:8}}));
    loopHandle=requestAnimationFrame(tick);
  } catch(err) {
    detector?.close?.(); detector=null; aiActive=false; $('startAI').disabled=false; $('stopAI').disabled=true;
    status(`AI model failed to load: ${err?.message || err}. Manual selector remains available. Check internet access and reload.`);
    console.error('On-device AI init failed',err);
  }
}
function tick(now) {
  if(!aiActive) return;
  loopHandle=requestAnimationFrame(tick);
  const video=$('cameraPreview');
  if(!video || video.readyState<2 || video.paused || video.currentTime===lastVideoTime || now-lastInferenceAt<INFERENCE_INTERVAL_MS || busy) return;
  if(window.getARCaptureActive?.()) { status('AI paused during the 10-second depth capture so the selector stays locked.'); return; }
  lastVideoTime=video.currentTime; lastInferenceAt=now; busy=true;
  try {
    const result=detector.detectForVideo(video, now);
    const candidates=(result.detections||[]).map(d=>{
      const b=d.boundingBox, c=(d.categories||[]).slice().sort((a,b)=>b.score-a.score)[0];
      if(!b||!c||!Number.isFinite(c.score)||c.score<MIN_SCORE) return null;
      const vw=video.videoWidth||1, vh=video.videoHeight||1;
      return { x:Math.max(0,b.originX/vw), y:Math.max(0,b.originY/vh), width:Math.min(1,b.width/vw), height:Math.min(1,b.height/vh), label:c.categoryName||c.displayName||'object', score:c.score };
    }).filter(Boolean);
    // Prefer the confident object closest to the center, while avoiding tiny boxes.
    candidates.sort((a,b)=>((b.width*b.height)*0.4+b.score*0.6)-(a.width*a.height*0.4+a.score*0.6));
    window.dispatchEvent(new CustomEvent('depthvision-detections', { detail: { source: 'on-device-mediapipe', timestamp: new Date().toISOString(), inferenceMs: Math.round(performance.now() - now), video: { width: video.videoWidth || 0, height: video.videoHeight || 0, currentTime: video.currentTime }, candidateCount: candidates.length, candidates: candidates.map((d, index) => ({ temporaryId: `candidate-${index + 1}`, ...d })), minScore: MIN_SCORE, requiredConsistent: REQUIRED_CONSISTENT, consistentCount } }));
    const best=candidates[0];
    if(!best) { consistentCount=0; lastBox=null; status('AI running locally; no object above 60% confidence. Move closer or use the manual selector.'); return; }
    if(sameBox(lastBox,best)) consistentCount++; else consistentCount=1;
    lastBox=best;
    if(consistentCount>=REQUIRED_CONSISTENT) {
      const applied=window.applyAIDetection?.(best);
      status(`${best.label} · ${(best.score*100).toFixed(0)}% confidence · selector ${applied?'updated':'not changed (capture active)'}. Confirm alignment in AR before measuring.`);
    } else status(`Stabilizing detection ${consistentCount}/${REQUIRED_CONSISTENT}: ${best.label} ${(best.score*100).toFixed(0)}%.`);
  } catch(err) { window.dispatchEvent(new CustomEvent('depthvision-ai-error', { detail: { timestamp: new Date().toISOString(), name: err?.name || 'Error', message: err?.message || String(err) } })); status(`AI frame error: ${err?.message||err}. You can continue with manual selection.`); }
  finally { busy=false; }
}
function stopAI() {
  aiActive=false; if(loopHandle) cancelAnimationFrame(loopHandle); loopHandle=0;
  try { detector?.close?.(); } catch {} detector=null; busy=false; lastBox=null; consistentCount=0;
  $('startAI').disabled=!($('cameraPreview')?.srcObject); $('stopAI').disabled=true;
  status('AI detection stopped. Manual selector is available.');
  window.dispatchEvent(new CustomEvent('local-ai-status',{detail:{active:false, model:'EfficientDet-Lite0', delegate:'CPU'}}));
}
window.stopOnDeviceAI = stopAI;
window.startOnDeviceAI = startAI;
$('startAI')?.addEventListener('click',startAI);
$('stopAI')?.addEventListener('click',stopAI);
$('startCamera')?.addEventListener('click',()=>{ const wait=()=>{ if($('cameraPreview')?.srcObject) $('startAI').disabled=false; else setTimeout(wait,150); }; wait(); });
$('stopCamera')?.addEventListener('click',stopAI);
window.addEventListener('pagehide',stopAI);
