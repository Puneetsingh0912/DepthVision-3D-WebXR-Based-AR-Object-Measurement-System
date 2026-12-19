
// FIX: database.cjs exports { database }, not a raw better-sqlite3 handle.
// WARNING: this script INSERTS test rows into data/depthvision.db. Back up the DB first.
const db = require('../database.cjs').database;

const sessionId = `test-${Date.now()}`;

db.prepare(`
  INSERT INTO sessions (session_id, device_id)
  VALUES (?, ?)
`).run(sessionId, 'laptop-test');

db.prepare(`
  INSERT INTO detections
    (session_id, object_label, distance_meters)
  VALUES (?, ?, ?)
`).run(sessionId, 'test-object', 2.5);

const savedSession = db.prepare(`
  SELECT * FROM sessions WHERE session_id = ?
`).get(sessionId);

const savedDetection = db.prepare(`
  SELECT * FROM detections WHERE session_id = ?
`).get(sessionId);

console.log('Saved session:', savedSession);
console.log('Saved detection:', savedDetection);

db.close();
