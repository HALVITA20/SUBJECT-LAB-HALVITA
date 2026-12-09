'use strict';

const crypto = require('node:crypto');
const { transaction, now } = require('./database');
const { LIMITS, text, stringArray, number, slugify, parseJson } = require('./validation');

function mapSubject(row) {
  if (!row) return null;
  const p = row.profile || {};
  return {
    id: row.id, slug: row.slug, name: row.name, role: row.role, description: row.description,
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    profile: {
      personality: p.personality || '', principles: parseJson(p.principles_json, []),
      boundaries: parseJson(p.boundaries_json, []), style: p.style || '',
      systemPrompt: p.system_prompt || '', biography: p.biography || '',
      goals: parseJson(p.goals_json, []), revision: p.revision || 1
    }
  };
}

function getSubject(db, id) {
  const row = db.prepare(`SELECT s.*, p.personality,p.principles_json,p.boundaries_json,p.style,p.system_prompt,p.biography,p.goals_json,p.revision
    FROM subjects s JOIN subject_profiles p ON p.subject_id=s.id WHERE s.id=?`).get(id);
  if (!row) return null;
  return mapSubject({ ...row, profile: row });
}

function listSubjects(db, includeArchived = false) {
  const rows = db.prepare(`SELECT s.*, p.personality,p.principles_json,p.boundaries_json,p.style,p.system_prompt,p.biography,p.goals_json,p.revision
    FROM subjects s JOIN subject_profiles p ON p.subject_id=s.id
    ${includeArchived ? '' : "WHERE s.status='active'"} ORDER BY s.created_at ASC`).all();
  return rows.map(row => mapSubject({ ...row, profile: row }));
}

function normalizeSubject(input, current = null) {
  const src = input || {};
  const old = current || { profile: {} };
  const p = src.profile || {};
  return {
    name: text(src.name ?? current?.name, 'Имя', LIMITS.name),
    role: text(src.role ?? current?.role ?? '', 'Роль', LIMITS.role, { optional: true }),
    description: text(src.description ?? current?.description ?? '', 'Описание', LIMITS.description, { optional: true }),
    personality: text(p.personality ?? old.profile.personality ?? '', 'Личность', LIMITS.personality, { optional: true }),
    principles: stringArray(p.principles ?? old.profile.principles, 'Принципы'),
    boundaries: stringArray(p.boundaries ?? old.profile.boundaries, 'Границы'),
    style: text(p.style ?? old.profile.style ?? '', 'Стиль', 2000, { optional: true }),
    systemPrompt: text(p.systemPrompt ?? old.profile.systemPrompt ?? '', 'Системный промпт', LIMITS.systemPrompt, { optional: true }),
    biography: text(p.biography ?? old.profile.biography ?? '', 'Биография', LIMITS.biography, { optional: true }),
    goals: stringArray(p.goals ?? old.profile.goals, 'Цели', 20, 500)
  };
}

function uniqueSlug(db, name, excludeId = null) {
  const base = slugify(name);
  let slug = base, n = 2;
  while (true) {
    const row = db.prepare('SELECT id FROM subjects WHERE slug=?').get(slug);
    if (!row || row.id === excludeId) return slug;
    slug = `${base}-${n++}`;
  }
}

function savePromptVersion(db, subjectId, profile, revision) {
  db.prepare('INSERT INTO prompt_versions(id,subject_id,revision,prompt_text,snapshot_json,created_at) VALUES(?,?,?,?,?,?)')
    .run(crypto.randomUUID(), subjectId, revision, profile.systemPrompt, JSON.stringify(profile), now());
}

function createSubject(db, input) {
  const v = normalizeSubject(input);
  const id = crypto.randomUUID(), timestamp = now();
  const slug = uniqueSlug(db, v.name);
  transaction(db, () => {
    db.prepare('INSERT INTO subjects(id,slug,name,role,description,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, slug, v.name, v.role, v.description, 'active', timestamp, timestamp);
    db.prepare(`INSERT INTO subject_profiles(subject_id,personality,principles_json,boundaries_json,style,system_prompt,biography,goals_json,config_json,revision)
      VALUES(?,?,?,?,?,?,?,?,?,1)`)
      .run(id, v.personality, JSON.stringify(v.principles), JSON.stringify(v.boundaries), v.style, v.systemPrompt, v.biography, JSON.stringify(v.goals), '{}');
    db.prepare('INSERT INTO subject_states(subject_id,state_json,revision,updated_at) VALUES(?,?,1,?)').run(id, '{}', timestamp);
    savePromptVersion(db, id, v, 1);
  });
  return getSubject(db, id);
}

function updateSubject(db, id, input) {
  const current = getSubject(db, id);
  if (!current) return null;
  const v = normalizeSubject(input, current);
  const timestamp = now();
  const revision = current.profile.revision + 1;
  transaction(db, () => {
    db.prepare('UPDATE subjects SET slug=?,name=?,role=?,description=?,updated_at=? WHERE id=?')
      .run(uniqueSlug(db, v.name, id), v.name, v.role, v.description, timestamp, id);
    db.prepare(`UPDATE subject_profiles SET personality=?,principles_json=?,boundaries_json=?,style=?,system_prompt=?,biography=?,goals_json=?,revision=? WHERE subject_id=?`)
      .run(v.personality, JSON.stringify(v.principles), JSON.stringify(v.boundaries), v.style, v.systemPrompt, v.biography, JSON.stringify(v.goals), revision, id);
    savePromptVersion(db, id, v, revision);
  });
  return getSubject(db, id);
}

function cloneSubject(db, id, newName) {
  const original = getSubject(db, id);
  if (!original) return null;
  const clone = createSubject(db, {
    name: text(newName, 'Имя копии', LIMITS.name), role: original.role,
    description: `Копия субъекта ${original.name}.`, profile: original.profile
  });
  return clone;
}

function archiveSubject(db, id) {
  const subject = getSubject(db, id);
  if (!subject) return null;
  if (subject.slug === 'axiom') throw new Error('Исходный субъект AXIOM нельзя архивировать.');
  db.prepare("UPDATE subjects SET status='archived',updated_at=? WHERE id=?").run(now(), id);
  return getSubject(db, id);
}

function promptHistory(db, id) {
  return db.prepare('SELECT id,revision,prompt_text AS promptText,snapshot_json AS snapshotJson,created_at AS createdAt FROM prompt_versions WHERE subject_id=? ORDER BY revision DESC').all(id)
    .map(row => ({ ...row, snapshot: parseJson(row.snapshotJson, {}) }));
}

function restorePromptVersion(db, id, versionId) {
  const version = db.prepare('SELECT * FROM prompt_versions WHERE id=? AND subject_id=?').get(versionId, id);
  if (!version) return null;
  const snapshot = parseJson(version.snapshot_json, {});
  const current = getSubject(db, id);
  return updateSubject(db, id, { ...current, profile: { ...current.profile, ...snapshot, systemPrompt: version.prompt_text } });
}

function addExperience(db, subjectId, input) {
  if (!getSubject(db, subjectId)) return null;
  const id = crypto.randomUUID(), timestamp = now();
  const eventType = text(input.eventType || 'observation', 'Тип события', 60);
  const title = text(input.title, 'Заголовок события', 180);
  const content = text(input.content, 'Содержание события', LIMITS.experience);
  const source = text(input.source || 'user', 'Источник', 100);
  const occurredAt = input.occurredAt ? text(input.occurredAt, 'Дата события', 40) : timestamp;
  db.prepare('INSERT INTO experiences(id,subject_id,event_type,title,content,source,occurred_at,created_at,metadata_json) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, subjectId, eventType, title, content, source, occurredAt, timestamp, '{}');
  return db.prepare('SELECT id,event_type AS eventType,title,content,source,occurred_at AS occurredAt,created_at AS createdAt FROM experiences WHERE id=?').get(id);
}

function listExperiences(db, subjectId) {
  return db.prepare('SELECT id,event_type AS eventType,title,content,source,occurred_at AS occurredAt,created_at AS createdAt FROM experiences WHERE subject_id=? ORDER BY occurred_at DESC LIMIT 200').all(subjectId);
}

function addMemory(db, subjectId, input) {
  if (!getSubject(db, subjectId)) return null;
  const id = crypto.randomUUID(), timestamp = now();
  const type = text(input.type || 'note', 'Тип памяти', 60);
  const content = text(input.content, 'Содержание памяти', LIMITS.memory);
  const confidence = number(input.confidence, 'Уверенность', 0, 1, 0.5);
  const importance = number(input.importance, 'Важность', 1, 5, 3);
  const sourceExperienceId = input.sourceExperienceId || null;
  if (sourceExperienceId) {
    const source = db.prepare('SELECT id FROM experiences WHERE id=? AND subject_id=?').get(sourceExperienceId, subjectId);
    if (!source) throw new Error('Связанное событие не найдено у этого субъекта.');
  }
  db.prepare('INSERT INTO memories(id,subject_id,memory_type,content,source_experience_id,confidence,importance,created_at,updated_at,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id, subjectId, type, content, sourceExperienceId, confidence, importance, timestamp, timestamp, '{}');
  return db.prepare('SELECT id,memory_type AS type,content,source_experience_id AS sourceExperienceId,confidence,importance,created_at AS createdAt FROM memories WHERE id=?').get(id);
}

function listMemories(db, subjectId) {
  return db.prepare('SELECT id,memory_type AS type,content,source_experience_id AS sourceExperienceId,confidence,importance,created_at AS createdAt FROM memories WHERE subject_id=? ORDER BY importance DESC,updated_at DESC LIMIT 200').all(subjectId);
}

function getState(db, subjectId) {
  const row = db.prepare('SELECT state_json,revision,updated_at FROM subject_states WHERE subject_id=?').get(subjectId);
  return row ? { state: parseJson(row.state_json, {}), revision: row.revision, updatedAt: row.updated_at } : null;
}

function updateState(db, subjectId, state) {
  if (!getSubject(db, subjectId)) return null;
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Состояние должно быть JSON-объектом.');
  const serialized = JSON.stringify(state);
  if (serialized.length > 12000) throw new Error('Состояние превышает 12 КБ.');
  const timestamp = now();
  db.prepare(`INSERT INTO subject_states(subject_id,state_json,revision,updated_at) VALUES(?,?,1,?)
    ON CONFLICT(subject_id) DO UPDATE SET state_json=excluded.state_json,revision=subject_states.revision+1,updated_at=excluded.updated_at`)
    .run(subjectId, serialized, timestamp);
  return getState(db, subjectId);
}

function setRelationship(db, subjectId, targetId, input) {
  if (!getSubject(db, subjectId) || !getSubject(db, targetId)) throw new Error('Оба субъекта должны существовать.');
  const type = text(input.type || 'unknown', 'Тип отношения', 80);
  const description = text(input.description || '', 'Описание отношения', 1000, { optional: true });
  const trust = number(input.trust, 'Доверие', 0, 1, 0.5);
  const id = crypto.randomUUID(), timestamp = now();
  db.prepare(`INSERT INTO relationships(id,subject_id,target_subject_id,relation_type,description,trust,metadata_json,updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(subject_id,target_subject_id) DO UPDATE SET relation_type=excluded.relation_type,description=excluded.description,trust=excluded.trust,updated_at=excluded.updated_at`)
    .run(id, subjectId, targetId, type, description, trust, '{}', timestamp);
  return db.prepare('SELECT id,subject_id AS subjectId,target_subject_id AS targetSubjectId,relation_type AS type,description,trust,updated_at AS updatedAt FROM relationships WHERE subject_id=? AND target_subject_id=?').get(subjectId, targetId);
}

function listRelationships(db, subjectId) {
  return db.prepare(`SELECT r.id,r.subject_id AS subjectId,r.target_subject_id AS targetSubjectId,s.name AS targetName,r.relation_type AS type,r.description,r.trust,r.updated_at AS updatedAt
    FROM relationships r JOIN subjects s ON s.id=r.target_subject_id WHERE r.subject_id=? ORDER BY s.name`).all(subjectId);
}

module.exports = { getSubject, listSubjects, createSubject, updateSubject, cloneSubject, archiveSubject, promptHistory, restorePromptVersion, addExperience, listExperiences, addMemory, listMemories, getState, updateState, setRelationship, listRelationships };
