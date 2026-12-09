'use strict';

const crypto = require('node:crypto');
const { now } = require('./database');

const ALLOWED_SEVERITIES = new Set(['info', 'success', 'warn', 'error']);
const ALLOWED_DETAIL_KEYS = new Set([
  'model',
  'messageChars',
  'modelMessageCount',
  'historyMessageCount',
  'systemPromptChars',
  'elapsedMs',
  'outputChars',
  'subjects',
  'activeSessions',
  'traceEvents',
  'uptimeSeconds',
  'messageId',
  'memoryId',
  'code'
]);

function cleanDetails(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const result = {};
  for (const [key, value] of Object.entries(source)) {
    if (!ALLOWED_DETAIL_KEYS.has(key)) continue;
    if (typeof value === 'string') {
      result[key] = value.slice(0, key === 'model' ? 100 : 80);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = Math.max(0, Math.min(1_000_000_000, Math.round(value)));
    }
  }
  return result;
}

function mapEvent(row) {
  let details = {};
  try { details = JSON.parse(row.details_json || '{}'); } catch { details = {}; }
  return {
    seq: row.seq,
    id: row.id,
    eventType: row.event_type,
    severity: row.severity,
    subjectId: row.subject_id,
    sessionId: row.session_id,
    turnId: row.turn_id,
    summary: row.summary,
    details,
    createdAt: row.created_at
  };
}

function recordEvent(db, event) {
  const input = event && typeof event === 'object' ? event : {};
  const eventType = String(input.eventType || '').slice(0, 80);
  if (!/^[a-z][a-z0-9._-]{1,78}$/.test(eventType)) throw new Error('Недопустимый тип события MIRROR.');
  const severity = ALLOWED_SEVERITIES.has(input.severity) ? input.severity : 'info';
  const summary = String(input.summary || '').trim().slice(0, 240);
  if (!summary) throw new Error('Описание события MIRROR не может быть пустым.');

  const id = crypto.randomUUID();
  const timestamp = now();
  const details = cleanDetails(input.details);
  db.prepare(`INSERT INTO mirror_trace_events
    (id,event_type,severity,subject_id,session_id,turn_id,summary,details_json,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(
      id,
      eventType,
      severity,
      input.subjectId || null,
      input.sessionId || null,
      input.turnId || null,
      summary,
      JSON.stringify(details),
      timestamp
    );

  const row = db.prepare('SELECT * FROM mirror_trace_events WHERE id=?').get(id);
  return mapEvent(row);
}

function listEvents(db, options = {}) {
  const requestedLimit = Number(options.limit);
  const limit = Number.isInteger(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 60;
  const sessionId = options.sessionId || null;
  const after = options.after === null || options.after === undefined ? null : Number(options.after);
  let rows;

  if (after === null) {
    rows = sessionId
      ? db.prepare('SELECT * FROM mirror_trace_events WHERE session_id=? ORDER BY seq DESC LIMIT ?').all(sessionId, limit).reverse()
      : db.prepare('SELECT * FROM mirror_trace_events ORDER BY seq DESC LIMIT ?').all(limit).reverse();
  } else {
    rows = sessionId
      ? db.prepare('SELECT * FROM mirror_trace_events WHERE seq>? AND session_id=? ORDER BY seq ASC LIMIT ?').all(after, sessionId, limit)
      : db.prepare('SELECT * FROM mirror_trace_events WHERE seq>? ORDER BY seq ASC LIMIT ?').all(after, limit);
  }

  const events = rows.map(mapEvent);
  const totalRow = sessionId
    ? db.prepare('SELECT COUNT(*) AS count FROM mirror_trace_events WHERE session_id=?').get(sessionId)
    : db.prepare('SELECT COUNT(*) AS count FROM mirror_trace_events').get();
  return {
    events,
    nextCursor: events.length ? events[events.length - 1].seq : (after || 0),
    total: totalRow.count
  };
}

function getStatus(db, options = {}) {
  const subjects = db.prepare("SELECT COUNT(*) AS count FROM subjects WHERE status='active'").get().count;
  const activeSessions = db.prepare("SELECT COUNT(*) AS count FROM chat_sessions WHERE status='active'").get().count;
  const traceEvents = db.prepare('SELECT COUNT(*) AS count FROM mirror_trace_events').get().count;
  return {
    service: 'AXIOM-NODE',
    module: 'MIRROR VORTEX CORE',
    state: 'online',
    access: 'local-read-only',
    model: String(options.model || 'unknown'),
    host: String(options.host || '127.0.0.1'),
    port: Number(options.port) || null,
    uptimeSeconds: Math.max(0, Math.floor(Number(options.uptimeSeconds) || 0)),
    subjects,
    activeSessions,
    traceEvents
  };
}

module.exports = { recordEvent, listEvents, getStatus };
