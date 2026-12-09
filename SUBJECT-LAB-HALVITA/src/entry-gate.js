'use strict';

const crypto = require('node:crypto');

const POLICY_VERSION = 'AXIOM-ENTRY-1.0';
const CHALLENGE_TTL_MS = 3 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 8 * 60 * 60 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 3;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ACK_FIELDS = Object.freeze([
  'adultConfirmed',
  'soberConfirmed',
  'riskAcknowledged',
  'lawfulUseAcknowledged',
  'responsibilityAcknowledged'
]);

const challenges = new Map();
const sessions = new Map();

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function makeToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function makeCode() {
  let value = '';
  for (let i = 0; i < 8; i++) value += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  return `${value.slice(0, 4)}-${value.slice(4)}`;
}

function normalizeAcknowledgements(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const result = {};
  for (const field of ACK_FIELDS) result[field] = input[field] === true;
  return result;
}

function allAcknowledged(acknowledgements) {
  return Boolean(acknowledgements) && ACK_FIELDS.every(field => acknowledgements[field] === true);
}

function safeEqualHex(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function issueChallenge(nonce, inputAcknowledgements, now = Date.now()) {
  if (typeof nonce !== 'string' || nonce.length < 32 || nonce.length > 128) {
    return { ok: false, status: 428, error: 'ENTRY_SESSION_REQUIRED', message: 'Reload the entry screen and try again.' };
  }
  const acknowledgements = normalizeAcknowledgements(inputAcknowledgements);
  if (!allAcknowledged(acknowledgements)) {
    return { ok: false, status: 400, error: 'ACKNOWLEDGEMENTS_REQUIRED', message: 'All acknowledgement items must be confirmed before a key can be issued.' };
  }

  const challengeId = crypto.randomBytes(16).toString('hex');
  const code = makeCode();
  const codeHash = crypto.createHmac('sha256', nonce).update(code).digest('hex');
  const expiresAt = now + CHALLENGE_TTL_MS;

  // Invalidate any earlier unused challenge for the same browser nonce.
  for (const [id, challenge] of challenges) {
    if (challenge.nonceHash === digest(nonce)) challenges.delete(id);
  }

  challenges.set(challengeId, {
    nonceHash: digest(nonce),
    codeHash,
    acknowledgements,
    policyVersion: POLICY_VERSION,
    issuedAt: now,
    expiresAt,
    attempts: 0
  });

  return {
    ok: true,
    challengeId,
    code,
    policyVersion: POLICY_VERSION,
    expiresInSeconds: Math.floor(CHALLENGE_TTL_MS / 1000)
  };
}

function verifyChallenge(nonce, challengeId, submittedCode, now = Date.now()) {
  if (typeof nonce !== 'string' || typeof challengeId !== 'string' || !/^[a-f0-9]{32}$/i.test(challengeId)) {
    return { ok: false, status: 400, error: 'INVALID_CHALLENGE', message: 'The entry key is invalid. Request a new key.' };
  }

  const challenge = challenges.get(challengeId);
  if (!challenge || challenge.nonceHash !== digest(nonce)) {
    return { ok: false, status: 400, error: 'INVALID_CHALLENGE', message: 'The entry key is invalid or has already been used. Request a new key.' };
  }
  if (now > challenge.expiresAt) {
    challenges.delete(challengeId);
    return { ok: false, status: 410, error: 'CHALLENGE_EXPIRED', message: 'The entry key expired. Request a new key.' };
  }

  const normalizedCode = String(submittedCode || '').trim().toUpperCase();
  const candidateHash = crypto.createHmac('sha256', nonce).update(normalizedCode).digest('hex');
  if (!safeEqualHex(candidateHash, challenge.codeHash)) {
    challenge.attempts += 1;
    const attemptsRemaining = Math.max(0, MAX_CHALLENGE_ATTEMPTS - challenge.attempts);
    if (attemptsRemaining === 0) challenges.delete(challengeId);
    return {
      ok: false,
      status: attemptsRemaining === 0 ? 429 : 400,
      error: attemptsRemaining === 0 ? 'CHALLENGE_LOCKED' : 'KEY_MISMATCH',
      message: attemptsRemaining === 0 ? 'Three attempts used. Request a new key.' : 'The key does not match. Check the characters and try again.',
      attemptsRemaining
    };
  }

  challenges.delete(challengeId);
  const token = makeToken(32);
  const acceptedAt = new Date(now).toISOString();
  const session = {
    tokenHash: digest(token),
    policyVersion: challenge.policyVersion,
    acceptedAt,
    createdAt: now,
    expiresAt: now + SESSION_ABSOLUTE_MS,
    acknowledgements: challenge.acknowledgements
  };
  sessions.set(session.tokenHash, session);

  return {
    ok: true,
    token,
    acceptedAt,
    policyVersion: challenge.policyVersion,
    acknowledgements: challenge.acknowledgements,
    expiresInSeconds: Math.floor(SESSION_ABSOLUTE_MS / 1000)
  };
}

function validateSessionToken(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
  const tokenHash = digest(token);
  const session = sessions.get(tokenHash);
  if (!session) return null;
  if (now > session.expiresAt) {
    sessions.delete(tokenHash);
    return null;
  }
  return {
    policyVersion: session.policyVersion,
    acceptedAt: session.acceptedAt,
    expiresAt: new Date(session.expiresAt).toISOString()
  };
}

function ensureConsentSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS entry_consent_events (
      id TEXT PRIMARY KEY,
      policy_version TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      verification_method TEXT NOT NULL DEFAULT 'server_one_time_challenge',
      adult_confirmed INTEGER NOT NULL CHECK(adult_confirmed IN (0,1)),
      sober_confirmed INTEGER NOT NULL CHECK(sober_confirmed IN (0,1)),
      risk_acknowledged INTEGER NOT NULL CHECK(risk_acknowledged IN (0,1)),
      lawful_use_acknowledged INTEGER NOT NULL CHECK(lawful_use_acknowledged IN (0,1)),
      responsibility_acknowledged INTEGER NOT NULL CHECK(responsibility_acknowledged IN (0,1))
    );
    CREATE INDEX IF NOT EXISTS idx_entry_consent_events_accepted_at
      ON entry_consent_events(accepted_at DESC);
    INSERT INTO schema_meta(key, value)
      VALUES('entry_consent_schema_version', '1')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value;
  `);
}

function recordConsent(db, verified) {
  if (!verified || !verified.ok || !allAcknowledged(verified.acknowledgements)) {
    throw new Error('Нельзя записать неподтверждённое согласие.');
  }
  const id = crypto.randomUUID();
  const a = verified.acknowledgements;
  db.prepare(`
    INSERT INTO entry_consent_events(
      id, policy_version, accepted_at, verification_method,
      adult_confirmed, sober_confirmed, risk_acknowledged,
      lawful_use_acknowledged, responsibility_acknowledged
    ) VALUES(?, ?, ?, 'server_one_time_challenge', ?, ?, ?, ?, ?)
  `).run(
    id, verified.policyVersion, verified.acceptedAt,
    a.adultConfirmed ? 1 : 0,
    a.soberConfirmed ? 1 : 0,
    a.riskAcknowledged ? 1 : 0,
    a.lawfulUseAcknowledged ? 1 : 0,
    a.responsibilityAcknowledged ? 1 : 0
  );
  db.prepare(`
    DELETE FROM entry_consent_events
    WHERE id NOT IN (SELECT id FROM entry_consent_events ORDER BY accepted_at DESC LIMIT 500)
  `).run();
  return { id, policyVersion: verified.policyVersion, acceptedAt: verified.acceptedAt };
}

function resetForTests() {
  challenges.clear();
  sessions.clear();
}

module.exports = {
  POLICY_VERSION,
  ACK_FIELDS,
  issueChallenge,
  verifyChallenge,
  validateSessionToken,
  ensureConsentSchema,
  recordConsent,
  resetForTests
};
