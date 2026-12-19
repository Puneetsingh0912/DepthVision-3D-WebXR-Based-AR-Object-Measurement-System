/* DepthVision geo math (v2.3-geo). Pure functions, no DOM. Also loadable in Node for tests.
 *
 * Frames used:
 *  - Normalized view coords (u, v): 0..1, origin top-left, v grows downwards (WebXR getDepthInMeters).
 *  - Camera (view) space: +X right, +Y up, camera looks along -Z. Z-depth d > 0 means point at z = -d.
 *  - AR 'local' space: ARCore world frame, +Y is up (gravity aligned); X/Z yaw is arbitrary.
 *  - ENU: East, North, Up in metres around the phone (the reference point).
 */
(function (root) {
  'use strict';
  const EARTH_RADIUS_M = 6371000; // same constant as the project handover model
  const DEG = Math.PI / 180;

  // Z-depth at (u, v) -> 3D point in camera space using the WebXR view.projectionMatrix
  // (column-major Float32Array). For a perspective matrix: x_ndc * w = P0*X + P8*Z, w = -Z.
  function cameraPointFromDepth(u, v, depthMeters, P) {
    const xNdc = 2 * u - 1, yNdc = 1 - 2 * v, d = depthMeters;
    const X = d * (xNdc + P[8]) / P[0];
    const Y = d * (yNdc + P[9]) / P[5];
    return { x: X, y: Y, z: -d };
  }

  // Apply a column-major 4x4 rigid transform (view.transform.matrix) to a point.
  function transformPoint(M, p) {
    return {
      x: M[0] * p.x + M[4] * p.y + M[8] * p.z + M[12],
      y: M[1] * p.x + M[5] * p.y + M[9] * p.z + M[13],
      z: M[2] * p.x + M[6] * p.y + M[10] * p.z + M[14]
    };
  }

  // Straight-line range from the camera = length of the camera-space vector.
  function rangeFromCameraPoint(p) { return Math.hypot(p.x, p.y, p.z); }

  // Bearing (deg, clockwise) of a horizontal vector in AR local space, using -Z as "local north".
  function localBearingDeg(dx, dz) { return normDeg(Math.atan2(dx, -dz) / DEG); }

  // Compass heading of the REAR camera (device -Z) from deviceorientationabsolute angles.
  // W3C frame: x East, y North, z Up; R = Rz(alpha) * Rx(beta) * Ry(gamma). Independent of screen rotation.
  // Returns null when the camera points almost straight up/down (heading undefined).
  function rearCameraHeadingDeg(alpha, beta, gamma) {
    if (![alpha, beta, gamma].every(Number.isFinite)) return null;
    const a = alpha * DEG, b = beta * DEG, g = gamma * DEG;
    const east = -Math.cos(a) * Math.sin(g) - Math.sin(a) * Math.sin(b) * Math.cos(g);
    const north = -Math.sin(a) * Math.sin(g) + Math.cos(a) * Math.sin(b) * Math.cos(g);
    if (Math.hypot(east, north) < 0.35) return null; // camera within ~20 deg of vertical
    return normDeg(Math.atan2(east, north) / DEG);
  }

  // Pitch (deg, + up / - down) of the rear camera from deviceorientation; used to verify that
  // the AR 'local' space is gravity aligned (pitch from AR pose should match this).
  function rearCameraPitchDeg(alpha, beta, gamma) {
    if (![beta, gamma].every(Number.isFinite)) return null;
    const up = -Math.cos(beta * DEG) * Math.cos(gamma * DEG);
    return Math.asin(Math.max(-1, Math.min(1, up))) / DEG;
  }
  // Pitch of the camera forward vector (-Z column) in AR local space.
  function poseCameraPitchDeg(M) { return Math.asin(Math.max(-1, Math.min(1, -M[9]))) / DEG; }

  function normDeg(d) { return ((d % 360) + 360) % 360; }
  function angleDiffDeg(a, b) { return ((a - b + 540) % 360) - 180; } // signed a-b in (-180, 180]

  // Circular mean of angles in degrees; returns { mean, spread } (spread ~ circular std dev, deg).
  function circularMeanDeg(angles) {
    if (!angles.length) return null;
    let s = 0, c = 0;
    for (const a of angles) { s += Math.sin(a * DEG); c += Math.cos(a * DEG); }
    s /= angles.length; c /= angles.length;
    const R = Math.min(1, Math.hypot(s, c));
    return { mean: normDeg(Math.atan2(s, c) / DEG), spread: R > 0 ? Math.sqrt(-2 * Math.log(R)) / DEG : 180 };
  }

  // Small-displacement geodetic offset (handover formula): phi1 = phi0 + dN/R, lambda1 = lambda0 + dE/(R cos phi0).
  function offsetLatLon(latDeg, lonDeg, eastM, northM) {
    const dLat = northM / EARTH_RADIUS_M;
    const dLon = eastM / (EARTH_RADIUS_M * Math.cos(latDeg * DEG));
    return { lat: latDeg + dLat / DEG, lon: lonDeg + dLon / DEG };
  }

  // Inverse helper for validation: horizontal distance (m) between two nearby lat/lon points.
  function distanceBetweenM(lat1, lon1, lat2, lon2) {
    const dN = (lat2 - lat1) * DEG * EARTH_RADIUS_M;
    const dE = (lon2 - lon1) * DEG * EARTH_RADIUS_M * Math.cos(lat1 * DEG);
    return Math.hypot(dE, dN);
  }

  // Full chain for one object. objLocal/phoneLocal are AR-local points; yawOffsetDeg converts
  // local bearing -> true bearing (true = local + offset). gps = {lat, lon, accuracy}.
  function objectGeo(objLocal, phoneLocal, yawOffsetDeg, gps) {
    const dx = objLocal.x - phoneLocal.x, dy = objLocal.y - phoneLocal.y, dz = objLocal.z - phoneLocal.z;
    const ground = Math.hypot(dx, dz);
    const out = { groundMeters: ground, heightMeters: dy, bearingDeg: null, eastMeters: null, northMeters: null, lat: null, lon: null };
    if (!Number.isFinite(yawOffsetDeg)) return out;
    const bearing = normDeg(localBearingDeg(dx, dz) + yawOffsetDeg);
    out.bearingDeg = bearing;
    out.eastMeters = ground * Math.sin(bearing * DEG);
    out.northMeters = ground * Math.cos(bearing * DEG);
    if (gps && Number.isFinite(gps.lat) && Number.isFinite(gps.lon)) {
      const p = offsetLatLon(gps.lat, gps.lon, out.eastMeters, out.northMeters);
      out.lat = p.lat; out.lon = p.lon;
    }
    return out;
  }

  // Rough 1-sigma horizontal uncertainty of the object position (m).
  function positionUncertaintyM(groundMeters, gpsAccuracyM, headingSpreadDeg, rangeErrFrac = 0.05) {
    const lateral = groundMeters * Math.sin(Math.min(90, headingSpreadDeg || 15) * DEG);
    const radial = groundMeters * rangeErrFrac;
    return Math.hypot(gpsAccuracyM || 0, lateral, radial);
  }

  function compassName(deg) {
    if (!Number.isFinite(deg)) return '';
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(normDeg(deg) / 45) % 8];
  }

  const api = { EARTH_RADIUS_M, cameraPointFromDepth, transformPoint, rangeFromCameraPoint, localBearingDeg,
    rearCameraHeadingDeg, rearCameraPitchDeg, poseCameraPitchDeg, normDeg, angleDiffDeg, circularMeanDeg, offsetLatLon, distanceBetweenM,
    objectGeo, positionUncertaintyM, compassName };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DepthVisionGeoMath = api;
})(typeof window !== 'undefined' ? window : globalThis);
