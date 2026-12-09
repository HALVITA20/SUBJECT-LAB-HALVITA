'use strict';

const crypto = require('node:crypto');
const { now, transaction } = require('./database');
const { text, number } = require('./validation');
const subjectService = require('./subject-service');
const { buildChatContext } = require('./chat-context');

const MESSAGE_ROLES = Object.freeze(['user', 'assistant']);
const MESSAGE_STATUSES = Object.freeze(['complete', 'incomplete', 'error']);
const MAX_CONTENT = 12000;
const MAX_TITLE = 72;

function mapSession(row) {
  return {
    id: row.id, subjectId: row.subject_id, title: row.title,
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    messageCount: row.message_count ?? 0
  };
}

function mapMessage(row) {
  if (!row) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
    memoryId: row.memory_id ?? null,
    status: row.status ?? 'complete'
  };
}

function listSessions(db, subjectId, includeArchived = false) {
  if (!subjectService.getSubject(db, subjectId)) throw new Error('Субъект не найден.');
  const rows = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id=s.id) AS message_count
    FROM chat_sessions s WHERE s.subject_id=? ${includeArchived ? '' : "AND s.status='active'"} ORDER BY s.updated_at DESC`).all(subjectId);
  return rows.map(mapSession);
}

function createSession(db, subjectId, title = 'Новый диалог') {
  const subject = subjectService.getSubject(db, subjectId);
  if (!subject || subject.status !== 'active') throw new Error('Активный субъект не найден.');
  const id = crypto.randomUUID();
  const timestamp = now();
  const cleanTitle = text(title, 'Название диалога', 120, { optional: true }) || 'Новый диалог';
  db.prepare("INSERT INTO chat_sessions(id,subject_id,title,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)")
    .run(id, subjectId, cleanTitle, timestamp, timestamp);
  return getSession(db, id);
}

function getSession(db, sessionId) {
  const row = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id=s.id) AS message_count
    FROM chat_sessions s WHERE s.id=?`).get(sessionId);
  return row ? mapSession(row) : null;
}

function getSessionForSubject(db, sessionId, subjectId) {
  const row = db.prepare('SELECT id FROM chat_sessions WHERE id=? AND subject_id=?').get(sessionId, subjectId);
  return row ? getSession(db, sessionId) : null;
}

function listMessages(db, sessionId) {
  return db.prepare(`SELECT id,session_id,role,content,created_at,memory_id,status
    FROM chat_messages WHERE session_id=? ORDER BY created_at ASC, rowid ASC`).all(sessionId).map(mapMessage);
}

function addMessage(db, sessionId, role, content, { status = 'complete' } = {}) {
  if (!MESSAGE_ROLES.includes(role)) throw new Error('Недопустимая роль сообщения.');
  if (!MESSAGE_STATUSES.includes(status)) throw new Error('Недопустимый статус сообщения.');
  const cleanContent = text(content, 'Сообщение', MAX_CONTENT);
  const id = crypto.randomUUID();
  const timestamp = now();

  return transaction(db, () => {
    const session = getSession(db, sessionId);
    if (!session || session.status !== 'active') throw new Error('Активный диалог не найден.');

    db.prepare('INSERT INTO chat_messages(id,session_id,role,content,created_at,status) VALUES(?,?,?,?,?,?)')
      .run(id, sessionId, role, cleanContent, timestamp, status);

    if (role === 'user' && session.messageCount === 0) {
      const title = cleanContent.replace(/\s+/g, ' ').slice(0, MAX_TITLE);
      db.prepare('UPDATE chat_sessions SET title=?,updated_at=? WHERE id=?').run(title, timestamp, sessionId);
    } else {
      db.prepare('UPDATE chat_sessions SET updated_at=? WHERE id=?').run(timestamp, sessionId);
    }

    const row = db.prepare('SELECT id,session_id,role,content,created_at,memory_id,status FROM chat_messages WHERE id=?').get(id);
    return mapMessage(row);
  });
}

function archiveSession(db, sessionId, subjectId) {
  return transaction(db, () => {
    const session = getSessionForSubject(db, sessionId, subjectId);
    if (!session) return null;
    if (session.status === 'archived') return session;
    db.prepare("UPDATE chat_sessions SET status='archived',updated_at=? WHERE id=?").run(now(), sessionId);
    return getSession(db, sessionId);
  });
}

function saveMessageToMemory(db, sessionId, messageId, subjectId, options = {}) {
  return transaction(db, () => {
    const session = getSessionForSubject(db, sessionId, subjectId);
    if (!session) throw new Error('Диалог не найден у выбранного субъекта.');

    const message = db.prepare('SELECT * FROM chat_messages WHERE id=? AND session_id=?').get(messageId, sessionId);
    if (!message) throw new Error('Сообщение не найдено в этом диалоге.');
    if (message.role !== 'user') throw new Error('В память можно сохранять только сообщения пользователя.');

    if (message.memory_id) {
      const existing = db.prepare('SELECT id,memory_type AS type,content,source_experience_id AS sourceExperienceId,confidence,importance,created_at AS createdAt FROM memories WHERE id=?').get(message.memory_id);
      if (existing) return existing;
    }

    const memory = subjectService.addMemory(db, subjectId, {
      type: options.type || `chat_${message.role}`,
      content: message.content,
      confidence: number(options.confidence, 'Уверенность', 0, 1, 0.8),
      importance: number(options.importance, 'Важность', 1, 5, 3)
    });

    db.prepare('UPDATE chat_messages SET memory_id=? WHERE id=?').run(memory.id, messageId);
    return memory;
  });
}

function getTurnContext(db, subjectId, sessionId, historyLimit = 20, contextLimits = {}) {
  const context = buildChatContext(db, subjectId, contextLimits);
  const session = sessionId ? getSessionForSubject(db, sessionId, subjectId) : null;
  const history = session ? listMessages(db, sessionId).slice(-Math.max(0, Number(historyLimit) || 0)) : [];
  return {
    subject: { id: context.subject.id, name: context.subject.name, profileRevision: context.subject.profile.revision },
    systemPrompt: context.systemPrompt,
    runtimeContext: context.runtimeContext,
    system: context.system,
    counts: context.counts,
    records: context.records,
    history,
    session
  };
}

function buildModelMessages(db, subjectId, sessionId, userMessage, historyLimit = 20, contextLimits = {}) {
  const context = buildChatContext(db, subjectId, contextLimits);
  const history = sessionId ? listMessages(db, sessionId).slice(-Math.max(0, Number(historyLimit) || 0)) : [];
  return [
    { role: 'system', content: context.system },
    ...history.map(message => ({ role: message.role, content: message.content })),
    { role: 'user', content: userMessage }
  ];
}

module.exports = {
  listSessions, createSession, getSession, getSessionForSubject, listMessages,
  addMessage, archiveSession, saveMessageToMemory, getTurnContext, buildModelMessages
};