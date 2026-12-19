const db = require('../node-server/database.cjs');
const G = require('../node-server/public/geo-math.js');
const phone = { lat: 28.4595000, lon: 77.0266000 }, acc = 6;
const objs = [['bottle', 1.00, 1.02, 0.98, -0.22, 92], ['mouse', 0.58, 0.61, 0.55, -0.31, 79], ['laptop', 0.80, 0.86, 0.80, -0.27, 118]];
const live = objs.map(([label, z, range, ground, height, bearing], i) => {
  const e = ground * Math.sin(bearing * Math.PI / 180), n = ground * Math.cos(bearing * Math.PI / 180);
  const p = G.offsetLatLon(phone.lat, phone.lon, e, n);
  return { id: `${label}#${i + 1}`, label, meters: z, zMeters: z, rangeMeters: range, groundMeters: ground, heightMeters: height,
    bearingDeg: bearing, eastMeters: e, northMeters: n, lat: p.lat, lon: p.lon, uncertaintyM: G.positionUncertaintyM(ground, acc, 4), samplesInWindow: 28 };
});
db.saveTelemetry({ event: 'xr_frame_telemetry', sessionId: 'demo-screenshot', clientTime: new Date().toISOString(), data: {
  appVersion: '2.4-demo', poseAvailable: true, depthDiagnostics: { reason: 'depth-sampled', validBoxes: 3 }, liveDistances: live,
  geoContext: { referenceSpace: 'local', phoneLat: phone.lat, phoneLon: phone.lon, gpsAccuracyM: acc, gpsAgeMs: 400, headingDeg: 95, headingSpreadDeg: 3,
    yawOffsetDeg: 41.7, yawOffsetSpreadDeg: 4, yawSamples: 140, gravityCheck: { diffDeg: 1.4 } } } });
console.log('seeded');
