(() => {
  const $ = id => document.getElementById(id);
  const rows = [];
  let lastFrame = null;
  function setText(id, value) { const el=$(id); if(el) el.textContent = value; }
  function fmtElapsed(ms) { if(!Number.isFinite(ms)||ms<0)return '00:00.0'; const sec=ms/1000; return `${String(Math.floor(sec/60)).padStart(2,'0')}:${String(Math.floor(sec%60)).padStart(2,'0')}.${Math.floor((sec%1)*10)}`; }
  function renderFrame(e) {
    const d={...(e.data||{})}; lastFrame=d; // copy: do not mutate the event shared with the diagnostics logger
    setText('hArStatus', d.arActive ? 'Active' : (e.event==='ar_session_ended'?'Ended':'Not active'));
    setText('hSessionTime', fmtElapsed(d.sessionElapsedMs));
    setText('hCaptureTime', d.captureActive && Number.isFinite(d.captureElapsedMs) ? `${fmtElapsed(d.captureElapsedMs)} / ${fmtElapsed(d.captureRemainingMs)}` : '—');
    setText('hSessionStart', d.arSessionStartedAt ? new Date(d.arSessionStartedAt).toLocaleTimeString() : '—');
    setText('hFrames', Number(d.frameCount||0).toLocaleString());
    setText('hFps', Number.isFinite(d.estimatedFps) ? `${d.estimatedFps.toFixed(1)} fps` : '—');
    const diag={...(d.depthDiagnostics||{})};
    // v2.4: multi-object frames carry liveDistances; show boxes with depth and the first object's distance.
    const liveList=Array.isArray(d.liveDistances)?d.liveDistances:null;
    if(liveList){ const ok=liveList.filter(x=>Number.isFinite(x.meters)); d.validPixelsInFrame=ok.length; d.frameMedianMeters=ok.length?(ok[0].rangeMeters??ok[0].meters):null; if(diag.reason==='depth-sampled') diag.depthInfoAvailable=true; }
    setText('hDepthInfo', diag.depthInfoAvailable ? 'Available' : (diag.reason||'Waiting'));
    setText('hValidSamples', Number(d.validPixelsInFrame||0).toString());
    if(d.depthDiagnostics?.reason) setText('healthLastError', `Depth diagnostic: ${d.depthDiagnostics.reason} · grid ${diag.gridPoints ?? '—'} · valid ${diag.validPoints ?? d.validPixelsInFrame ?? 0} · zero ${diag.zeroPoints ?? '—'} · invalid ${diag.invalidPoints ?? '—'} · out-of-range ${diag.outOfRangePoints ?? '—'} · selector ${Number.isFinite(diag.selectorSizeAfter) ? Math.round(diag.selectorSizeAfter*100)+'%' : (Number.isFinite(diag.selectorSize) ? Math.round(diag.selectorSize*100)+'%' : '—')} · adaptive: ${diag.adaptiveAction || 'none'}`);
    const tr=document.createElement('tr');
    const values=[new Date(e.serverTime||e.clientTime||Date.now()).toLocaleTimeString(), Number.isFinite(d.frameTimeMs)?`${d.frameTimeMs.toFixed(1)} ms`:'—', d.poseAvailable?'Yes':'No', diag.depthInfoAvailable?(d.validPixelsInFrame?(liveList?`${d.validPixelsInFrame} object(s) with depth`:'Valid samples'):'No valid points'):(diag.reason||e.event), String(d.validPixelsInFrame??0), Number.isFinite(d.frameMedianMeters)?`${d.frameMedianMeters.toFixed(3)} m`:'—'];
    for(const v of values){const td=document.createElement('td');td.textContent=v;tr.appendChild(td);}
    rows.unshift(tr); if(rows.length>30)rows.pop();
    const tbody=$('healthFrameRows'); if(tbody){tbody.replaceChildren(...rows);}
  }
  // Phone-side health cards update from telemetry emitted by app.js.
  window.addEventListener('ar-depth-telemetry', e => renderFrame(e.detail));
  async function ping() {
    const pill=$('healthConnection'); if(!pill)return;
    try { const r=await fetch('/api/health',{cache:'no-store'}); if(!r.ok)throw new Error('HTTP '+r.status); const j=await r.json(); pill.textContent=`Server online · ${j.eventCount||0} events`;pill.className='health-pill online'; }
    catch(_){pill.textContent='Server offline';pill.className='health-pill offline';}
  }
  ping(); setInterval(ping,2500);
})();
