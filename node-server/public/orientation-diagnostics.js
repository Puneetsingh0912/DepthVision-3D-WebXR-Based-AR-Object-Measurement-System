(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const body = document.body;
  const stage = $('arSelectorStage');
  const orientationEl = $('orientationStatus');
  const diagEl = $('cameraOverlayDiagnostics');
  const state = { orientation: 'unknown', width: innerWidth, height: innerHeight, angle: 0, fullscreenCamera: false };
  function orientationName() {
    const type = screen.orientation?.type;
    if (type) return type.startsWith('landscape') ? 'landscape' : type.startsWith('portrait') ? 'portrait' : type;
    return innerWidth > innerHeight ? 'landscape' : 'portrait';
  }
  function updateOrientation(reason='resize') {
    const orient = orientationName();
    state.orientation = orient; state.width = innerWidth; state.height = innerHeight;
    state.angle = Number(screen.orientation?.angle ?? window.orientation ?? 0);
    body.classList.toggle('landscape-mode', orient === 'landscape');
    body.classList.toggle('portrait-mode', orient === 'portrait');
    if (orientationEl) orientationEl.textContent = `${orient.toUpperCase()} · ${innerWidth}×${innerHeight}`;
    emit('orientation_changed', { ...state, reason, screen: `${screen.width}x${screen.height}`, pixelRatio: devicePixelRatio });
  }
  function emit(event, data={}) {
    const detail = { event, timestamp: new Date().toISOString(), ...data };
    window.dispatchEvent(new CustomEvent('depthvision-orientation-diagnostic', { detail }));
    try {
      const key='depthvision.orientation.diagnostics.v1';
      const rows=JSON.parse(localStorage.getItem(key)||'[]'); rows.push(detail);
      localStorage.setItem(key, JSON.stringify(rows.slice(-500)));
    } catch (_) {}
  }
  function cameraDiagnostics() {
    const video=$('cameraPreview'); const stream=video?.srcObject;
    const track=stream?.getVideoTracks?.()[0]; const settings=track?.getSettings?.()||{};
    const ai=$('aiStatus')?.textContent||'YOLO waiting';
    const ar=$('arStatus')?.textContent||'AR depth idle';
    if (diagEl) diagEl.textContent = `${track?.readyState==='live'?'Camera live':'Camera idle'} · ${settings.width||video?.videoWidth||'—'}×${settings.height||video?.videoHeight||'—'} · ${latestDetectionCount()} YOLO objects · ${window.isDepthVisionARActive?.()?'AR depth active':'AR depth idle'}`;
  }
  function latestDetectionCount(){ return document.querySelectorAll('#yoloBoundingBoxes .yolo-box').length; }
  function enterCameraMode(){ body.classList.add('camera-live-fullscreen'); state.fullscreenCamera=true; updateOrientation('enter-full-camera'); emit('full_camera_enabled',{...state}); }
  function exitCameraMode(){ body.classList.remove('camera-live-fullscreen'); state.fullscreenCamera=false; updateOrientation('exit-full-camera'); emit('full_camera_disabled',{...state}); }
  $('cameraExitFullscreenBtn')?.addEventListener('click', exitCameraMode);
  $('cameraStartFlowBtn')?.addEventListener('click', () => $('startFullFlow')?.click());
  $('cameraEndARBtn')?.addEventListener('click', () => $('endAR')?.click());
  $('startCamera')?.addEventListener('click', () => { enterCameraMode(); setTimeout(cameraDiagnostics, 500); });
  $('stopCamera')?.addEventListener('click', () => { exitCameraMode(); setTimeout(cameraDiagnostics, 200); });
  $('startFullFlow')?.addEventListener('click', () => { enterCameraMode(); setTimeout(cameraDiagnostics, 500); });
  $('startAR')?.addEventListener('click', () => { enterCameraMode(); setTimeout(cameraDiagnostics, 500); });
  window.addEventListener('resize', () => { updateOrientation('window-resize'); cameraDiagnostics(); });
  window.addEventListener('orientationchange', () => { setTimeout(() => { updateOrientation('orientationchange'); cameraDiagnostics(); }, 180); });
  screen.orientation?.addEventListener?.('change', () => { updateOrientation('screen.orientation.change'); cameraDiagnostics(); });
  window.addEventListener('depthvision-yolo-detections', cameraDiagnostics);
  window.addEventListener('depthvision-ar-ready', cameraDiagnostics);
  window.addEventListener('depthvision-ar-failed', e => { emit('ar_failed',{detail:e.detail||{}}); cameraDiagnostics(); });
  window.addEventListener('depthvision-ar-diagnostics', e => { emit('ar_depth_diagnostics',e.detail||{}); cameraDiagnostics(); });
  window.addEventListener('depthvision-diagnostics-record', e => emit('app_diagnostic',e.detail||{}));
  document.addEventListener('visibilitychange', () => emit('visibility_changed',{visibilityState:document.visibilityState}));
  updateOrientation('initial-load');
  setInterval(cameraDiagnostics, 1500);
  window.depthVisionOrientationDiagnostics = { update: updateOrientation, enterCameraMode, exitCameraMode, snapshot: () => ({...state}) };
})();
