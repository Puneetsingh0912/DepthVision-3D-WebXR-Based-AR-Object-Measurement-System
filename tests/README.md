# Tests
- `frontend-bugs.test.cjs` — `npm install` here, then `node frontend-bugs.test.cjs`. Uses a fake WebXR runtime.
  Expected: `requestSession calls=1`, no legacy capture, `reason=depth-sampled`, live label `bottle · 0.97 m`,
  `viewer-pose-unavailable` when pose is missing, warm-up hint text, stable chair ids, `2.2-live`.
- `ai-service.test.py` — `pip install fastapi python-multipart pillow httpx uvicorn`, then `python ai-service.test.py`.
  YOLO/torch are stubbed; tests request validation and the model-path fix.
- Real-device check: after a phone session, `cd ../node-server && npm run verify`.
- `geo-math.test.cjs` — `node geo-math.test.cjs`. 18 unit tests for depth -> range -> ground -> bearing -> lat/lon.
- `e2e/run-e2e.sh` — API suite (25), XSS attack test, and full end-to-end in real Chromium (phone page + dashboard).
  Needs `npm ci` in node-server, `pip install playwright fastapi python-multipart pillow uvicorn`, `python -m playwright install chromium`.
