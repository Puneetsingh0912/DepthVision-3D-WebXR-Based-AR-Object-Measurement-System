'use strict';

// Local SQLite persistence for DepthVision telemetry/session history.
// Database file is created automatically at ./data/depthvision.db.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const databasePath = path.join(dataDir, 'depthvision.db');
const database = new Database(databasePath);

database.pragma('journal_mode = WAL');
database.pragma('foreign_keys = ON');
database.pragma('busy_timeout = 5000');

database.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    started_at TEXT,
    last_seen_at TEXT NOT NULL,
    ended_at TEXT,
    status TEXT NOT NULL DEFAULT 'active'
  );

  CREATE TABLE IF NOT EXISTS telemetry_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT,
    event TEXT NOT NULL,
    client_time TEXT,
    received_at TEXT NOT NULL,
    data_json TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(session_id)
  );

  CREATE INDEX IF NOT EXISTS idx_telemetry_session_id
    ON telemetry_events(session_id, id);

  CREATE INDEX IF NOT EXISTS idx_telemetry_received_at
    ON telemetry_events(received_at);
`);

const insertSession = database.prepare(`
  INSERT INTO sessions (session_id, started_at, last_seen_at, status)
  VALUES (@sessionId, @startedAt, @receivedAt, @status)
  ON CONFLICT(session_id) DO UPDATE SET
    last_seen_at = excluded.last_seen_at,
    started_at = COALESCE(sessions.started_at, excluded.started_at),
    status = CASE
      WHEN excluded.status = 'ended' THEN 'ended'
      WHEN sessions.status = 'ended' THEN 'ended'
      ELSE 'active'
    END
`);

const insertEvent = database.prepare(`
  INSERT INTO telemetry_events (session_id, event, client_time, received_at, data_json)
  VALUES (@sessionId, @event, @clientTime, @receivedAt, @dataJson)
`);

const closeSession = database.prepare(`
  UPDATE sessions SET status = 'ended', ended_at = @receivedAt, last_seen_at = @receivedAt
  WHERE session_id = @sessionId
`);

const saveTelemetryTransaction = database.transaction((event) => {
  const receivedAt = new Date().toISOString();
  const sessionId = event.sessionId || null;
  const isStart = ['session_started', 'session_start', 'session-started', 'ar_session_started'].includes(event.event);
  const isEnd = ['session_ended', 'session_stopped', 'session_end', 'session-stop', 'session-ended', 'ar_session_ended'].includes(event.event);
  const clientTime = event.clientTime || null;

  if (sessionId) {
    insertSession.run({
      sessionId,
      // Some existing databases define started_at as NOT NULL.
      // For a first event that is not a start event, use receivedAt as a safe fallback.
      // On conflict, the existing started_at value is preserved below.
      startedAt: isStart ? (clientTime || receivedAt) : receivedAt,
      receivedAt,
      status: isEnd ? 'ended' : 'active'
    });
  }

  const result = insertEvent.run({
    sessionId,
    event: event.event,
    clientTime,
    receivedAt,
    dataJson: JSON.stringify(event.data ?? {})
  });

  if (sessionId && isEnd) {
    closeSession.run({ sessionId, receivedAt });
  }

  return { id: Number(result.lastInsertRowid), receivedAt };
});

function saveTelemetry(event) {
  return saveTelemetryTransaction(event);
}

function listSessions(limit = 100) {
  return database.prepare(`
    SELECT s.session_id AS sessionId,
           s.started_at AS startedAt,
           s.last_seen_at AS lastSeenAt,
           s.ended_at AS endedAt,
           s.status AS status,
           COUNT(e.id) AS eventCount
    FROM sessions s
    LEFT JOIN telemetry_events e ON e.session_id = s.session_id
    GROUP BY s.session_id
    ORDER BY s.last_seen_at DESC
    LIMIT ?
  `).all(limit);
}

function listSessionEvents(sessionId, limit = 1000) {
  return database.prepare(`
    SELECT id, session_id AS sessionId, event,
           client_time AS clientTime, received_at AS receivedAt, data_json AS dataJson
    FROM telemetry_events
    WHERE session_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).all(sessionId, limit).map(row => ({
    ...row,
    data: safeParseJson(row.dataJson),
    dataJson: undefined
  })).reverse();
}

function safeParseJson(value) {
  try { return JSON.parse(value); } catch { return {}; }
}

function listTelemetry(limit = 50000) {
  return database.prepare(`
    SELECT id, session_id AS sessionId, event,
           client_time AS clientTime, received_at AS receivedAt, data_json AS dataJson
    FROM telemetry_events
    ORDER BY id DESC
    LIMIT ?
  `).all(limit).reverse().map(row => ({  // FIX: keep the NEWEST rows (was oldest), output still oldest->newest
    id: row.id,
    sessionId: row.sessionId,
    event: row.event,
    clientTime: row.clientTime,
    receivedAt: row.receivedAt,
    data: safeParseJson(row.dataJson)
  }));
}

// v2.4: latest frame that carries geo data (for the laptop dashboard).
const latestFramesStmt = database.prepare(`
  SELECT id, session_id AS sessionId, received_at AS receivedAt, data_json AS dataJson
  FROM telemetry_events WHERE event = 'xr_frame_telemetry' ORDER BY id DESC LIMIT ?`);
function latestGeoFrame(scan = 60) {
  for (const row of latestFramesStmt.all(scan)) {
    const data = safeParseJson(row.dataJson);
    if (data && data.geoContext) return { id: row.id, sessionId: row.sessionId, receivedAt: row.receivedAt, data };
  }
  return null;
}

const countTelemetryStmt = database.prepare('SELECT COUNT(*) AS n FROM telemetry_events');
function countTelemetry() { return countTelemetryStmt.get().n; }

module.exports = {
  database,
  countTelemetry,
  latestGeoFrame,
  databasePath,
  saveTelemetry,
  listSessions,
  listSessionEvents,
  listTelemetry
};
