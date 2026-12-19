import os, asyncio, json, sys, subprocess
from playwright.async_api import async_playwright
APP = sys.argv[1]; B = 'http://127.0.0.1:3995'
XR = r"""
(() => {
  window.__xr = { requestSessionCalls: 0 };
  const depthAt = (x, y) => (x >= 0.40 && x <= 0.53 && y >= 0.05 && y <= 0.87) ? 1.00 : (x >= 0.05 && x <= 0.25 && y >= 0.30 && y <= 0.90) ? 2.10 : 3.0;
  const f = 1 / Math.tan(30 * Math.PI / 180), aspect = innerWidth / innerHeight, P = new Float32Array(16); P[0] = f / aspect; P[5] = f; P[10] = -1.0002; P[11] = -1; P[14] = -0.02;
  const a = -10 * Math.PI / 180, M = new Float32Array([1,0,0,0, 0,Math.cos(a),Math.sin(a),0, 0,-Math.sin(a),Math.cos(a),0, 0,1.3,0,1]);
  const frame = { getViewerPose: () => ({ views: [{ projectionMatrix: P, transform: { matrix: M } }], transform: { position: {x:0,y:1.3,z:0}, orientation: {x:0,y:0,z:0,w:1} } }),
                  getDepthInformation: () => ({ getDepthInMeters: depthAt }) };
  class FakeSession extends EventTarget {
    constructor(){ super(); this.depthUsage = 'cpu-optimized'; this.depthDataFormat = 'luminance-alpha'; this.ended = false; }
    updateRenderState(){} async requestReferenceSpace(t){ return { type: t }; }
    requestAnimationFrame(cb){ if (!this.ended) setTimeout(() => cb(performance.now(), frame), 33); return 1; }
    async end(){ this.ended = true; this.dispatchEvent(new Event('end')); }
  }
  let active = null;
  Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async () => true,
    requestSession: async () => { window.__xr.requestSessionCalls++; if (active && !active.ended) { const e = new Error('There is already an active, immersive XRSession.'); e.name = 'InvalidStateError'; throw e; } active = new FakeSession(); return active; } } });
  window.XRWebGLLayer = function(){ this.framebuffer = null; this.getViewport = () => ({x:0,y:0,width:1,height:1}); };
  const og = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(t, o){ if (t === 'webgl') return { makeXRCompatible: async()=>{}, bindFramebuffer(){}, clearColor(){}, clear(){}, viewport(){}, FRAMEBUFFER:0, COLOR_BUFFER_BIT:0, DEPTH_BUFFER_BIT:0 }; return og.call(this, t, o); };
  setInterval(() => { const e = new Event('deviceorientationabsolute'); Object.assign(e, { alpha: 265, beta: 80, gamma: 0, absolute: true }); window.dispatchEvent(e); }, 50); // simulated compass: camera faces East
})();
"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, permissions=['camera', 'geolocation'],
                                  geolocation={'latitude': 28.4595, 'longitude': 77.0266, 'accuracy': 6})
        await ctx.route('https://tile.openstreetmap.org/**', lambda r: r.fulfill(status=200, content_type='image/png', body=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'tile.png'),'rb').read()))
        phone = await ctx.new_page(); await phone.add_init_script(XR)
        api = {'detect': 0, 'telemetry': 0, 'errors': []}
        phone.on('response', lambda r: (api.__setitem__('detect', api['detect'] + 1) if '/api/ai/detect' in r.url and r.status == 200 else None,
                                        api.__setitem__('telemetry', api['telemetry'] + 1) if '/api/telemetry' in r.url and r.status == 200 else None))
        phone.on('pageerror', lambda e: api['errors'].append(str(e)))
        await phone.goto(B + '/')
        print('STEP 1  page loaded, version:', await phone.evaluate('APP_VERSION'))
        await phone.click('#startFullFlow');  await phone.wait_for_timeout(1500)
        print('STEP 2  tap 1 -> camera:', await phone.evaluate("document.getElementById('cameraHint').textContent"),
              '| fullscreen:', await phone.evaluate("document.body.classList.contains('camera-live-fullscreen')"))
        await phone.check('#cameraGpuConsent');  await phone.click('#cameraStartFlowBtn')
        print('STEP 3  consent ticked, tap 2 (Start YOLO + AR Depth) ... running 9 s')
        await phone.wait_for_timeout(9000)
        print('        requestSession calls:', await phone.evaluate('window.__xr.requestSessionCalls'), '| AR active:', await phone.evaluate('window.isDepthVisionARActive()'))
        print('        YOLO detect responses:', api['detect'], '| telemetry saved:', api['telemetry'], '| page JS errors:', api['errors'] or 'none')
        print('STEP 4  AR screen labels:', await phone.evaluate("[...document.querySelectorAll('#arLiveBoxes .ar-live-label')].map(e=>e.innerText.replace(/\\n/g,' / '))"))
        print('        object panel:'); print('         ', await phone.evaluate("[...document.querySelectorAll('#arObjectPanel .ar-obj-row')].map(r=>r.innerText.replace(/\\n/g,' | ')).join('\\n          ')"))
        print('        session clock:', await phone.evaluate("document.getElementById('overlaySessionTime').innerText"))
        print('        status:', await phone.evaluate("document.getElementById('geoStatus').innerText"), '|', await phone.evaluate("document.getElementById('overlayStatus').innerText"))
        await phone.screenshot(path='e2e-phone.png')
        dash = await ctx.new_page(); await dash.set_viewport_size({'width': 1280, 'height': 1000})
        await dash.goto(B + '/dashboard.html'); await dash.wait_for_timeout(3000)
        print('STEP 5  dashboard pills:', await dash.evaluate("[...document.querySelectorAll('header .pill')].map(p=>p.innerText.replace(/\\n/g,' ')).join(' | ')"))
        print('        dashboard table:'); print('         ', (await dash.evaluate("document.getElementById('rows').innerText")).replace('\n', '\n          '))
        await dash.screenshot(path='e2e-dashboard.png', full_page=True)
        await phone.click('#overlayEndAR'); await phone.wait_for_timeout(800)
        print('STEP 6  End AR -> AR active:', await phone.evaluate('window.isDepthVisionARActive()'))
        print('        after End AR: labels cleared ->', await phone.evaluate("document.querySelectorAll('#arLiveBoxes .ar-live-box').length") == 0)
        await phone.click('#cameraStartFlowBtn'); await phone.wait_for_timeout(5000)
        print('STEP 7  restart AR -> active:', await phone.evaluate('window.isDepthVisionARActive()'), '| requestSession calls total:', await phone.evaluate('window.__xr.requestSessionCalls'),
              '| labels:', await phone.evaluate("[...document.querySelectorAll('#arLiveBoxes .ar-live-label')].map(e=>e.innerText.split('\\n')[0])"), '| JS errors:', api['errors'] or 'none')
        await b.close()
asyncio.run(main())
