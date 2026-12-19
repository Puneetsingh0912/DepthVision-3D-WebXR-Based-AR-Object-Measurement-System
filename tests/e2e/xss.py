import os, asyncio, json, sys, urllib.request
from playwright.async_api import async_playwright
B='http://127.0.0.1:3995'
payload={"event":"xr_frame_telemetry","sessionId":"attacker","data":{"appVersion":"2.4-demo","geoContext":{"referenceSpace":"local","phoneLat":28.4595,"phoneLon":77.0266,"gpsAccuracyM":5,"yawOffsetDeg":10,"yawOffsetSpreadDeg":3},
 "liveDistances":[{"id":"x","label":"<img src=x onerror=\"window.__xss=(window.__xss||0)+1\">","meters":1,"rangeMeters":1,"groundMeters":1,"bearingDeg":90,"eastMeters":1,"northMeters":0,"lat":28.4595,"lon":77.02661,"uncertaintyM":5}]}}
req=urllib.request.Request(B+'/api/telemetry',data=json.dumps(payload).encode(),headers={'Content-Type':'application/json'})
print('attacker POST /api/telemetry ->', urllib.request.urlopen(req).read().decode())
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); pg=await b.new_page()
        await pg.route('https://tile.openstreetmap.org/**',lambda r:r.fulfill(status=200,content_type='image/png',body=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'tile.png'),'rb').read()))
        await pg.goto(B+'/dashboard.html'); await pg.wait_for_timeout(2500)
        n=await pg.evaluate('window.__xss||0')
        print(f'XSS: attacker script executed {n} time(s) on the laptop dashboard' if n else 'XSS: blocked (label shown as plain text)')
        print('table first cell:', repr(await pg.evaluate("document.querySelector('#rows td')?.innerText")))
        await b.close()
asyncio.run(main())
