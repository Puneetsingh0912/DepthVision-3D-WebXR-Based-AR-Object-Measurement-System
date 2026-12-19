# DepthVision

**Real-time object detection, distance measurement and geolocation in the mobile browser: WebXR AR depth sensing on the phone, a YOLO detector on the laptop.**

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=node.js&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-YOLO11n-009688?logo=fastapi&logoColor=white)
![WebXR](https://img.shields.io/badge/WebXR-ARCore%20depth-5A2D82)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![Status](https://img.shields.io/badge/status-research%20prototype-orange)

| Phone: live AR overlay | Laptop: geolocation dashboard |
|---|---|
| ![Phone AR overlay](docs/screenshots/phone-ar.png) | ![Laptop dashboard](docs/screenshots/dashboard.png) |

DepthVision is a browser-based system that turns what a phone camera sees into measured, geo-referenced objects. The phone streams camera frames to a YOLO model on a laptop. The returned bounding boxes are matched against the phone's WebXR depth map. Each object gets four values: its straight-line distance, its ground distance, its direction from true North, and an estimated latitude/longitude, using the phone as the reference point. Results are drawn live on the AR screen and on a laptop dashboard, and every measurement is stored in SQLite for analysis.

> **Project status:** working demonstration model (v2.4.1). Distance and direction relative to the phone are the main result. Absolute latitude/longitude is limited by phone GPS and compass accuracy and is still being validated in field experiments.

---

## Contents
- [Key features](#key-features)
- [System architecture](#system-architecture)
- [Measurement model](#measurement-model)
- [Tech stack](#tech-stack)
- [Repository structure](#repository-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [API reference](#api-reference)
- [Testing](#testing)
- [Accuracy and limitations](#accuracy-and-limitations)
- [Security notes](#security-notes)
- [Roadmap](#roadmap)
- [Acknowledgements](#acknowledgements)

---

## Key features
- **Multi-object detection:** YOLO11n (Ultralytics) on the laptop GPU through a FastAPI service; the phone sends a JPEG frame about every 0.9 s.
- **Per-object depth:** WebXR/ARCore depth is sampled inside each bounding box and smoothed with a 1-second median.
- **Three distances per object:** camera Z-depth, true straight-line range, and ground (horizontal) distance with height difference.
- **Direction and geolocation:** compass heading is paired with the AR camera pose to find true North. The phone's GPS position then gives each object's latitude/longitude with an uncertainty estimate.
- **Live AR overlay:** boxes, labels such as `bottle · 1.00 m` and `zameen 0.98 m · E 92°` (*zameen* = ground distance), an object panel and an in-AR *End AR* control.
- **Laptop dashboard:** Leaflet/OpenStreetMap map, a North-up radar, an object table and live status pills, refreshed every 1.5 s.
- **Telemetry and diagnostics:** every frame's measurements go to SQLite (WAL), with JSONL/CSV export and a read-only verification report.

## System architecture

```mermaid
flowchart LR
  subgraph Phone["📱 Phone — Android Chrome (HTTPS via Cloudflare tunnel)"]
    CAM["Camera preview<br/>getUserMedia"]
    XR["WebXR + ARCore<br/>depth map + pose"]
    GEO["GPS + compass<br/>geo-sensors.js"]
    YC["YOLO client<br/>JPEG every 0.9 s"]
    MATH["Depth + geo math<br/>app.js · geo-math.js"]
    UI["AR overlay<br/>boxes · object panel"]
  end

  subgraph Laptop["💻 Laptop"]
    NODE["Node.js server :3000<br/>static files · API · YOLO proxy"]
    AI["Python FastAPI :8001<br/>YOLO11n"]
    DB[("SQLite<br/>depthvision.db")]
    DASH["Dashboard<br/>map · radar · table"]
  end

  CAM --> YC
  YC <-- "POST /api/ai/detect<br/>frame out · boxes back" --> NODE
  NODE <--> AI
  YC --> MATH
  XR --> MATH
  GEO --> MATH
  MATH --> UI
  MATH -- "POST /api/telemetry (1/s)" --> NODE
  NODE --> DB
  DB -- "GET /api/geo/latest" --> DASH
```

| Data path | Route | Rate |
|---|---|---|
| Detection | YOLO client → `POST /api/ai/detect` → FastAPI (YOLO11n) → boxes back to the phone | ~1 frame / 0.9 s |
| Measurement storage | Depth + geo math → `POST /api/telemetry` → SQLite `telemetry_events` | 1 record / s |
| Dashboard | SQLite → `GET /api/geo/latest` → laptop dashboard | poll every 1.5 s |

The full design document is in [`docs/architecture/DepthVision-Architecture-v2.4.1.pdf`](docs/architecture/DepthVision-Architecture-v2.4.1.pdf). It covers components, the per-frame pipeline, the distance and geolocation model, the API, security, verification results and limitations.

## Measurement model
For each bounding box centre `(u, v)` with WebXR depth `Z`:

1. **Camera point:** unproject with `view.projectionMatrix` → `(X, Y, −Z)`.
2. **Straight-line range:** `range = √(X² + Y² + Z²)`. This equals `Z` at the screen centre and is about 1.6 % longer at the edge (~10°).
3. **Ground distance and height:** transform the point into AR `local` space with `view.transform.matrix` (+Y up). Ground distance is the horizontal distance; height is the vertical difference.
4. **True North:** the rear-camera compass heading (`deviceorientationabsolute`) is paired with the AR camera yaw every frame. The circular mean over 5 s gives the North offset.
5. **Latitude/longitude:** with the phone GPS fix `(lat₀, lon₀)` as the origin: `lat = lat₀ + N/R`, `lon = lon₀ + E/(R·cos lat₀)`, with `R = 6 371 000 m`.

Uncertainty combines GPS accuracy with the sideways error from the compass (`ground × sin(heading error)`).

## Tech stack
| Layer | Technology |
|---|---|
| Phone client | Vanilla JavaScript, WebXR Device API (`depth-sensing`, `dom-overlay`), Geolocation, DeviceOrientation |
| Detection service | Python, FastAPI, Uvicorn, Ultralytics YOLO11n, PyTorch (CUDA when available) |
| Backend | Node.js (no framework, `node:http`), better-sqlite3 (WAL mode) |
| Dashboard | Leaflet 1.9.4 (vendored), OpenStreetMap tiles, Canvas radar |
| Connectivity | Cloudflare Tunnel (`cloudflared`), needed because WebXR requires HTTPS |
| Testing | Node test scripts, jsdom, FastAPI TestClient, Playwright + Chromium end-to-end |

## Repository structure
```
DepthVision/
├── ai-service/                 Python FastAPI + YOLO11n detection service (port 8001)
│   ├── main.py
│   ├── requirements.txt
│   └── yolo11n.pt
├── node-server/                Node.js API, YOLO proxy, SQLite and static web app (port 3000)
│   ├── server.js
│   ├── database.cjs
│   ├── public/                 the only folder served to browsers (phone app + dashboard)
│   └── scripts/                read-only DB check and session verification tools
├── tests/                      unit, regression, API/security and end-to-end tests
├── docs/
│   ├── architecture/           system architecture document (PDF)
│   ├── screenshots/
│   ├── DEMO-GUIDE.md           demo flow and how to present accuracy
│   └── RUNBOOK-HI.md           detailed setup and operations notes (Hinglish)
├── RUN-WINDOWS.ps1             start commands for Windows
└── CHANGELOG.md
```

## Getting started

### Prerequisites
- **Laptop:** Node.js 20 or newer (tested on 22 and 24), Python 3.10+, and optionally an NVIDIA GPU with CUDA for faster YOLO
- **Phone:** Android with ARCore depth support and Chrome
- **Tunnel:** [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) to give the phone an HTTPS URL

### 1. Node.js server
```powershell
cd node-server
npm ci
npm start            # http://127.0.0.1:3000 · dashboard: /dashboard.html
```

### 2. YOLO detection service
```powershell
cd ai-service
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m uvicorn main:app --host 127.0.0.1 --port 8001
```

### 3. HTTPS tunnel for the phone
```powershell
cloudflared tunnel --url http://127.0.0.1:3000
```

### 4. On the phone
Open the `https://…trycloudflare.com` URL in Chrome, then:
1. Start the camera preview.
2. Tick the YOLO consent box.
3. Tap **Start YOLO + AR Depth**.

Move the phone 10–15 cm left and right for depth warm-up, then hold it upright for about 5 s for North calibration. After a session, run `npm run verify` in `node-server` for a PASS/FAIL report.

`RUN-WINDOWS.ps1` has the same commands. [`docs/DEMO-GUIDE.md`](docs/DEMO-GUIDE.md) walks through a full demonstration.

## Configuration
The Node.js server reads these environment variables. All have safe defaults, and no secrets are needed.

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `0.0.0.0` | Interface the Node.js server listens on |
| `PORT` | `3000` | Node.js server port |
| `AI_BASE_URL` | `http://127.0.0.1:8001` | URL of the YOLO detection service |

```powershell
$env:PORT = "3000"; $env:AI_BASE_URL = "http://127.0.0.1:8001"; npm start
```

## API reference
| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/health` | Server status, version and stored event count |
| `GET` | `/api/ai/health` | YOLO service status (device, model) |
| `POST` | `/api/ai/detect` | Multipart field `frame` (JPEG/PNG/WebP, ≤ 2 MB) → detections |
| `POST` | `/api/telemetry` | One JSON telemetry event (≤ 64 KB) → SQLite |
| `GET` | `/api/geo/latest` | Newest geo measurement for the dashboard |
| `GET` | `/api/telemetry/export?format=jsonl\|csv&step=…` | Export of the newest 50 000 rows |
| `GET` | `/api/sessions`, `/api/sessions/:id/events` | Session history |

## Testing
| Suite | Command | Covers |
|---|---|---|
| Geo maths (18 cases) | `node tests/geo-math.test.cjs` | depth → range → ground → bearing → lat/lon |
| Frontend regression | `cd tests && npm install && node frontend-bugs.test.cjs` | fake WebXR runtime: session handling, live labels, geo panel |
| AI service | `python tests/ai-service.test.py` | request validation, model path (YOLO stubbed) |
| API and security (25) + XSS + end-to-end | `bash tests/e2e/run-e2e.sh` | routes, limits, static allowlist, path traversal, stored-XSS attempt, full phone + dashboard flow in Chromium |

The unit, API and AI-service suites run on every push through GitHub Actions (`.github/workflows/ci.yml`). Details are in [`tests/README.md`](tests/README.md).

## Accuracy and limitations
- **Relative measurements are the strong result.** Distance and direction relative to the phone come from AR depth and pose. They are far more accurate than absolute position.
- **Absolute latitude/longitude cannot be better than the phone GPS.** That is roughly 3–10 m outdoors and often 15–50 m indoors. Compass error near metal or laptops (often ±5–15°) adds sideways error. Phone GPS plus compass alone is not proof of accurate object coordinates.
- **Single-user mode:** the phone is the reference point. Keeping coordinates consistent for the same object across users and viewpoints is an open research question.
- **Preview/AR alignment:** YOLO boxes come from the camera-preview frame, while depth uses the AR view. The `object-fit: cover` preview can offset the two, so calibrate against a known-distance object.
- **Depth warm-up:** phones without a ToF sensor build depth from motion and need a small sideways movement first.

## Security notes
- Only `node-server/public/` is served. Source files, the database and `node_modules` return 404, and path traversal is blocked.
- Request limits: 64 KB per telemetry event and 2 MB per image. Image type and content are validated.
- Object labels are escaped on the dashboard and sanitised by the server. A stored-XSS attempt is part of the test suite.
- Anyone with the tunnel URL can call the API, including the export routes. Share the URL only with testers.
- Never commit `node-server/data/*.db`, `.env` files or tokens. `.gitignore` already excludes the database and exports.

## Roadmap
- Laptop-hosted monocular depth server (Apple Depth Pro) to compare against WebXR depth beyond the AR depth range
- Field validation of distance, direction and geolocation against tape and surveyed measurements
- Multi-user object matching and coordinate consistency
- Integration with a campus digital twin (per-object 3D assets with dimensions and coordinates, visualised in Unity)

## Acknowledgements
- [Ultralytics YOLO11](https://github.com/ultralytics/ultralytics). Model weights are AGPL-3.0 licensed.
- [Leaflet](https://leafletjs.com/), BSD-2-Clause. The licence is included in `node-server/public/vendor/leaflet/LICENSE`.
- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
- WebXR Depth Sensing on Android uses Google ARCore.
