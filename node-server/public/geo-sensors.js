/* DepthVision geo sensors (v2.3-geo): phone GPS (reference point) + rear-camera compass heading.
 * start() must be called from a user gesture (it is called when the camera starts).
 * Exposes window.depthvisionGeo = { start, stop, getFix, getHeading, status }. */
(() => {
  'use strict';
  const M = window.DepthVisionGeoMath;
  const HEADING_WINDOW_MS = 3000;
  let latest = null, watchId = null, fix = null, geoError = null, headings = [], headingEvents = 0, started = false;
  const $ = id => document.getElementById(id);

  function onPosition(p) {
    fix = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy,
      altitude: p.coords.altitude, timestamp: p.timestamp, receivedAt: performance.now() };
    geoError = null;
  }
  function onGeoError(e) { geoError = `${e.code === 1 ? 'Permission denied' : e.code === 2 ? 'Position unavailable' : 'Timeout'}: ${e.message || ''}`; }

  function onOrientation(e) {
    // Only absolute (north-referenced) readings are usable.
    if (e.type === 'deviceorientation' && e.absolute !== true) return;
    const h = M.rearCameraHeadingDeg(e.alpha, e.beta, e.gamma);
    headingEvents++;
    const now = performance.now();
    latest = { t: now, h, pitch: M.rearCameraPitchDeg(e.alpha, e.beta, e.gamma) };
    if (h == null) return;
    headings.push({ t: now, h });
    while (headings.length && now - headings[0].t > HEADING_WINDOW_MS) headings.shift();
  }

  function start() {
    if (started) return; started = true;
    if (navigator.geolocation) {
      watchId = navigator.geolocation.watchPosition(onPosition, onGeoError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    } else geoError = 'Geolocation API unavailable';
    if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOrientation);
    else window.addEventListener('deviceorientation', onOrientation);
  }
  function stop() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null; started = false;
    window.removeEventListener('deviceorientationabsolute', onOrientation);
    window.removeEventListener('deviceorientation', onOrientation);
  }
  function getFix() {
    if (!fix) return null;
    return { ...fix, ageMs: Math.round(performance.now() - fix.receivedAt) };
  }
  // Circular mean of the last 3 s of rear-camera headings, with spread (deg).
  function getHeading() {
    const now = performance.now();
    const recent = headings.filter(x => now - x.t <= HEADING_WINDOW_MS).map(x => x.h);
    if (recent.length < 3) return null;
    const cm = M.circularMeanDeg(recent);
    return { deg: cm.mean, spreadDeg: cm.spread, samples: recent.length };
  }
  // Instantaneous reading (<= 300 ms old) for pairing with the AR pose of the same moment.
  function getLatestOrientation() { return latest && performance.now() - latest.t <= 300 ? { ...latest } : null; }
  function status() {
    const f = getFix(), h = getHeading();
    return { gps: f ? `±${Math.round(f.accuracy)} m` : (geoError || 'waiting'), heading: h ? `${Math.round(h.deg)}° ±${Math.round(h.spreadDeg)}°` : (headingEvents ? 'phone upright rakho' : 'no compass events') };
  }
  function render() {
    const el = $('geoStatus'); if (!el) return;
    const s = status(); el.textContent = `GPS ${s.gps} · Compass ${s.heading}`;
  }
  // app.js owns the #geoStatus line during AR (it adds north calibration); no separate timer here.
  window.addEventListener('pagehide', stop);
  window.depthvisionGeo = { start, stop, getFix, getHeading, getLatestOrientation, status };
})();
