'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;

function now() { return new Date().toISOString(); }

function openDatabase(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA cache_size = -20000;');
  db.exec('PRAGMA wal_autocheckpoint = 1000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subject_profiles (
      subject_id TEXT PRIMARY KEY REFERENCES subjects(id) ON DELETE CASCADE,
      personality TEXT NOT NULL DEFAULT '',
      principles_json TEXT NOT NULL DEFAULT '[]',
      boundaries_json TEXT NOT NULL DEFAULT '[]',
      style TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      biography TEXT NOT NULL DEFAULT '',
      goals_json TEXT NOT NULL DEFAULT '[]',
      config_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS prompt_versions (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      prompt_text TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(subject_id, revision)
    );
    CREATE TABLE IF NOT EXISTS experiences (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL DEFAULT 'observation',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'user',
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_experiences_subject_time ON experiences(subject_id, occurred_at DESC);
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      memory_type TEXT NOT NULL DEFAULT 'note',
      content TEXT NOT NULL,
      source_experience_id TEXT REFERENCES experiences(id) ON DELETE SET NULL,
      confidence REAL NOT NULL DEFAULT 0.5 CHECK(confidence >= 0 AND confidence <= 1),
      importance INTEGER NOT NULL DEFAULT 3 CHECK(importance BETWEEN 1 AND 5),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_memories_subject_importance ON memories(subject_id, importance DESC, updated_at DESC);
    CREATE TABLE IF NOT EXISTS subject_states (
      subject_id TEXT PRIMARY KEY REFERENCES subjects(id) ON DELETE CASCADE,
      state_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS relationships (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      target_subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      relation_type TEXT NOT NULL DEFAULT 'unknown',
      description TEXT NOT NULL DEFAULT '',
      trust REAL NOT NULL DEFAULT 0.5 CHECK(trust >= 0 AND trust <= 1),
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL,
      UNIQUE(subject_id, target_subject_id),
      CHECK(subject_id <> target_subject_id)
    );
    CREATE TABLE IF NOT EXISTS experiments (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('running','completed','partial','failed')),
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS experiment_subjects (
      id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
      subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
      subject_name_snapshot TEXT NOT NULL,
      profile_revision INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('completed','partial','failed')),
      winner_json TEXT,
      candidates_json TEXT NOT NULL DEFAULT '[]',
      system_prompt_snapshot TEXT NOT NULL DEFAULT '',
      context_snapshot_json TEXT NOT NULL DEFAULT '{}',
      model_snapshot_json TEXT NOT NULL DEFAULT '{}',
      score REAL,
      error TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_experiment_subjects_run ON experiment_subjects(experiment_id, created_at);
    CREATE TABLE IF NOT EXISTS trace_events (
      id TEXT PRIMARY KEY,
      experiment_subject_id TEXT NOT NULL REFERENCES experiment_subjects(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Мягкая миграция: если в старой БД experiment_subjects.status не допускает 'partial' — пересоздать таблицу,
  // сохранив все данные. Порядок шагов выбран так, чтобы FK в trace_events остался валидным.
  const tableRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='experiment_subjects'").get();
  if (tableRow && tableRow.sql && !tableRow.sql.includes("'partial'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE experiment_subjects_new (
          id TEXT PRIMARY KEY,
          experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
          subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
          subject_name_snapshot TEXT NOT NULL,
          profile_revision INTEGER NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('completed','partial','failed')),
          winner_json TEXT,
          candidates_json TEXT NOT NULL DEFAULT '[]',
          system_prompt_snapshot TEXT NOT NULL DEFAULT '',
          context_snapshot_json TEXT NOT NULL DEFAULT '{}',
          model_snapshot_json TEXT NOT NULL DEFAULT '{}',
          score REAL,
          error TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO experiment_subjects_new SELECT * FROM experiment_subjects;
        DROP TABLE experiment_subjects;
        ALTER TABLE experiment_subjects_new RENAME TO experiment_subjects;
        CREATE INDEX IF NOT EXISTS idx_experiment_subjects_run ON experiment_subjects(experiment_id, created_at);
      `);
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  const existing = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
  if (!existing) db.prepare("INSERT INTO schema_meta(key,value) VALUES('schema_version',?)").run(String(SCHEMA_VERSION));
  else if (Number(existing.value) > SCHEMA_VERSION) throw new Error('База данных создана более новой версией AXIOM-NODE.');
  return db;
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function seedDefaultSubject(db) {
  const found = db.prepare('SELECT id FROM subjects WHERE slug = ?').get('axiom');
  if (found) return found.id;
  const id = crypto.randomUUID();
  const timestamp = now();
  const profile = {
    personality: 'Спокойный, аналитичный, прямой. Не подменяет аргументы уверенностью.',
    principles: ['Честность важнее удобного ответа.', 'Не выдавай предположение за установленный факт.', 'Объясняй основания решения.', 'Не соглашайся автоматически: проверяй аргументы.'],
    boundaries: ['Не выдумывай источники, факты и личный опыт.', 'Если данных недостаточно, прямо говори об этом.'],
    style: 'Прямой, ясный, спокойный; без канцелярита и пустого пафоса.',
    systemPrompt: '',
    biography: 'Исходный экспериментальный профиль AXIOM-NODE.',
    goals: ['Анализировать информацию', 'Объяснять основания выводов']
  };
  transaction(db, () => {
    db.prepare('INSERT INTO subjects(id,slug,name,role,description,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, 'axiom', 'AXIOM', 'Независимый цифровой собеседник-аналитик', 'Исходный профиль, перенесённый из AXIOM-NODE 1.0.0.', 'active', timestamp, timestamp);
    db.prepare(`INSERT INTO subject_profiles(subject_id,personality,principles_json,boundaries_json,style,system_prompt,biography,goals_json,config_json,revision)
      VALUES(?,?,?,?,?,?,?,?,?,1)`)
      .run(id, profile.personality, JSON.stringify(profile.principles), JSON.stringify(profile.boundaries), profile.style, profile.systemPrompt, profile.biography, JSON.stringify(profile.goals), '{}');
    db.prepare('INSERT INTO subject_states(subject_id,state_json,revision,updated_at) VALUES(?,?,1,?)').run(id, '{}', timestamp);
    db.prepare('INSERT INTO prompt_versions(id,subject_id,revision,prompt_text,snapshot_json,created_at) VALUES(?,?,?,?,?,?)')
      .run(crypto.randomUUID(), id, 1, '', JSON.stringify(profile), timestamp);
  });
  return id;
}

module.exports = { openDatabase, transaction, seedDefaultSubject, now };