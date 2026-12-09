'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, seedDefaultSubject } = require('../src/database');
const subjects = require('../src/subject-service');
const { buildSystemPrompt, buildContext } = require('../src/prompt-builder');
const { evaluate } = require('../src/experiment-service');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axiom-v2-'));
  const db = openDatabase(path.join(dir, 'test.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  seedDefaultSubject(db);
  return db;
}

test('database seeds one AXIOM subject and preserves profile structure', t => {
  const db = fixture(t);
  const all = subjects.listSubjects(db);
  assert.equal(all.length, 1);
  assert.equal(all[0].name, 'AXIOM');
  assert.ok(all[0].profile.principles.length >= 3);
  assert.equal(all[0].profile.revision, 1);
});

test('subject create, update and prompt version history work', t => {
  const db = fixture(t);
  const created = subjects.createSubject(db, { name: 'MIRA', role: 'Observer', profile: { personality: 'Curious', principles: ['Check evidence'], systemPrompt: 'Use concise answers.' } });
  assert.equal(created.name, 'MIRA');
  assert.equal(created.profile.systemPrompt, 'Use concise answers.');
  const updated = subjects.updateSubject(db, created.id, { ...created, name: 'MIRA 2', profile: { ...created.profile, systemPrompt: 'Ask clarifying questions.' } });
  assert.equal(updated.profile.revision, 2);
  const versions = subjects.promptHistory(db, created.id);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].promptText, 'Ask clarifying questions.');
  const restored = subjects.restorePromptVersion(db, created.id, versions[1].id);
  assert.equal(restored.profile.systemPrompt, 'Use concise answers.');
  assert.equal(restored.profile.revision, 3);
});

test('clone creates an independent subject profile', t => {
  const db = fixture(t);
  const source = subjects.listSubjects(db)[0];
  const clone = subjects.cloneSubject(db, source.id, 'AXIOM COPY');
  assert.notEqual(clone.id, source.id);
  assert.equal(clone.profile.systemPrompt, source.profile.systemPrompt);
  subjects.updateSubject(db, clone.id, { ...clone, profile: { ...clone.profile, personality: 'Different' } });
  assert.notEqual(subjects.getSubject(db, source.id).profile.personality, 'Different');
});

test('experience, memory, state and relationship records persist', t => {
  const db = fixture(t);
  const axiom = subjects.listSubjects(db)[0];
  const mira = subjects.createSubject(db, { name: 'MIRA', role: 'Test subject' });
  const event = subjects.addExperience(db, axiom.id, { title: 'Broken promise', content: 'MIRA did not keep an agreement.', eventType: 'interaction' });
  const memory = subjects.addMemory(db, axiom.id, { content: 'MIRA did not keep the agreement.', sourceExperienceId: event.id, confidence: 0.8, importance: 4 });
  assert.equal(subjects.listExperiences(db, axiom.id).length, 1);
  assert.equal(subjects.listMemories(db, axiom.id)[0].id, memory.id);
  assert.deepEqual(subjects.updateState(db, axiom.id, { mood: 'neutral', trust: { [mira.id]: 0.3 } }).state, { mood: 'neutral', trust: { [mira.id]: 0.3 } });
  const relation = subjects.setRelationship(db, axiom.id, mira.id, { type: 'cautious', trust: 0.3, description: 'Trust reduced after event.' });
  assert.equal(relation.trust, 0.3);
  assert.equal(subjects.listRelationships(db, axiom.id)[0].targetName, 'MIRA');
});

test('prompt builder separates editable profile from fixed engine safety policy', t => {
  const db = fixture(t);
  const subject = subjects.listSubjects(db)[0];
  subject.profile.systemPrompt = 'Always speak like a detective.';
  const prompt = buildSystemPrompt(subject);
  assert.match(prompt, /Always speak like a detective/);
  assert.match(prompt, /ENGINE SAFETY POLICY/);
  assert.match(prompt, /Do not claim real consciousness/);
});

test('lexical evaluator explicitly leaves instruction fit unscored', () => {
  const result = evaluate('There is not enough data. A useful next step is to check the fact.');
  assert.equal(result.metrics.instructionFit, null);
  assert.match(result.note, /not scored in alpha/);
  assert.ok(result.score >= 0 && result.score <= 1);
});
