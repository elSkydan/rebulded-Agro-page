'use strict';

const pool = require('../../db/pool');
const { keyedHash } = require('../utils/formToken');
const { REVIEWS_PER_CLIENT_DAY, REVIEWS_MAX_PENDING } = require('../../config/config');

const PUBLIC_LIMIT    = 50;
const PUBLIC_CACHE_MS = 60_000;
/** Arbitrary constant: serialises review inserts so parallel requests can't overshoot the limits. */
const INSERT_LOCK = 7203601;

function reviewError(statusCode, code) {
  return Object.assign(new Error(code), { statusCode, code });
}

/**
 * Store a review for moderation. Throws reviewError(429 | 409) when a limit is hit.
 * @param {{ name: string, text: string, rating: number, serviceType: string | null }} review
 * @param {{ nonce: string, clientKey: string | null }} ctx
 */
async function submitReview(review, { nonce, clientKey }) {
  const clientHash  = clientKey ? keyedHash('client', clientKey) : null;
  const contentHash = keyedHash(
    'content',
    `${review.name}\n${review.text}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  );

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [INSERT_LOCK]);

    const { rows: [counts] } = await client.query(
      `SELECT COUNT(*)::int AS pending,
              (COUNT(*) FILTER (
                WHERE client_hash = $1 AND created_at > NOW() - INTERVAL '24 hours'
              ))::int AS from_client
       FROM   reviews
       WHERE  published_at IS NULL`,
      [clientHash]
    );
    if (counts.from_client >= REVIEWS_PER_CLIENT_DAY) throw reviewError(429, 'DAILY_LIMIT');
    if (counts.pending >= REVIEWS_MAX_PENDING)        throw reviewError(429, 'QUEUE_FULL');

    await client.query(
      `INSERT INTO reviews
         (author_name, rating, service_type, body, token_nonce, content_hash, client_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [review.name, review.rating, review.serviceType, review.text, nonce, contentHash, clientHash]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      throw reviewError(409, err.constraint === 'uq_reviews_token_nonce' ? 'TOKEN_USED' : 'DUPLICATE');
    }
    throw err;
  } finally {
    client.release();
  }
}

// ── Public list ──────────────────────────────────────────────────────────────
// Takes no parameters, so there is exactly one cache entry: however many requests
// arrive, the database sees at most one read per minute from each API instance.

let cache = null; // { promise, expiresAt }

async function loadPublished() {
  const { rows: [row] } = await pool.query(
    `SELECT (SELECT COUNT(*)::int FROM reviews WHERE published_at IS NOT NULL) AS total,
            (SELECT ROUND(AVG(rating), 1)::float FROM reviews WHERE published_at IS NOT NULL) AS average,
            COALESCE((
              SELECT json_agg(r ORDER BY r.published_at DESC)
              FROM (
                SELECT id, author_name, rating, service_type, body, created_at, published_at
                FROM   reviews
                WHERE  published_at IS NOT NULL
                ORDER BY published_at DESC
                LIMIT  $1
              ) r
            ), '[]') AS data`,
    [PUBLIC_LIMIT]
  );
  return row;
}

function listPublished() {
  if (!cache || cache.expiresAt <= Date.now()) {
    const entry = { promise: loadPublished(), expiresAt: Date.now() + PUBLIC_CACHE_MS };
    cache = entry;
    // Never keep a failure: the next request retries.
    entry.promise.catch(() => { if (cache === entry) cache = null; });
  }
  return cache.promise;
}

function clearPublicCache() {
  cache = null;
}

// ── Admin ────────────────────────────────────────────────────────────────────

async function listForAdmin({ published, limit, offset }) {
  const where = published ? 'published_at IS NOT NULL' : 'published_at IS NULL';
  const order = published ? 'published_at DESC' : 'created_at DESC';
  const [{ rows: [{ total }] }, { rows: data }] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM reviews WHERE ${where}`),
    pool.query(
      `SELECT id, author_name, rating, service_type, body, created_at, published_at
       FROM   reviews
       WHERE  ${where}
       ORDER BY ${order}, id DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    ),
  ]);
  return { total, limit, offset, data };
}

/** Idempotent: publishing twice keeps the first date. Returns false when the review is gone. */
async function publishReview(id) {
  const { rowCount } = await pool.query(
    `UPDATE reviews
     SET    published_at = COALESCE(published_at, NOW()),
            client_hash  = NULL
     WHERE  id = $1`,
    [id]
  );
  clearPublicCache();
  return rowCount > 0;
}

async function deleteReview(id) {
  const { rowCount } = await pool.query('DELETE FROM reviews WHERE id = $1', [id]);
  clearPublicCache();
  return rowCount > 0;
}

module.exports = {
  submitReview, listPublished, clearPublicCache, listForAdmin, publishReview, deleteReview,
};
