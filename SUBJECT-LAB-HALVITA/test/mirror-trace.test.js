'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, seedDefaultSubject } = require('../src/database');
const { ensureChatSchema } = require('../src/chat-schema');
const { ensureMirrorTraceSchema } = require('../src/mirror-trace-schema');
const chat = require('../src/chat-service');
const mirror = require('../src/mirror-trace');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axiom-mirror-trace-'));
  const db = openDatabase(path.join(dir, 'test.sqlite'));
  ensureChatSchema(db);
  ensureMirrorTraceSchema(db);
  seedDefaultSubject(db);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}

test('MIRROR trace persists operational events without storing message content', t => {
  const db = fixture(t);
  const subject = db.prepare("SELECT id FROM subjects WHERE slug='axiom'").get();
  const session = chat.createSession(db, subject.id);
  const saved = mirror.recordEvent(db, {
    eventType: 'chat.turn.accepted',
    severity: 'info',
    subjectId: subject.id,
    sessionId: session.id,
    turnId: 'turn-test-1',
    summary: 'Принято новое сообщение для обработки.',
    details: {
      messageChars: 42,
      model: 'qwen2.5:7b',
      content: 'ЭТО СОДЕРЖИМОЕ НЕ ДОЛЖНО ПОПАСТЬ В ЖУРНАЛ',
      prompt: 'НЕ СОХРАНЯТЬ'
    }
  });

  assert.equal(saved.eventType, 'chat.turn.accepted');
  assert.equal(saved.details.messageChars, 42);
  assert.equal(saved.details.model, 'qwen2.5:7b');
  assert.equal(Object.hasOwn(saved.details, 'content'), false);
  assert.equal(Object.hasOwn(saved.details, 'prompt'), false);
  const raw = db.prepare('SELECT details_json FROM mirror_trace_events WHERE id=?').get(saved.id).details_json;
  assert.equal(raw.includes('ЭТО СОДЕРЖИМОЕ'), false);
});

test('MIRROR event cursor returns ordered new events and bounded limits', t => {
  const db = fixture(t);
  mirror.recordEvent(db, { eventType: 'system.server.started', summary: 'Сервер запущен.' });
  const second = mirror.recordEvent(db, { eventType: 'chat.session.created', summary: 'Создан диалог.' });
  mirror.recordEvent(db, { eventType: 'ollama.request.started', summary: 'Запрос модели начат.' });

  const firstPage = mirror.listEvents(db, { limit: 2 });
  assert.equal(firstPage.events.length, 2);
  assert.deepEqual(firstPage.events.map(event => event.eventType), ['chat.session.created', 'ollama.request.started']);
  assert.equal(firstPage.total, 3);

  const delta = mirror.listEvents(db, { after: second.seq, limit: 10 });
  assert.equal(delta.events.length, 1);
  assert.equal(delta.events[0].eventType, 'ollama.request.started');
  assert.throws(() => mirror.recordEvent(db, { eventType: 'not valid', summary: 'Неверное событие' }), /Недопустимый тип/);
});

test('MIRROR status reports actual database counts and local read-only mode', t => {
  const db = fixture(t);
  const subject = db.prepare("SELECT id FROM subjects WHERE slug='axiom'").get();
  chat.createSession(db, subject.id);
  mirror.recordEvent(db, { eventType: 'system.server.started', summary: 'Сервер запущен.' });
  const status = mirror.getStatus(db, { model: 'qwen2.5:7b', host: '127.0.0.1', port: 3002, uptimeSeconds: 12.9 });

  assert.equal(status.state, 'online');
  assert.equal(status.access, 'local-read-only');
  assert.equal(status.model, 'qwen2.5:7b');
  assert.equal(status.subjects, 1);
  assert.equal(status.activeSessions, 1);
  assert.equal(status.traceEvents, 1);
  assert.equal(status.uptimeSeconds, 12);
});
