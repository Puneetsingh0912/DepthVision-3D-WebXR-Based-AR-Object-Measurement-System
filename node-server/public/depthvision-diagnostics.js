/* DepthVision Diagnostics v1 - metadata only; never records raw camera frames. */
(() => {
  'use strict';
  const KEY = 'depthvision.diagnostics.v1';
  const MAX_RECORDS = 12000;
  const records = [];
  const startedAt = new Date().toISOString();
  let seq = 0;
  const safe = value => {
    try { return JSON.parse(JSON.stringify(value, (k, v) => {
      if (typeof v === 'number' && !Number.isFinite(v)) return null;
      if (v instanceof Error) return { name: v.name, message: v.message };
      return v;
    })); } catch { return String(value); }
  };
  function emit(event, data = {}, step = inferStep(event)) {
    const record = {
      schema: 'depthvision-diagnostics-v1', seq: ++seq,
      timestamp: new Date().toISOString(), elapsedMs: Math.round(performance.now()),
      sessionId: sessionId, event, step,
      device: { userAgent: navigator.userAgent, platform: navigator.platform, language: navigator.language,
        screen: `${screen.width}x${screen.height}`, viewport: `${innerWidth}x${innerHeight}`,
        pixelRatio: devicePixelRatio, secureContext: isSecureContext,
        xrSupported: !!navigator.xr, memoryGB: navigator.deviceMemory || null,
        hardwareConcurrency: navigator.hardwareConcurrency || null },
      data: safe(data)
    };
    records.push(record);
    if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS);
    persistSoon(); // FIX: was JSON.stringify(all 12k records) every 5 events on the phone's main thread
    return record;
  }
  let lastPersistAt = 0, persistTimer = null;
  const PERSIST_EVERY_MS = 10000, PERSIST_MAX = 2000;
  function persistNow() { persistTimer = null; lastPersistAt = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(records.slice(-PERSIST_MAX))); } catch (_) {} }
  function persistSoon() { if (persistTimer) return; persistTimer = setTimeout(persistNow, Math.max(0, PERSIST_EVERY_MS - (Date.now() - lastPersistAt))); }
  addEventListener('pagehide', () => { if (persistTimer) { clearTimeout(persistTimer); persistNow(); } });
  function inferStep(event) {
    if (/camera/.test(event)) return 'camera';
    if (/ai|detection|candidate|gpu|yolo/.test(event)) return 'ai';
    if (/selector|target|lock|unlock|retarget/.test(event)) return 'selector';
    if (/ar_|xr_|depth|pose/.test(event)) return 'depth';
    if (/capture|measurement|result/.test(event)) return 'capture';
    if (/error|exception|unhandled|rejection/.test(event)) return 'errors';
    return 'flow';
  }
  const sessionId = (globalThis.crypto?.randomUUID?.() || `dv-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const download = (format) => {
    const rows = records.slice();
    let content, mime, ext;
    if (format === 'csv') {
      const cols = ['timestamp','elapsedMs','sessionId','seq','step','event','device','data'];
      const q = v => '"' + String(v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : v)).replace(/"/g,'""') + '"';
      content = [cols.join(','), ...rows.map(r => cols.map(k => q(r[k])).join(','))].join('\r\n'); mime='text/csv;charset=utf-8'; ext='csv';
    } else { content = rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''); mime='application/x-ndjson;charset=utf-8'; ext='jsonl'; }
    const blob = new Blob([content], {type:mime}); const url=URL.createObjectURL(blob); const a=document.createElement('a');
    a.href=url; a.download=`depthvision-diagnostics-${new Date().toISOString().replace(/[:.]/g,'-')}.${ext}`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),1500);
    emit('diagnostics_exported', { format, exportedRecords: rows.length }, 'flow');
  };
  function panel() {
    if (document.getElementById('dvDiagnosticsPanel')) return;
    const section=document.createElement('section'); section.id='dvDiagnosticsPanel'; section.className='panel';
    section.style.cssText='position:relative;z-index:2;margin:12px 0;padding:14px;border:2px solid #3a6b8b;border-radius:12px;background:#f6fbff;color:#102334';
    section.innerHTML=`<h2 style="margin:0 0 8px">DepthVision Test Diagnostics</h2>
      <p style="margin:0 0 8px">Metadata-only local log. Camera images/video are not stored by this diagnostic logger.</p>
      <p id="dvDiagSummary" aria-live="polite">Diagnostics initializing…</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" id="dvDownloadJsonl">Download JSONL</button><button type="button" id="dvDownloadCsv">Download CSV</button><button type="button" id="dvClearLogs">Clear local logs</button></div>
      <p style="font-size:12px;margin-bottom:0">Includes detection candidates, confidence, boxes, inference time, selector changes, lock events, AR/depth telemetry, capture result, API status and errors.</p>`;
    const anchor=document.getElementById('diagnosticExportPanel') || document.getElementById('healthDashboard') || document.querySelector('main') || document.body;
    anchor.parentNode.insertBefore(section, anchor);
    section.querySelector('#dvDownloadJsonl').addEventListener('click',()=>download('jsonl'));
    section.querySelector('#dvDownloadCsv').addEventListener('click',()=>download('csv'));
    section.querySelector('#dvClearLogs').addEventListener('click',()=>{ records.length=0; seq=0; try{localStorage.removeItem(KEY);}catch(_){} emit('diagnostics_cleared',{startedAt},'flow'); updateSummary(); });
    updateSummary();
  }
  function updateSummary() {
    const el=document.getElementById('dvDiagSummary'); if (!el) return;
    const counts={}; for (const r of records) counts[r.step]=(counts[r.step]||0)+1;
    el.textContent=`Session ${sessionId} · ${records.length} records · AI ${counts.ai||0} · Selector ${counts.selector||0} · Depth ${counts.depth||0} · Capture ${counts.capture||0} · Errors ${counts.errors||0}`;
  }
  // Log every AI frame's candidate list, not just the highest-ranked candidate.
  addEventListener('depthvision-detections', e => emit('ai_detection_batch', e.detail, 'ai'));
  addEventListener('depthvision-ai-error', e => emit('ai_error', e.detail, 'errors'));
  addEventListener('local-ai-status', e => emit('local_ai_status', e.detail, 'ai'));
  addEventListener('depthvision-target-locked', e => emit('target_lock_event', e.detail, 'selector'));
  addEventListener('ar-depth-telemetry', e => emit('ar_depth_telemetry', e.detail, 'depth'));
  for (const name of ['depthvision-target-unlocked','depthvision-target-selected','depthvision-target-lost','depthvision-target-retargeted'])
    addEventListener(name, e => emit(name, e.detail || {}, 'selector'));
  addEventListener('error', e => emit('window_error',{message:e.message,filename:e.filename,lineno:e.lineno,colno:e.colno},'errors'));
  addEventListener('unhandledrejection', e => emit('unhandled_rejection',{reason:String(e.reason?.message||e.reason||'unknown')},'errors'));
  addEventListener('pointerup', e => {
    const t=e.target; if (t?.closest?.('#arSelectorStage,#targetMarker,#arSquare,#overlaySquare,#arDomOverlay')) {
      const target=window.getSelectedTarget?.(); emit('selector_pointer_interaction',{target:target||null,elementId:t.id||t.closest('[id]')?.id||null,pointerType:e.pointerType},'selector');
    }
  }, true);
  // Wrap selector application to capture before/after changes without changing its return value.
  function hookApply() {
    if (typeof window.applyAIDetection !== 'function' || window.applyAIDetection.__dvWrapped) return false;
    const original=window.applyAIDetection;
    const wrapped=function(detection) {
      const before=window.getSelectedTarget?.()||null; const started=performance.now();
      let result=false, error=null;
      try { result=original.apply(this,arguments); return result; }
      catch(e) { error={name:e.name,message:e.message}; throw e; }
      finally { emit('apply_ai_detection_call',{input:detection||null,accepted:!!result,durationMs:Math.round((performance.now()-started)*100)/100,before,after:window.getSelectedTarget?.()||null,error},'selector'); }
    };
    wrapped.__dvWrapped=true; window.applyAIDetection=wrapped; emit('diagnostic_hook_installed',{hook:'applyAIDetection'},'flow'); return true;
  }
  const nativeFetch=window.fetch.bind(window);
  window.fetch=function(input, init={}) {
    const url=typeof input==='string'?input:(input?.url||''); const method=(init.method||input?.method||'GET').toUpperCase();
    const watched=/\/api\/(ai|telemetry|health)/.test(url); const start=performance.now();
    return nativeFetch(input,init).then(response=>{
      if(watched) emit('api_response',{url,method,status:response.status,ok:response.ok,latencyMs:Math.round((performance.now()-start)*100)/100},/telemetry/.test(url)?'flow':'ai');
      return response;
    }).catch(error=>{if(watched)emit('api_error',{url,method,message:error.message,latencyMs:Math.round((performance.now()-start)*100)/100},'errors');throw error;});
  };
  function poll() {
    hookApply();
    const aiStatus=document.getElementById('aiStatus')?.textContent||'';
    const measureState=document.getElementById('measureState')?.textContent||'';
    const depthDebug=document.getElementById('depthDebug')?.textContent||'';
    const current={aiStatus,measureState,depthDebug,target:window.getSelectedTarget?.()||null,video:{readyState:document.getElementById('cameraPreview')?.readyState||0,width:document.getElementById('cameraPreview')?.videoWidth||0,height:document.getElementById('cameraPreview')?.videoHeight||0},xrSupported:!!navigator.xr,secureContext:isSecureContext};
    const signature=JSON.stringify(current);
    if(signature!==poll.last){emit('ui_state_snapshot',current,measureState.toLowerCase().includes('capture')||measureState.toLowerCase().includes('complete')?'capture':'flow');poll.last=signature;}
    updateSummary();
  }
  poll.last='';
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',()=>{panel();emit('diagnostics_started',{startedAt,model:'MediaPipe EfficientDet-Lite0',delegate:'CPU',rawFramesSaved:false},'flow');poll();setInterval(poll,1000);});
  else {panel();emit('diagnostics_started',{startedAt,model:'MediaPipe EfficientDet-Lite0',delegate:'CPU',rawFramesSaved:false},'flow');poll();setInterval(poll,1000);}
  window.DepthVisionDiagnostics={version:1,getRecords:()=>records.slice(),log:(event,data)=>emit(event,data),download,sessionId};
})();
