# DepthVision v2.4.1-demo — demonstration guide

## What the audience sees
**Phone (AR screen)** — `docs/screenshots/phone-ar.png`
- Each YOLO object: green box + `bottle · 1.00 m` (actual straight-line distance) and `zameen 0.98 m · E 92°`
  (ground distance + direction from true North).
- Right/bottom panel: per object distance, direction, **latitude, longitude ± m**.
- Status line: `GPS ±6 m · Compass 95° · North ok ±4°`. Top bar: session clock and a red **End AR** button. Bottom: `Live depth · 4/4 objects · v2.4-demo`.

**Laptop dashboard** — `http://127.0.0.1:3000/dashboard.html` — `docs/screenshots/dashboard.png`
- Header: phone live / last seen, GPS accuracy, North calibration, gravity check, version.
- Map (OpenStreetMap): phone GPS point with dashed accuracy circle, camera-direction line, each object marker.
- Radar (North up): objects around the phone at true ground distance and direction — best view for 1–10 m.
- Table: object, actual distance, ground distance, height, direction, latitude, longitude, ±, status.
- Refreshes every 1.5 s from SQLite (`GET /api/geo/latest`).

## Demo checklist (10 minutes before)
1. Laptop: `npm start` (log shows `DepthVision 2.4-demo` and the dashboard URL), AI service, cloudflared.
2. Open `http://127.0.0.1:3000/dashboard.html` on the laptop (needs internet for map tiles; table/radar work offline).
3. Phone: open the tunnel URL **outdoors or near a window** (better GPS). Allow camera, location, AR.
4. Start camera → tick YOLO consent → Start YOLO + AR Depth (one tap).
5. Move the phone 10–15 cm left-right for 2 s (depth warm-up), hold it upright ~5 s (North calibration).
6. Keep objects 1–5 m away, near the screen centre for the best distance.

## What to say about accuracy (honest framing)
- Distance and direction **relative to the phone** are the strong result (cm-level distance in tests).
- Absolute lat/lon inherits phone GPS error (outdoor ~3–10 m, indoor worse) — shown as ± on screen.
- Compass near laptops/metal can drift; the North status shows the spread.

## If something is missing on screen
| Screen shows | Meaning | Action |
|---|---|---|
| `depth…` orange box | no depth for 1 s | move phone left-right slowly |
| `lat/lon: GPS waiting…` | no GPS fix | allow location, go near a window/outdoors |
| `lat/lon: North calibrating…` | compass not paired yet | hold phone upright, wait 5 s |
| Dashboard "last seen" | phone not sending | check tunnel / phone screen on |
