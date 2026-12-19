// Unit tests for public/geo-math.js with hand-computable expected values.  Run: node geo-math.test.cjs
const G = require('../node-server/public/geo-math.js');
let pass = 0, fail = 0;
const near = (a, b, tol) => Math.abs(a - b) <= tol;
function check(name, ok, detail) { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`); }
const DEG = Math.PI / 180;

// Perspective projection like a phone AR view: vertical FOV 60 deg, aspect 393/873 (portrait).
const fovY = 60 * DEG, aspect = 393 / 873, f = 1 / Math.tan(fovY / 2);
const P = new Float32Array(16); P[0] = f / aspect; P[5] = f; P[10] = -1.0002; P[11] = -1; P[14] = -0.02;

// 1. Screen centre: Z-depth == straight-line distance
let c = G.cameraPointFromDepth(0.5, 0.5, 1.0, P);
check('centre: range = Z', near(G.rangeFromCameraPoint(c), 1.0, 1e-6), `range ${G.rangeFromCameraPoint(c).toFixed(4)} m`);

// 2. Object 30 deg right of the camera axis, Z = 1.00 m -> range = 1/cos30 = 1.1547 m
const halfFovX = Math.atan(1 / P[0]) / DEG;
const xNdc = Math.tan(12 * DEG) * P[0];               // 12 deg right: inside the portrait view (half FOV-x ~14.6 deg)
const u20 = (xNdc + 1) / 2;
c = G.cameraPointFromDepth(u20, 0.5, 1.0, P);
check(`12 deg right (half FOV-x ${halfFovX.toFixed(1)} deg): range = 1/cos12, u=${u20.toFixed(3)}`, u20 < 1 && near(G.rangeFromCameraPoint(c), 1 / Math.cos(12 * DEG), 1e-4),
  `Z 1.000 -> range ${G.rangeFromCameraPoint(c).toFixed(4)} (expected ${(1 / Math.cos(12 * DEG)).toFixed(4)})`);
const v25 = (1 - Math.tan(25 * DEG) * P[5]) / 2;         // 25 deg up
c = G.cameraPointFromDepth(0.5, v25, 2.0, P);
check('25 deg up: Y positive, range = 2/cos25', c.y > 0 && near(G.rangeFromCameraPoint(c), 2 / Math.cos(25 * DEG), 1e-4), `Y ${c.y.toFixed(3)}, range ${G.rangeFromCameraPoint(c).toFixed(4)}`);

// 3. Pose: phone at (1, 1.4, 2) in local space, pitched DOWN 30 deg, looking at the floor.
//    Rotation about X by -30 deg (column-major).
const a = -30 * DEG, M = new Float32Array([1,0,0,0, 0,Math.cos(a),Math.sin(a),0, 0,-Math.sin(a),Math.cos(a),0, 1,1.4,2,1]);
//    Point straight ahead along the camera axis at range r hits the floor (y=0) when r*sin30 = 1.4 -> r = 2.8, ground = 2.8*cos30 = 2.4249
c = G.cameraPointFromDepth(0.5, 0.5, 2.8, P);
const w = G.transformPoint(M, c);
check('pitched 30 deg down: point lands on floor (y=0)', near(w.y, 0, 1e-4), `world y ${w.y.toFixed(4)}`);
const geo0 = G.objectGeo(w, { x: 1, y: 1.4, z: 2 }, 0, null);
check('ground distance = 2.8*cos30 = 2.425 m (Z-depth 2.8 m)', near(geo0.groundMeters, 2.8 * Math.cos(30 * DEG), 1e-4), `ground ${geo0.groundMeters.toFixed(4)}, height ${geo0.heightMeters.toFixed(3)}`);

// 4. Rear-camera compass heading from deviceorientationabsolute (alpha, beta, gamma)
check('phone upright, alpha 0 -> camera faces North (0)', near(G.rearCameraHeadingDeg(0, 90, 0), 0, 1e-6), String(G.rearCameraHeadingDeg(0, 90, 0)));
check('alpha 90 (turned left) -> West (270)', near(G.rearCameraHeadingDeg(90, 90, 0), 270, 1e-6), String(G.rearCameraHeadingDeg(90, 90, 0)));
check('alpha 270 -> East (90)', near(G.rearCameraHeadingDeg(270, 90, 0), 90, 1e-6), String(G.rearCameraHeadingDeg(270, 90, 0)));
check('tilted down (beta 60), alpha 0 -> still North', near(G.rearCameraHeadingDeg(0, 60, 0), 0, 1e-6), String(G.rearCameraHeadingDeg(0, 60, 0)));
check('phone flat (camera to floor) -> heading undefined', G.rearCameraHeadingDeg(0, 0, 0) === null);

// 4b. Gravity check helpers: sensor pitch vs AR pose pitch
check('sensor pitch: upright = 0, beta 60 = -30 (camera down)', near(G.rearCameraPitchDeg(0, 90, 0), 0, 1e-9) && near(G.rearCameraPitchDeg(0, 60, 0), -30, 1e-9));
check('pose pitch of the 30-deg-down matrix = -30', near(G.poseCameraPitchDeg(M), -30, 1e-4), G.poseCameraPitchDeg(M).toFixed(3));

// 5. Circular mean handles 359/1 wrap-around
const cm = G.circularMeanDeg([358, 359, 1, 2]);
check('circular mean of 358,359,1,2 = 0', near(G.angleDiffDeg(cm.mean, 0), 0, 1e-6), `mean ${cm.mean.toFixed(3)}, spread ${cm.spread.toFixed(2)} deg`);

// 6. Local frame -> true bearing. Object 3 m along local -Z; local -Z points true East (offset 90)
const g6 = G.objectGeo({ x: 0, y: 0, z: -3 }, { x: 0, y: 0, z: 0 }, 90, { lat: 28.4595, lon: 77.0266 });
check('local forward + offset 90 -> bearing East, E=3, N=0', near(g6.bearingDeg, 90, 1e-9) && near(g6.eastMeters, 3, 1e-9) && near(g6.northMeters, 0, 1e-9),
  `bearing ${g6.bearingDeg}, E ${g6.eastMeters.toFixed(3)}, N ${g6.northMeters.toFixed(3)}`);

// 7. Lat/lon offset near Gurugram: 10 m North -> +0.0000899 deg lat; 10 m East -> distance back = 10 m
const p7 = G.offsetLatLon(28.4595, 77.0266, 0, 10);
check('10 m North -> dLat = 0.00008993 deg', near(p7.lat - 28.4595, 10 / 6371000 / DEG, 1e-12), `dLat ${(p7.lat - 28.4595).toFixed(8)}`);
const p7e = G.offsetLatLon(28.4595, 77.0266, 10, 0);
check('10 m East -> round-trip distance 10.000 m', near(G.distanceBetweenM(28.4595, 77.0266, p7e.lat, p7e.lon), 10, 1e-6),
  `dLon ${(p7e.lon - 77.0266).toFixed(8)} deg`);
const p7d = G.offsetLatLon(28.4595, 77.0266, 3, 4);
check('3 m E + 4 m N -> 5 m away', near(G.distanceBetweenM(28.4595, 77.0266, p7d.lat, p7d.lon), 5, 1e-6));

// 8. Uncertainty: GPS 5 m, 4 m away, compass spread 10 deg
const u8 = G.positionUncertaintyM(4, 5, 10);
check('uncertainty dominated by GPS (~5.06 m)', u8 > 5 && u8 < 5.2, `${u8.toFixed(2)} m`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
