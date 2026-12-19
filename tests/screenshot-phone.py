import asyncio
from playwright.async_api import async_playwright
INIT = r"""
(() => {
  // ---- simulated hardware only; the page's own code runs unmodified ----
  const boxes = [ // normalized boxes on the landscape photo (x0,x1,y0,y1) -> Z-depth (m)
    { x0: 0.409, x1: 0.531, y0: 0.00, y1: 0.97, z: 1.00 },   // bottle
    { x0: 0.206, x1: 0.350, y0: 0.80, y1: 1.00, z: 0.58 },   // mouse
    { x0: 0.000, x1: 0.156, y0: 0.00, y1: 0.78, z: 0.80 },   // laptop
    { x0: 0.175, x1: 0.663, y0: 0.30, y1: 0.73, z: 1.25 } ]; // backpack
  window.__depthAt = (x, y) => { for (const b of boxes) if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return b.z; return 2.5; };
  class FakeSession extends EventTarget { constructor(){ super(); this.depthUsage='cpu-optimized'; this.depthDataFormat='luminance-alpha'; }
    updateRenderState(){} requestAnimationFrame(){ return 1; } async requestReferenceSpace(t){ return { type: t }; } async end(){ this.dispatchEvent(new Event('end')); } }
  Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async () => true, requestSession: async () => new FakeSession() } });
  window.XRWebGLLayer = function(){ this.framebuffer = null; this.getViewport = () => ({x:0,y:0,width:1,height:1}); };
  const og = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(t, o){ if (t === 'webgl') return { makeXRCompatible: async()=>{}, bindFramebuffer(){}, clearColor(){}, clear(){}, viewport(){}, FRAMEBUFFER:0, COLOR_BUFFER_BIT:0, DEPTH_BUFFER_BIT:0 }; return og.call(this, t, o); };
  Object.defineProperty(navigator, 'geolocation', { value: { watchPosition: (ok) => { setTimeout(() => ok({ coords: { latitude: 28.4595, longitude: 77.0266, accuracy: 6, altitude: null }, timestamp: Date.now() }), 50); return 1; }, clearWatch(){} } });
})();
"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={'width': 873, 'height': 393}, device_scale_factor=2)
        await pg.add_init_script(INIT)
        await pg.route('**/__demo_bg.jpg', lambda r: r.fulfill(status=200, content_type='image/jpeg', body=open('/tmp/bg.jpg','rb').read()))
        await pg.goto('http://127.0.0.1:3996/')
        await pg.add_style_tag(content="#arDomOverlay{background:#000 url(/__demo_bg.jpg) center/cover no-repeat !important}")
        await pg.evaluate("window.depthvisionGeo.start()")
        await pg.evaluate("startAR(false)")
        await pg.wait_for_timeout(300)
        await pg.evaluate("""window.depthvisionSetYoloDetections([
          {label:'laptop',score:0.81,x:0.0,y:0.0,width:0.156,height:0.78},
          {label:'mouse',score:0.77,x:0.206,y:0.80,width:0.144,height:0.20},
          {label:'bottle',score:0.91,x:0.409,y:0.02,width:0.122,height:0.95},
          {label:'backpack',score:0.72,x:0.175,y:0.30,width:0.488,height:0.43}])""")
        await pg.evaluate("""async () => {
          const f = 1/Math.tan(22.5*Math.PI/180), aspect = 873/393, P = new Float32Array(16); P[0]=f/aspect; P[5]=f; P[10]=-1.0002; P[11]=-1; P[14]=-0.02;
          const a = -12*Math.PI/180, M = new Float32Array([1,0,0,0, 0,Math.cos(a),Math.sin(a),0, 0,-Math.sin(a),Math.cos(a),0, 0,1.2,0,1]);
          const frame = { getViewerPose: () => ({ views: [{ projectionMatrix: P, transform: { matrix: M } }], transform: {position:{x:0,y:1.2,z:0},orientation:{x:0,y:0,z:0,w:1}} }),
                          getDepthInformation: () => ({ getDepthInMeters: (x, y) => window.__depthAt(x, y) }) };
          for (let i = 0; i < 70; i++) {
            const e = new Event('deviceorientationabsolute'); Object.assign(e, { alpha: 265, beta: 78, gamma: 0, absolute: true }); window.dispatchEvent(e);
            onXRFrame(performance.now(), frame); await new Promise(r => setTimeout(r, 33));
          }
        }""")
        await pg.wait_for_timeout(200)
        await pg.screenshot(path='/mnt/user-data/outputs/phone-ar-screenshot.png')
        print(await pg.evaluate("[...document.querySelectorAll('#arObjectPanel .ar-obj-row')].map(r=>r.innerText.replace(/\\n/g,' | ')).join('\\n')"))
        print(await pg.evaluate("document.getElementById('geoStatus').innerText"))
        await b.close()
import asyncio; asyncio.run(main())
