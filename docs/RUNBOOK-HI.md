# DepthVision v2.4.1-demo — Runbook (Hinglish)

Setup, migration aur demo ke detailed notes. Project overview ke liye root ka [README](../README.md) dekho.

Phone camera frames → laptop YOLO (bounding boxes) → WebXR depth sampled inside each box → SQLite telemetry.
Target range ~1–10 m. Distances are WebXR camera-forward depth; **not yet validated** against known distances.

## Folder structure

```
DepthVision/
├── README.md                  ← project overview
├── RUN-WINDOWS.ps1            ← start commands (3 terminals)
├── .gitignore
├── docs/
│   ├── RUNBOOK-HI.md          ← yeh file
├── CHANGELOG.md               ← saare bug fixes, evidence, test results
├── node-server/               ← Node.js API + static frontend (port 3000)
│   ├── server.js              ← HTTP server, /api/* routes, YOLO proxy
│   ├── database.cjs           ← SQLite (better-sqlite3) schema + queries
│   ├── package.json / package-lock.json
│   ├── public/                ← ONLY folder served to the browser
│   │   ├── index.html, style.css, dashboard.html, dashboard.js
│   │   ├── geo-math.js, geo-sensors.js, vendor/leaflet/
│   │   ├── app.js                       ← camera, WebXR session, per-box depth sampling
│   │   ├── multi-gpu-yolo-client.js     ← sends frames to /api/ai/detect
│   │   ├── ai-detector.js               ← optional on-device MediaPipe detector
│   │   ├── depthvision-diagnostics.js   ← local diagnostics log + JSONL/CSV export
│   │   ├── health-dashboard.js          ← AR/depth health cards
│   │   └── orientation-diagnostics.js   ← full-camera mode + orientation
│   ├── scripts/
│   │   ├── test-db.cjs        ← read-only: tables + row counts   (npm run check-db)
│   │   ├── verify-fix.cjs     ← read-only: PASS/FAIL of latest phone session (npm run verify)
│   │   └── test-save.cjs      ← WRITES test rows into the DB (backup first)
│   └── data/                  ← depthvision.db lives here (NOT included in zip)
├── ai-service/                ← Python FastAPI + YOLO (port 8001)
│   ├── main.py, requirements.txt, README-HI.txt
│   └── yolo11n.pt
└── tests/
    ├── frontend-bugs.test.cjs ← fake-WebXR regression test for the AR bugs
    ├── ai-service.test.py     ← FastAPI request-handling test (YOLO stubbed)
    ├── test.jpeg, package.json
```

## Purane folder se migrate (IMPORTANT — data mat khona)

1. Purana folder **delete ya overwrite mat karo**. Yeh zip ek **naye folder** mein extract karo.
2. Node server band karo, phir purana DB copy karo (teeno files):
   `copy <old>\node-server\data\depthvision.db* <new>\DepthVision\node-server\data\`
3. `cd node-server` → `npm ci`
4. `ai-service` ke liye purana `.venv` copy kar sakte ho, ya naya bana lo (ai-service/README-HI.txt).
5. `npm run check-db` → table/row counts purane jaise hone chahiye (telemetry_events ~3072+).

## Start (Windows)

```powershell
# Terminal 1
cd node-server; npm start
# Terminal 2
cd ai-service; .\.venv\Scripts\Activate.ps1; python -m uvicorn main:app --host 127.0.0.1 --port 8001
# Terminal 3
cloudflared tunnel --url http://127.0.0.1:3000
```
Phone (Android Chrome, ARCore depth): HTTPS trycloudflare URL → Start camera preview → YOLO consent tick →
**Start YOLO + AR Depth ek baar tap**. Test ke baad laptop par: `cd node-server; npm run verify`.

## API
| Method | Route | Purpose |
|---|---|---|
| GET | /api/health | Node status + `eventCount` |
| GET | /api/ai/health | Python YOLO status |
| POST | /api/ai/detect | multipart field `frame` (JPEG/PNG/WebP ≤ 2 MB) → detections |
| POST | /api/telemetry | JSON event → SQLite |
| GET | /api/telemetry/export?format=jsonl\|csv&step=all\|camera\|ai\|ar\|depth\|capture\|flow\|errors | newest 50k rows |
| GET | /api/sessions, /api/sessions/:id/events | session history |

Note: `/api/telemetry/export` and `/api/sessions` are reachable by anyone who has the tunnel URL. Share the URL only with testers.

## v2.2 live mode (what you see on the phone)
- No 10-second timer or hold gesture. After **Start YOLO + AR Depth**, every YOLO object is drawn
  on the AR screen with its live distance, e.g. `bottle · 0.96 m`.
- Green solid box = live depth available. Orange dashed box with `depth…` = no valid depth in the last 1 s.
- Distance = median of valid per-frame readings from the last 1 second (reduces flicker).
- If depth stays empty for 1.5 s an orange hint appears: move the phone 10–15 cm left-right slowly
  (ARCore builds depth from motion on phones without a ToF sensor).
- The box on the AR screen is drawn exactly where depth is sampled. If a box does not sit on its object
  in AR, that is the camera-preview vs AR alignment issue (Problem B) — not a depth error.
- Version check: overlay bottom shows `v2.2-live`; `/api/health` returns `"version":"2.2-live"`.

## v2.4 demo screens
- **Phone AR screen:** boxes with actual distance + ground distance + direction, and a panel with each object's
  latitude/longitude ± m. See `docs/screenshots/phone-ar.png`.
- **Laptop dashboard:** `http://127.0.0.1:3000/dashboard.html` — map, north-up radar, object table, live status.
  See `docs/screenshots/dashboard.png`. API: `GET /api/geo/latest`.
- Demo steps and what to say about accuracy: `docs/DEMO-GUIDE.md`.

## v2.3 geo: Z-depth -> actual distance -> object lat/lon (single user, phone = reference point)
1. **Z-depth -> seedhi doori (range):** box centre (u, v) + `view.projectionMatrix` -> camera-space point (X, Y, -Z);
   range = sqrt(X² + Y² + Z²). Screen centre: range = Z. Edge (~10°): range ≈ 1.6% more.
2. **Zameen ki doori + height:** camera point -> AR `local` space via `view.transform.matrix` (ARCore, +Y = up).
   ground = horizontal distance phone -> object; height = vertical difference.
3. **North:** AR local yaw is arbitrary. Rear-camera compass heading (`deviceorientationabsolute`) is paired with the
   AR camera direction every frame; circular mean over 5 s = north offset.
4. **Lat/lon:** phone GPS (`watchPosition`, high accuracy) is the reference point;
   lat = lat0 + N/R, lon = lon0 + E/(R·cos lat0), R = 6,371,000 m.
- AR label: `bottle · 1.02 m` (seedhi doori) + `zameen 0.98 m · E 92°`. Overlay line shows GPS accuracy,
  compass, north calibration status.
- Telemetry `liveDistances[]`: zMeters, rangeMeters, groundMeters, heightMeters, bearingDeg, east/northMeters,
  lat, lon, uncertaintyM; `geoContext`: phone GPS, accuracy, heading, north offset, gravity check.
- `npm run verify` prints per-object Z / seedhi / zameen / bearing / lat-lon / ± uncertainty.
- **Accuracy reality:** object lat/lon cannot be better than the phone GPS (outdoor ~3–10 m, indoor often 15–50 m).
  Compass error (often ±5–15° indoors near metal/laptops) adds sideways error ≈ ground × sin(error).
  Distance and bearing relative to the phone are much more accurate than absolute lat/lon.

## Known limitations / next step
- YOLO boxes come from the camera-preview frame; WebXR depth uses the AR view's normalized coordinates.
  The fullscreen preview uses `object-fit: cover`, so boxes and depth can be offset. Calibrate with a
  known-distance object before starting geolocation work.
- Object latitude/longitude (v2.3+) is limited by phone GPS and compass accuracy; it is not yet validated against surveyed ground truth.
