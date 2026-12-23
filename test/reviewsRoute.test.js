'use strict';

/**
 * reviewsRoute.test.js — node:test
 *
 * /api/reviews on a real Express router; db/pool and config are stubbed via
 * require.cache, so no database is needed.
 */

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');

const TOKEN  = 'test-admin-token-0123456789abcdef0123';
const SECRET = 'proxy-secret-0123456789abcdef01234567';

// ── Stubs ────────────────────────────────────────────────────────────────────
const queries = [];
let counts;
let insertError;
let rowCount;

function stub(relPath, exportsValue) {
  const file = require.resolve(path.join('..', relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsValue };
}

async function query(sql, params) {
  queries.push({ sql, params });
  if (/AS from_client/.test(sql)) return { rows: [counts] };
  if (/INSERT INTO reviews/.test(sql) && insertError) throw insertError;
  if (/json_agg/.test(sql)) return { rows: [{ total: 0, average: null, data: [] }] };
  if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 0 }] };
  return { rows: [], rowCount };
}
stub('db/pool', { query, connect: async () => ({ query, release() {} }) });
stub('config/config', {
  ...require('../config/config'),
  ADMIN_TOKEN: TOKEN,
  REVIEWS_PROXY_SECRET: SECRET,
  REVIEWS_PER_CLIENT_DAY: 3,
  REVIEWS_MAX_PENDING: 200,
});

const { issueToken, verifyToken, MAX_AGE_MS } = require('../server/utils/formToken');
const { clientKeyFromIp } = require('../server/middlewares/reviewClient');
const reviewsRoute = require('../server/routes/reviews');
const { clearPublicCache } = require('../server/services/reviewService');

let server;
let base;
before(async () => {
  const app = express();
  app.use('/api/reviews', reviewsRoute);
  app.use((err, _req, res, _next) => res.status(err.statusCode ?? 500).json({ error: err.message }));
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/reviews`;
});
after(() => new Promise((resolve) => server.close(resolve)));

let ipSeq = 0;
beforeEach(() => {
  queries.length = 0;
  counts = { pending: 0, from_client: 0 };
  insertError = null;
  rowCount = 1;
  clearPublicCache();
  ipSeq += 1; // fresh visitor per test, so limiter counters don't leak between tests
});

const agedToken = () => issueToken(Date.now() - 10_000);
const valid = (extra = {}) => ({
  name: 'Олена', rating: 5, service_type: 'ogorod',
  text: 'Приїхали вчасно, город зорали рівно.', website: '', token: agedToken(), ...extra,
});
const post = (body, headers = {}) => fetch(base, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Proxy-Secret': SECRET,
    'X-Client-IP': `203.0.113.${ipSeq}`,
    ...headers,
  },
  body: JSON.stringify(body),
});
const inserts = () => queries.filter((q) => /INSERT INTO reviews/.test(q.sql));
const admin = { Authorization: `Bearer ${TOKEN}` };

describe('form token', () => {
  test('is accepted only between min and max age and only untouched', () => {
    const now = Date.now();
    const token = issueToken(now);
    assert.equal(verifyToken(token, now + 1000).code, 'TOKEN_TOO_FRESH');
    assert.equal(verifyToken(token, now + 5000).ok, true);
    assert.equal(verifyToken(token, now + MAX_AGE_MS + 1).code, 'TOKEN_EXPIRED');
    assert.equal(verifyToken(token.replace(/^\d{13}/, String(now - 9000)), now).code, 'TOKEN_INVALID');
    assert.equal(verifyToken(undefined).code, 'TOKEN_INVALID');
  });
});

describe('clientKeyFromIp', () => {
  test('groups IPv6 by /64 and ignores internal or invalid addresses', () => {
    assert.equal(clientKeyFromIp('203.0.113.7'), '203.0.113.7');
    assert.equal(clientKeyFromIp('::ffff:203.0.113.7'), '203.0.113.7');
    assert.equal(clientKeyFromIp('2001:db8:1:2:aaaa::1'), clientKeyFromIp('2001:0db8:1:2::ffff'));
    assert.notEqual(clientKeyFromIp('2001:db8:1:2::1'), clientKeyFromIp('2001:db8:1:3::1'));
    for (const ip of ['10.1.2.3', '172.20.0.1', '100.64.0.1', '::ffff:127.0.0.1', '::1', 'fd00::1', 'not-an-ip']) {
      assert.equal(clientKeyFromIp(ip), null, ip);
    }
    assert.equal(clientKeyFromIp('172.32.0.1'), '172.32.0.1');
    assert.equal(clientKeyFromIp(undefined), null);
  });
});

describe('POST /api/reviews', () => {
  test('stores a valid review for moderation, without the raw IP', async () => {
    const res = await post(valid());
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { status: 'pending' });
    assert.equal(inserts().length, 1);
    assert.ok(!JSON.stringify(queries).includes('203.0.113.'));
  });

  test('refuses requests that bypass the site', async () => {
    const res = await post(valid(), { 'X-Proxy-Secret': 'wrong' });
    assert.equal(res.status, 403);
    assert.equal(queries.length, 0);
  });

  test('pretends success for a filled honeypot but stores nothing', async () => {
    const res = await post(valid({ website: 'http://spam.example' }));
    assert.equal(res.status, 201);
    assert.equal(queries.length, 0);
  });

  test('rejects bad fields, links and unknown services', async () => {
    const res = await post(valid({ name: ' ', rating: 6, text: 'Дешево тут: https://spam.example/x', service_type: 'x' }));
    assert.equal(res.status, 422);
    assert.deepEqual((await res.json()).fields, [
      { field: 'name', code: 'LENGTH' },
      { field: 'text', code: 'LINK' },
      { field: 'rating', code: 'RANGE' },
      { field: 'service_type', code: 'UNKNOWN' },
    ]);
  });

  test('strips invisible characters before storing', async () => {
    await post(valid({ name: 'Оле\u200Bна\u202E', text: 'Приїхали\u0000 вчасно, усе зробили добре.' }));
    assert.equal(inserts()[0].params[0], 'Олена');
    assert.equal(inserts()[0].params[3], 'Приїхали вчасно, усе зробили добре.');
  });

  test('rejects a token used too early', async () => {
    const res = await post(valid({ token: issueToken() }));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'TOKEN_TOO_FRESH');
    assert.equal(queries.length, 0);
  });

  for (const [title, setup, status, code] of [
    ['daily limit', () => { counts.from_client = 3; }, 429, 'DAILY_LIMIT'],
    ['full queue', () => { counts.pending = 200; }, 429, 'QUEUE_FULL'],
    ['replayed token', () => { insertError = Object.assign(new Error(), { code: '23505', constraint: 'uq_reviews_token_nonce' }); }, 409, 'TOKEN_USED'],
    ['duplicate text', () => { insertError = Object.assign(new Error(), { code: '23505', constraint: 'uq_reviews_content_hash' }); }, 409, 'DUPLICATE'],
  ]) {
    test(`${title} → ${status} ${code} and rollback`, async () => {
      setup();
      const res = await post(valid());
      assert.equal(res.status, status);
      assert.equal((await res.json()).code, code);
      assert.equal(queries.at(-1).sql, 'ROLLBACK');
    });
  }

  test('rejects an oversized body', async () => {
    assert.equal((await post(valid({ text: 'а'.repeat(9000) }))).status, 413);
  });

  test('limits one visitor without affecting another', async () => {
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await post({})).status);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(422));
    assert.equal(statuses[10], 429);
    assert.equal((await post(valid(), { 'X-Client-IP': '198.51.100.9' })).status, 201);
  });
});

describe('GET /api/reviews', () => {
  test('a burst of requests costs one database read and leaks only published rows', async () => {
    const all = await Promise.all(Array.from({ length: 20 }, () => fetch(base)));
    assert.ok(all.every((r) => r.status === 200));
    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /published_at IS NOT NULL/);
    assert.doesNotMatch(queries[0].sql, /client_hash/);
  });
});

describe('admin', () => {
  test('every admin endpoint requires the token', async () => {
    for (const [method, url] of [['GET', '/admin'], ['PATCH', '/1/publish'], ['DELETE', '/1']]) {
      assert.equal((await fetch(base + url, { method })).status, 401);
    }
    assert.equal(queries.length, 0);
  });

  test('publish refreshes the public list', async () => {
    await fetch(base);
    const res = await fetch(`${base}/7/publish`, { method: 'PATCH', headers: admin });
    assert.deepEqual(await res.json(), { id: 7, status: 'published' });
    await fetch(base);
    assert.equal(queries.filter((q) => /json_agg/.test(q.sql)).length, 2);
  });

  test('delete, missing review and invalid input', async () => {
    assert.equal((await fetch(`${base}/7`, { method: 'DELETE', headers: admin })).status, 204);
    rowCount = 0;
    assert.equal((await fetch(`${base}/7`, { method: 'DELETE', headers: admin })).status, 404);
    assert.equal((await fetch(`${base}/7/publish`, { method: 'PATCH', headers: admin })).status, 404);
    assert.equal((await fetch(`${base}/abc`, { method: 'DELETE', headers: admin })).status, 400);
    assert.equal((await fetch(`${base}/admin?status=x`, { headers: admin })).status, 400);
  });
});
