'use strict';

/**
 * routes/reviews.js
 *
 * GET    /api/reviews             — public, published only, cached
 * GET    /api/reviews/form-token  — public, signed token for the form
 * POST   /api/reviews             — public, goes to moderation
 * GET    /api/reviews/admin       — admin, ?status=pending|published
 * PATCH  /api/reviews/:id/publish — admin
 * DELETE /api/reviews/:id         — admin
 */

const express   = require('express');
const rateLimit = require('express-rate-limit');
const auth      = require('../middlewares/auth');
const { reviewClient }   = require('../middlewares/reviewClient');
const { validateReview } = require('../middlewares/validateReview');
const { issueToken, verifyToken, MIN_AGE_MS } = require('../utils/formToken');
const reviewService = require('../services/reviewService');

const router = express.Router();

const limiter = (options) => rateLimit({
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many requests', code: 'RATE_LIMITED' },
  ...options,
});

// Attempts, not stored reviews: leaves room for typos, stops hammering.
const perClientLimiter = limiter({
  windowMs: 10 * 60_000,
  max: 10,
  skip: (req) => !req.clientKey,
  keyGenerator: (req) => req.clientKey,
});

// Runs second, so one blocked visitor can't eat the shared allowance.
const globalLimiter = limiter({
  windowMs: 60_000,
  max: 60,
  keyGenerator: () => 'all',
});

function serverError(res, err, logPrefix) {
  console.error(logPrefix, err);
  return res.status(500).json({ error: 'Database error' });
}

// ── Public ───────────────────────────────────────────────────────────────────

router.get('/', async (_req, res) => {
  try {
    const page = await reviewService.listPublished();
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(page);
  } catch (err) {
    serverError(res, err, '[GET /reviews]');
  }
});

router.get('/form-token', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ token: issueToken(), min_age_ms: MIN_AGE_MS });
});

router.post(
  '/',
  reviewClient,
  perClientLimiter,
  globalLimiter,
  express.json({ limit: '8kb' }),
  validateReview,
  async (req, res) => {
    // Honeypot: the field is hidden from people. Pretend success so the bot learns nothing.
    if (req.body.website) return res.status(201).json({ status: 'pending' });

    const token = verifyToken(req.body.token);
    if (!token.ok) return res.status(400).json({ error: 'Form token rejected', code: token.code });

    try {
      await reviewService.submitReview(req.review, { nonce: token.nonce, clientKey: req.clientKey });
      return res.status(201).json({ status: 'pending' });
    } catch (err) {
      if (err.statusCode) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      return serverError(res, err, '[POST /reviews]');
    }
  }
);

// ── Admin ────────────────────────────────────────────────────────────────────

router.get('/admin', auth, async (req, res) => {
  const status = req.query.status ?? 'pending';
  if (status !== 'pending' && status !== 'published') {
    return res.status(400).json({ error: 'Unknown status. Allowed: pending, published.', code: 'INVALID_STATUS' });
  }
  const limit  = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

  try {
    res.json(await reviewService.listForAdmin({ published: status === 'published', limit, offset }));
  } catch (err) {
    serverError(res, err, '[GET /reviews/admin]');
  }
});

/** SERIAL is int4 — anything else can't be a review id. */
function parseId(req, res, next) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    return res.status(400).json({ error: 'Invalid review id', code: 'INVALID_INPUT' });
  }
  req.reviewId = id;
  next();
}

router.patch('/:id/publish', auth, parseId, async (req, res) => {
  try {
    if (!(await reviewService.publishReview(req.reviewId))) {
      return res.status(404).json({ error: 'Review not found', code: 'NOT_FOUND' });
    }
    return res.json({ id: req.reviewId, status: 'published' });
  } catch (err) {
    return serverError(res, err, '[PATCH /reviews/:id/publish]');
  }
});

router.delete('/:id', auth, parseId, async (req, res) => {
  try {
    if (!(await reviewService.deleteReview(req.reviewId))) {
      return res.status(404).json({ error: 'Review not found', code: 'NOT_FOUND' });
    }
    return res.status(204).send();
  } catch (err) {
    return serverError(res, err, '[DELETE /reviews/:id]');
  }
});

module.exports = router;
