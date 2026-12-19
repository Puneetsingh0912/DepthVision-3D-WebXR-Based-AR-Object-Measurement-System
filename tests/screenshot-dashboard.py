import asyncio, subprocess
from playwright.async_api import async_playwright
async def main():
    subprocess.run(['node','/tmp/seed.cjs'],check=True,capture_output=True)
    async with async_playwright() as p:
        b=await p.chromium.launch(); pg=await b.new_page(viewport={'width':1280,'height':1000})
        tile=open('/tmp/tile.png','rb').read()
        await pg.route('https://tile.openstreetmap.org/**',lambda r:r.fulfill(status=200,content_type='image/png',body=tile))
        await pg.goto('http://127.0.0.1:3996/dashboard.html'); await pg.wait_for_timeout(2500)
        await pg.screenshot(path='/mnt/user-data/outputs/dashboard-screenshot.png',full_page=True)
        await pg.locator('#radar').screenshot(path='/tmp/radar.png'); await b.close()
asyncio.run(main())
