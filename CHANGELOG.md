# Changelog

## Repository update — 2026-12-19
- `better-sqlite3` upgraded from 11.10 to 12.11. With Node.js 24 on Windows, 11.x aborted at process exit (`Assertion failed: (env) != nullptr` in `RemoveEnvironmentCleanupHook`). No API changes; the full test suite passes on 12.11.
- `tests/e2e/api_test.py` and `tests/ai-service.test.py` now exit with a non-zero code on failure, so CI can detect regressions.
- Repository reorganised for publication: new README, architecture PDF in `docs/architecture/`, Hinglish runbook in `docs/RUNBOOK-HI.md`, CI workflow, `.gitattributes`.

# v2.4.1-demo — 2026-10-25 (full re-check of the demo model)

Found and fixed during the audit:

| # | Bug | Proof | Fix |
|---|---|---|---|
| 1 | Stored XSS on laptop dashboard: object labels from `/api/telemetry` (open to anyone with the tunnel URL) were inserted as HTML in table, radar and map tooltips | Real Chromium: attacker label executed script **6 times** | `esc()` on every label in `dashboard.js`; server strips `<>"'&` and limits labels to 40 chars in `/api/geo/latest` |
| 2 | Body > 64 KB: server destroyed the socket instead of answering 413 (phone saw a network error) | API test: `RemoteDisconnected` | `readRequestBody` discards the rest and returns a proper 413 |
| 3 | End AR unreachable during AR: the DOM overlay covers the page button | `elementFromPoint` on End AR = `arDomOverlay` | `End AR` button inside the AR overlay top bar |
| 4 | AR session clock stuck at `00:00.0` (was driven by the removed 10 s capture timer) | E2E screenshot | Clock updated in the live overlay renderer |
| 5 | Health monitor mutated the shared telemetry event object | code review | works on a copy |

Tests (all on the final packaged code, fresh `npm ci`, copy of the user's real legacy-schema DB):
- `tests/geo-math.test.cjs` 18/18 · `tests/frontend-bugs.test.cjs` 18 checks · `tests/ai-service.test.py` 6 checks
- `tests/e2e/api_test.py` 25/25 (routes, bad input, 413, 405, static allowlist, traversal)
- `tests/e2e/xss.py` attack blocked
- `tests/e2e/full_e2e.py` real Chromium: real buttons, real camera stream (Chrome fake device), real YOLO client ->
  Node proxy -> FastAPI (model stubbed), real Geolocation API, SQLite, dashboard in a second tab, End AR, restart AR.
  Simulated: WebXR depth/pose, compass events, YOLO model output.
- `npm run verify` on the E2E data: 17/17 PASS.

---

# v2.4-demo — 2026-10-25 (working-model demo screens)

| Change | File |
|---|---|
| Laptop dashboard: map (Leaflet + OSM), north-up radar, object table, live status pills, 1.5 s refresh | `public/dashboard.html`, `public/dashboard.js` (new) |
| `GET /api/geo/latest` — newest geo measurement from SQLite | `server.js`, `database.cjs` |
| Leaflet 1.9.4 vendored locally (no CDN dependency; tiles still need internet) | `public/vendor/leaflet/` |
| Phone AR object panel: distance, direction, object lat/lon ± m (side panel in landscape) | `app.js`, `index.html`, `style.css` |
| Labels of boxes touching the top are moved below the top bar (box position unchanged) | `app.js` |
| Health monitor understands multi-object frames (objects with depth, first object distance) | `health-dashboard.js` |
| Single writer for the AR geo status line (geo-sensors no longer overwrites it) | `geo-sensors.js` |
| Screenshots + demo guide; screenshot scripts and demo seeder in tests/ | `docs/`, `tests/` |

Screenshots are produced by the real pages in headless Chromium. Simulated: WebXR depth/pose, GPS and compass (phone),
map tiles (sandbox has no internet). Dashboard data = one seeded measurement (bottle/mouse/laptop).

---

# v2.3-geo — 2026-10-25 (Z-depth -> actual distance -> object geolocation)

| Change | File |
|---|---|
| Pure math module: depth->camera point, range, transforms, compass heading, pitch, circular mean, lat/lon offset, uncertainty | `public/geo-math.js` (new) |
| Phone GPS (watchPosition) + rear-camera compass (deviceorientationabsolute), started on camera tap | `public/geo-sensors.js` (new) |
| Per box: camera point at box centre, straight-line range, AR-local world point; 1 s medians | `public/app.js` |
| North calibration: compass heading vs AR camera yaw, paired per frame, 5 s circular mean; reset every AR session | `public/app.js` |
| Gravity check: AR pose pitch vs sensor pitch logged (`geoContext.gravityCheck`) | `public/app.js` |
| AR overlay shows seedhi doori + zameen doori + direction; GPS/compass status line | `app.js`, `index.html`, `style.css` |
| Telemetry `liveDistances` + `geoContext` (SQLite via existing /api/telemetry, no schema change) | `public/app.js` |
| `verify` adds 6 geo checks + per-object geo summary | `scripts/verify-fix.cjs` |

Tests: `tests/geo-math.test.cjs` 18/18 (centre range = Z; 12° -> 1/cos12; 25° up; 30° pitched-down camera hits
floor at ground 2.425 m; compass N/W/E; flat phone -> undefined; circular mean 358..2 = 0; lat offset 10 m N =
0.00008993°; 3E+4N = 5 m). End-to-end harness: Z 2.00 m centre facing East -> range 2.000, bearing 90.0, lon
77.0266205 (expected 77.0266205); right edge 10.3° -> range 2.033 (expected 2.033), bearing 100.3.

Assumptions to validate on the phone: WebXR depth = distance along camera axis (Z); ARCore `local` space is
gravity aligned (checked by gravityCheck); `deviceorientationabsolute` keeps firing during immersive AR.

---

# v2.2-live — 2026-10-25 (live distance mode)

Based on phone test 19:17–19:20 (client diagnostics JSONL, 78 AR frame records, 4 AR sessions).

| Change | Why |
|---|---|
| 10-second hold/timer triggers and timer UI removed | Live mode needs no gesture; the old capture was the source of "Insufficient data" |
| Live boxes + distance drawn inside the WebXR DOM overlay (`#arLiveBoxes`) | During AR only the overlay is visible; boxes were rendered outside it, so distances never showed on the AR screen |
| 1-second median smoothing, values expire after 1 s without depth | Raw per-frame values flicker; stale values must not be shown |
| Stable track ids (same label + IoU ≥ 0.3) | Client ids were score-order based, two same-label objects could swap and mix smoothing |
| Problem C fix: pose missing → `viewer-pose-unavailable`, 0 valid boxes; reset on AR start/end | Test showed session-3 distances re-reported at session-4 start with pose=false |
| Problem A hint: "phone ko 10–15 cm left-right hilao" after 1.5 s without depth | Sessions waited 2–17 s for ARCore depth-from-motion; one session never got depth |
| `xr_frame_telemetry.liveDistances` + `appVersion` | Per-object smoothed distance + bbox saved to SQLite once per second for later geolocation |
| `?v=2.2` cache-busting on all scripts, version in `/api/health` and overlay | Previous test ran stale code unnoticed |
| `npm run verify` adds 3 checks (version, live distances, no stale values) | |

Tests (fake WebXR): live label `bottle · 0.97 m`; after 1.1 s without pose → `bottle · depth…`;
no-pose telemetry `viewer-pose-unavailable`, live null; empty depth → hint shown; two chairs with
swapped score order keep their ids; overlay touch → no capture; page_loaded sends `2.2-live`.

Still open: Problem B (camera preview may freeze during immersive AR → YOLO boxes not in sync with AR view).

---

# DepthVision bug-fix changelog — 2026-10-25

Evidence source: user's `node-server/data/depthvision.db` (3,072 telemetry events, 16 sessions), read from a copy only.

## 1. One tap started two WebXR sessions — `public/app.js`
- **Evidence:** every tap logged two `ar_start_requested` ~30 ms apart; 28× `ar_start_error`
  "There is already an active, immersive XRSession".
- **Cause:** `#cameraStartFlowBtn` had two listeners (app.js + orientation-diagnostics.js → `#startFullFlow`).
  The failing call's `catch` could also end the healthy session.
- **Fix:** removed duplicate listener; `arStarting` re-entrancy guard in `startAR()`; `startMultiObjectDepth()`
  returns early if AR is running/starting.

## 2. Every measurement "Insufficient data" + AR auto-stopped at 10 s — `public/app.js`
- **Evidence:** 30/30 `capture_started` with source `ar-overlay-touch`, 30/30 `rawSamples: 0`,
  30/30 `autoStopAR: true`, while UI showed "2/3 boxes measured".
- **Cause:** touching the AR screen in multi-object mode started the legacy single-target capture, whose
  `sampleValues` array is never filled in multi-object mode; it then ended the AR session.
- **Fix:** overlay / hold-button pointerdown ignored when `multiObjectDepthMode` is on.
- Also: hidden selector no longer moved by camera taps in multi-object mode (602 `target_selected` rows);
  `xr_frame_telemetry` now stores real per-box diagnostics instead of "depth not sampled".

## 3. Security: whole SQLite DB downloadable over the tunnel — `server.js`
- **Evidence:** `GET /data/depthvision.db` → 200.
- **Fix:** static files served only from `node-server/public/`. DB, scripts, CSVs, node_modules → 404.

## 4. Export dropped the newest data after 50k rows — `database.cjs`
- **Cause:** `listTelemetry()` used `ORDER BY id ASC LIMIT 50000` → oldest rows.
- **Proof:** with 50,010 rows, old code omitted the newest event; fixed code includes it.
- **Fix:** select newest 50k, still output oldest→newest.

## 5. Health card always showed "0 events" — `server.js`, `database.cjs`
- `health-dashboard.js` read `eventCount`, which `/api/health` never returned. Added `eventCount`.

## 6. Phone jank risk from diagnostics logger — `public/depthvision-diagnostics.js`
- Re-serialised up to 12,000 records into localStorage every 5 events on the main thread during AR.
- Now persists at most every 10 s, last 2,000 records, and on `pagehide`.

## 7. YOLO weights path depended on current folder — `ai-service/main.py`
- `YOLO("yolo11n.pt")` → resolved relative to `main.py`, so starting uvicorn elsewhere does not re-download.

## 8. Helper scripts crashed — `scripts/test-db.cjs`, `scripts/test-save.cjs`
- Called `db.prepare()` on the module object; now use `.database`. `test-db` is read-only.
- Added `scripts/verify-fix.cjs` (read-only PASS/FAIL report for the latest phone session).

## Structure changes
- Frontend moved to `node-server/public/`; helper scripts to `node-server/scripts/`; tests to `tests/`.
- Removed `web/` (stale duplicate: older 50 KB app.js; not served by Node) and the stray root
  `package-lock.json` (empty, different project name).
- Not included in zip: `data/depthvision.db*` (your data), `telemetry-test.csv` (export), `node_modules/`, `.venv/`.

## Test results (sandbox)
| Test | Before | After |
|---|---|---|
| One tap → requestSession calls | 2 (2 errors) | 1 (0 errors) |
| AR touch in multi-object mode | legacy capture → "Insufficient data" → AR off | no capture, AR stays on |
| Frame diagnostics | "depth not sampled" | `depth-sampled`, per-box distance |
| /data/depthvision.db, /server.js, /package.json | 200 | 404 |
| Path traversal `/..%2fserver.js` | — | 403 |
| Export with 50,010 rows includes newest | no | yes |
| /api/health eventCount | missing | 3072 |
| Node → Python proxy with test.jpeg (YOLO stubbed) | — | detections returned |
| AI service: wrong type / corrupt / empty / >2 MB | — | 415 / 400 / 400 / 413 |
| `npm ci` fresh install, `npm run check-db` | — | OK |

**Not verified here:** real Android WebXR runtime, real YOLO inference (torch not installable in sandbox),
distance accuracy. Run the phone test, then `npm run verify`.

## Rollback
Keep the old project folder untouched; to roll back, stop the servers and run from the old folder again.
