'use strict';

const MIRROR_TRACE_SCHEMA_VERSION = 1;

function ensureMirrorTraceSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mirror_trace_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('info','success','warn','error')),
      subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES chat_sessions(id) ON DELETE SET NULL,
      turn_id TEXT,
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mirror_trace_session_seq
      ON mirror_trace_events(session_id, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_mirror_trace_subject_seq
      ON mirror_trace_events(subject_id, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_mirror_trace_type_seq
      ON mirror_trace_events(event_type, seq DESC);
  `);

  const existing = db.prepare("SELECT value FROM schema_meta WHERE key='mirror_trace_schema_version'").get();
  if (!existing) {
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('mirror_trace_schema_version',?)")
      .run(String(MIRROR_TRACE_SCHEMA_VERSION));
  } else if (Number(existing.value) > MIRROR_TRACE_SCHEMA_VERSION) {
    throw new Error('Журнал MIRROR VORTEX создан более новой версией приложения.');
  }
}

module.exports = { ensureMirrorTraceSchema };
