'use strict';

/**
 * Stateless signed tokens for the public review form.
 *
 * token = "<issuedAt>.<nonce>.<hmac>". Issuing one costs a single HMAC and no
 * storage, so it can't be used to exhaust the server. Single use is enforced by
 * the UNIQUE index on reviews.token_nonce.
 */

const crypto = require('crypto');
const { ADMIN_TOKEN } = require('../../config/config');

/** A human needs at least this long to fill the form; naive bots post instantly. */
const MIN_AGE_MS = 3_000;
const MAX_AGE_MS = 2 * 60 * 60_000;

// Derived from ADMIN_TOKEN so tokens and hashes survive restarts without one more secret.
const KEY = crypto
  .createHmac('sha256', ADMIN_TOKEN || crypto.randomBytes(32))
  .update('reviews-v1')
  .digest();

/** Keyed hash (hex): values can't be brute-forced back without the server key. */
function keyedHash(scope, value) {
  return crypto.createHmac('sha256', KEY).update(`${scope}:${value}`).digest('hex');
}

function issueToken(now = Date.now()) {
  const payload = `${now}.${crypto.randomBytes(16).toString('hex')}`;
  return `${payload}.${keyedHash('token', payload)}`;
}

/**
 * @returns {{ ok: true, nonce: string } | { ok: false, code: 'TOKEN_INVALID' | 'TOKEN_EXPIRED' | 'TOKEN_TOO_FRESH' }}
 */
function verifyToken(token, now = Date.now()) {
  const m = typeof token === 'string' && /^(\d{13})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return { ok: false, code: 'TOKEN_INVALID' };

  const expected = Buffer.from(keyedHash('token', `${m[1]}.${m[2]}`), 'hex');
  if (!crypto.timingSafeEqual(expected, Buffer.from(m[3], 'hex'))) {
    return { ok: false, code: 'TOKEN_INVALID' };
  }

  const age = now - Number(m[1]);
  if (age > MAX_AGE_MS) return { ok: false, code: 'TOKEN_EXPIRED' };
  if (age < MIN_AGE_MS) return { ok: false, code: 'TOKEN_TOO_FRESH' };
  return { ok: true, nonce: m[2] };
}

module.exports = { issueToken, verifyToken, keyedHash, MIN_AGE_MS, MAX_AGE_MS };
