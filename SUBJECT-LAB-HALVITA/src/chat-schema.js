'use strict';

const CHAT_SCHEMA_VERSION = 1;

function ensureChatSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'Новый диалог',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_sessions_subject_updated
      ON chat_sessions(subject_id, status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user','assistant')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      memory_id TEXT REFERENCES memories(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'complete' CHECK(status IN ('complete','incomplete','error'))
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_session_time
      ON chat_messages(session_id, created_at ASC);
  `);

  const columns = db.prepare('PRAGMA table_info(chat_messages)').all();
  if (!columns.some(column => column.name === 'status')) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN status TEXT NOT NULL DEFAULT 'complete' CHECK(status IN ('complete','incomplete','error'))");
  }

  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_messages_memory ON chat_messages(memory_id) WHERE memory_id IS NOT NULL;`);

  const existing = db.prepare("SELECT value FROM schema_meta WHERE key='chat_schema_version'").get();
  if (!existing) {
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('chat_schema_version',?)").run(String(CHAT_SCHEMA_VERSION));
  }
}

module.exports = { ensureChatSchema };