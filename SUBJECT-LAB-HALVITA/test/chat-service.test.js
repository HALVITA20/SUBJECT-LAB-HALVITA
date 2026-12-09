'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, seedDefaultSubject } = require('../src/database');
const { ensureChatSchema } = require('../src/chat-schema');
const subjects = require('../src/subject-service');
const chat = require('../src/chat-service');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axiom-chat-service-'));
  const db = openDatabase(path.join(dir, 'test.sqlite'));
  ensureChatSchema(db);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  seedDefaultSubject(db);
  return db;
}

test('chat sessions and messages persist and remain subject-scoped', t => {
  const db = fixture(t);
  const [subject] = subjects.listSubjects(db);
  const other = subjects.createSubject(db, { name: 'MIRA' });
  const session = chat.createSession(db, subject.id);
  const user = chat.addMessage(db, session.id, 'user', 'Привет, запомни: меня зовут Алексей.');
  chat.addMessage(db, session.id, 'assistant', 'Привет, Алексей.');
  assert.equal(chat.listMessages(db, session.id).length, 2);
  assert.match(chat.getSession(db, session.id).title, /Привет/);
  assert.equal(chat.getSessionForSubject(db, session.id, other.id), null);
  assert.equal(chat.buildModelMessages(db, subject.id, session.id, 'Продолжим?').length, 4);
  assert.equal(user.role, 'user');
});

test('remember action writes a selected chat message to the subject memory exactly once', t => {
  const db = fixture(t);
  const [subject] = subjects.listSubjects(db);
  const session = chat.createSession(db, subject.id);
  const message = chat.addMessage(db, session.id, 'user', 'Меня зовут Алексей.');
  const memory = chat.saveMessageToMemory(db, session.id, message.id, subject.id, { confidence: 0.9, importance: 4 });
  const sameMemory = chat.saveMessageToMemory(db, session.id, message.id, subject.id);
  assert.equal(memory.id, sameMemory.id);
  assert.equal(subjects.listMemories(db, subject.id).length, 1);
  assert.equal(chat.listMessages(db, session.id)[0].memoryId, memory.id);
});

test('archiving hides a session from active lists but preserves its messages', t => {
  const db = fixture(t);
  const [subject] = subjects.listSubjects(db);
  const session = chat.createSession(db, subject.id);
  chat.addMessage(db, session.id, 'user', 'Архивная запись.');
  const archived = chat.archiveSession(db, session.id, subject.id);
  assert.equal(archived.status, 'archived');
  assert.equal(chat.listSessions(db, subject.id).length, 0);
  assert.equal(chat.listSessions(db, subject.id, true).length, 1);
  assert.equal(chat.listMessages(db, session.id).length, 1);
});

test('chat message validation rejects empty text and invalid roles', t => {
  const db = fixture(t);
  const [subject] = subjects.listSubjects(db);
  const session = chat.createSession(db, subject.id);
  assert.throws(() => chat.addMessage(db, session.id, 'user', '  '), /не может быть пустым/);
  assert.throws(() => chat.addMessage(db, session.id, 'system', 'Нельзя'), /Недопустимая роль/);
});
