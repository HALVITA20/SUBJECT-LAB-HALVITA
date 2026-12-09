'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDatabase } = require('../src/database');
const entryGate = require('../src/entry-gate');

const ACK = {
  adultConfirmed: true,
  soberConfirmed: true,
  riskAcknowledged: true,
  lawfulUseAcknowledged: true,
  responsibilityAcknowledged: true
};

function nonce() { return crypto.randomBytes(32).toString('base64url'); }

test.beforeEach(() => entryGate.resetForTests());
test.after(() => entryGate.resetForTests());

test('entry challenge cannot be issued until every acknowledgement is confirmed', () => {
  const result = entryGate.issueChallenge(nonce(), { ...ACK, soberConfirmed: false });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'ACKNOWLEDGEMENTS_REQUIRED');
  assert.equal(result.status, 400);
});

test('entry challenge is server-generated, formatted, nonce-bound and single-use', () => {
  const browserNonce = nonce();
  const issued = entryGate.issueChallenge(browserNonce, ACK);
  assert.equal(issued.ok, true);
  assert.match(issued.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(issued.expiresInSeconds, 180);

  const wrongBrowser = entryGate.verifyChallenge(nonce(), issued.challengeId, issued.code);
  assert.equal(wrongBrowser.ok, false);
  assert.equal(wrongBrowser.error, 'INVALID_CHALLENGE');

  const accepted = entryGate.verifyChallenge(browserNonce, issued.challengeId, issued.code);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.policyVersion, 'AXIOM-ENTRY-1.0');
  assert.deepEqual(accepted.acknowledgements, ACK);

  const replay = entryGate.verifyChallenge(browserNonce, issued.challengeId, issued.code);
  assert.equal(replay.ok, false);
  assert.equal(replay.error, 'INVALID_CHALLENGE');
});

test('entry challenge expires after its fixed lifetime', () => {
  const browserNonce = nonce();
  const start = 10_000;
  const issued = entryGate.issueChallenge(browserNonce, ACK, start);
  const expired = entryGate.verifyChallenge(browserNonce, issued.challengeId, issued.code, start + 180_001);
  assert.equal(expired.ok, false);
  assert.equal(expired.error, 'CHALLENGE_EXPIRED');
});

test('three incorrect code attempts close the challenge', () => {
  const browserNonce = nonce();
  const issued = entryGate.issueChallenge(browserNonce, ACK);
  const first = entryGate.verifyChallenge(browserNonce, issued.challengeId, '0000-0000');
  const second = entryGate.verifyChallenge(browserNonce, issued.challengeId, '1111-1111');
  const third = entryGate.verifyChallenge(browserNonce, issued.challengeId, '2222-2222');
  assert.equal(first.attemptsRemaining, 2);
  assert.equal(second.attemptsRemaining, 1);
  assert.equal(third.error, 'CHALLENGE_LOCKED');
  assert.equal(third.attemptsRemaining, 0);
  assert.equal(entryGate.verifyChallenge(browserNonce, issued.challengeId, issued.code).ok, false);
});

test('consent session remains valid during the session and expires at its absolute limit', () => {
  const browserNonce = nonce();
  const issued = entryGate.issueChallenge(browserNonce, ACK, 1_000);
  const accepted = entryGate.verifyChallenge(browserNonce, issued.challengeId, issued.code, 1_000);
  assert.equal(entryGate.validateSessionToken(accepted.token, 1_001).policyVersion, 'AXIOM-ENTRY-1.0');
  assert.equal(entryGate.validateSessionToken(accepted.token, 1_000 + 7 * 60 * 60 * 1000).policyVersion, 'AXIOM-ENTRY-1.0');
  assert.equal(entryGate.validateSessionToken(accepted.token, 1_000 + 8 * 60 * 60 * 1000 + 1), null);

  const secondNonce = nonce();
  const secondChallenge = entryGate.issueChallenge(secondNonce, ACK);
  const secondAccepted = entryGate.verifyChallenge(secondNonce, secondChallenge.challengeId, secondChallenge.code);
  assert.ok(entryGate.validateSessionToken(secondAccepted.token));
  entryGate.resetForTests(); // Models server process restart: in-memory sessions are not restored.
  assert.equal(entryGate.validateSessionToken(secondAccepted.token), null);
});

test('consent ledger stores policy and acknowledgements but never the entry key or identity data', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axiom-entry-gate-'));
  const db = openDatabase(path.join(dir, 'test.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  entryGate.ensureConsentSchema(db);

  const browserNonce = nonce();
  const issued = entryGate.issueChallenge(browserNonce, ACK);
  const accepted = entryGate.verifyChallenge(browserNonce, issued.challengeId, issued.code);
  const receipt = entryGate.recordConsent(db, accepted);
  const row = db.prepare('SELECT * FROM entry_consent_events WHERE id=?').get(receipt.id);
  assert.equal(row.policy_version, 'AXIOM-ENTRY-1.0');
  assert.equal(row.verification_method, 'server_one_time_challenge');
  assert.equal(row.adult_confirmed, 1);
  assert.equal(row.sober_confirmed, 1);
  assert.equal(Object.hasOwn(row, 'code'), false);
  assert.equal(Object.hasOwn(row, 'ip_address'), false);
  const schema = db.prepare("SELECT value FROM schema_meta WHERE key='entry_consent_schema_version'").get();
  assert.equal(schema.value, '1');
});
