'use strict';

/**
 * routes/leads.js + controller
 *
 * POST   /api/leads             — public, rate-limited
 * GET    /api/leads             — admin, paginated
 * GET    /api/leads/stats       — admin summary (also /debug/stats alias)
 * GET    /api/leads/:id         — admin
 * POST   /api/leads/:id/assign   — admin, manual worker assign
 * PATCH  /api/leads/:id/complete — admin, accepted → completed
 * PATCH  /api/leads/:id/cancel   — admin, restricted statuses
 */

const express  = require('express');
const router   = express.Router();
const pool     = require('../../db/pool');
const { calcPrice }                    = require('../services/pricingService');
const assignmentService = require('../services/assignmentService');
const { resolveAcceptedLead } = assignmentService;
const telegramService                  = require('../services/telegramService');
const rateLimiter                      = require('../middlewares/rateLimiter');
const { validateLead, normalizePhone } = require('../middlewares/validateLead');
const auth                             = require('../middlewares/auth');
const { SPAM_WINDOW_MINUTES, ADMIN_CHAT_ID } = require('../../config/config');
const { respondLeadDbError }           = require('../utils/pgLeadError');

/** Fire-and-forget Telegram alert — never throws into the request path. */
function alertAdmin(message) {
  if (!ADMIN_CHAT_ID) return;
  telegramService
    .notifyAdminMessage(ADMIN_CHAT_ID, message)
    .catch((err) => console.error('[POST /leads] notifyAdmin failed:', err.message));
}

function failLeadDb(res, err, logPrefix) {
  alertAdmin(
    `Lead save failed (${logPrefix}): ${err.code || 'ERR'} ${String(err.message || '').slice(0, 400)}`
  );
  return respondLeadDbError(res, err, logPrefix);
}

// Statuses that mean the lead lifecycle is over — allow new lead from same phone
const TERMINAL_STATUSES = ['completed', 'canceled', 'failed_contact'];

// Statuses from which cancel is allowed (includes unassigned — stuck junk/duplicates)
const CANCELABLE_STATUSES = ['new', 'assigned', 'timeout', 'unassigned'];

// Mirrors lead_status_enum — validated before reaching PG (bad enum text would be a 500).
const LEAD_STATUSES = [
  'new', 'assigned', 'accepted', 'rejected', 'timeout',
  'completed', 'canceled', 'unassigned', 'failed_contact',
];

// ---------------------------------------------------------------------------
// POST /api/leads
// ---------------------------------------------------------------------------

router.post('/', rateLimiter, validateLead, async (req, res) => {
  const {
    name,
    phone,
    service_type,
    area,
    city_id,
    out_of_city = false,
    comment,
  } = req.body;

  // Validate comment: optional free-text, max 1000 characters.
  if (comment !== undefined && comment !== null) {
    if (typeof comment !== 'string') {
      return res.status(422).json({ error: 'Validation failed', fields: [{ field: 'comment', message: 'Must be a string' }] });
    }
    if (comment.length > 1000) {
      return res.status(422).json({ error: 'Validation failed', fields: [{ field: 'comment', message: 'Must be 1000 characters or fewer' }] });
    }
  }
  const commentValue = (typeof comment === 'string' ? comment.trim() : null) || null;

  // phone is already validated by validateLead middleware, but normalize here
  // for use in the DB query
  let phoneNormalized;
  try {
    phoneNormalized = normalizePhone(phone);
  } catch (e) {
    return res.status(422).json({ error: e.message, code: 'INVALID_PHONE' });
  }

  // ── Load city ────────────────────────────────────────────
  let city;
  try {
    const { rows } = await pool.query(
      `SELECT id, name, delivery_price, delivery_type
       FROM   cities
       WHERE  id = $1`,
      [city_id]
    );
    if (!rows.length) {
      return res.status(422).json({ error: 'City not found', code: 'INVALID_CITY' });
    }
    city = rows[0];
  } catch (err) {
    return failLeadDb(res, err, '[POST /leads] city lookup');
  }

  // ── Server-side price calculation ───────────────────────
  let totalPrice;
  try {
    totalPrice = calcPrice(service_type, area, out_of_city, city);
  } catch (err) {
    return res.status(err.statusCode ?? 422).json({
      error: err.message,
      code:  err.code ?? 'PRICING_ERROR',
    });
  }

  // ── Anti-spam / deduplication (10-minute window) ────────
  let existingLead = null;
  try {
    const { rows } = await pool.query(
      `SELECT id, status
       FROM   leads
       WHERE  phone_normalized = $1
         AND  created_at > NOW() - ($2 || ' minutes')::INTERVAL
       ORDER BY created_at DESC
       LIMIT 1`,
      [phoneNormalized, SPAM_WINDOW_MINUTES]
    );
    existingLead = rows[0] ?? null;
  } catch (err) {
    return failLeadDb(res, err, '[POST /leads] spam check');
  }

  // ── Upsert lead ─────────────────────────────────────────
  let leadId;

  if (existingLead && !TERMINAL_STATUSES.includes(existingLead.status)) {
    // Active duplicate: update fields and force re-assignment for current city/service.
    // This prevents stale worker-city mismatch when customer resubmits with another city.
    try {
      await pool.query(
        `UPDATE leads
         SET    service_type = $1,
                area         = $2,
                total_price  = $3,
                out_of_city  = $4,
                city_id      = $5,
                worker_id    = NULL,
                status       = 'new',
                comment      = $6,
                updated_at   = NOW()
         WHERE  id = $7`,
        [service_type, area, totalPrice, out_of_city, city_id, commentValue, existingLead.id]
      );
      leadId = existingLead.id;
    } catch (err) {
      return failLeadDb(res, err, '[POST /leads] update existing lead');
    }
  } else {
    // New lead
    try {
      const { rows } = await pool.query(
        `INSERT INTO leads
           (name, phone_normalized, phone_raw, service_type,
            area, total_price, city_id, out_of_city, comment, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'new')
         RETURNING id`,
        [name, phoneNormalized, phone, service_type,
         area, totalPrice, city_id, out_of_city, commentValue]
      );
      leadId = rows[0].id;
    } catch (err) {
      return failLeadDb(res, err, '[POST /leads] insert lead');
    }
  }

  // ── Assign worker (awaited — response reflects real outcome) ──
  let assignmentResult;
  try {
    assignmentResult = await assignmentService.assignLead(leadId, city_id);
  } catch (err) {
    console.error(`[POST /leads] assignLead failed for lead ${leadId}:`, err);
    // Lead is already persisted; alert admin and return 201 with a truthful flag.
    alertAdmin(
      `Lead #${leadId}: assignment failed after save — ${String(err.message || err).slice(0, 400)}`
    );
    return res.status(201).json({
      lead_id:         leadId,
      total_price:     totalPrice,
      status:          'new',
      assigned:        false,
      assigned_worker: null,
      message:         'Lead received. Assignment failed — admin has been notified.',
    });
  }

  return res.status(201).json({
    lead_id:         leadId,
    total_price:     totalPrice,
    status:          assignmentResult.status,
    assigned:        assignmentResult.assigned,
    assigned_worker: assignmentResult.worker
      ? { id: assignmentResult.worker.id, name: assignmentResult.worker.name }
      : null,
    message:         assignmentResult.assigned
      ? 'Lead received. A specialist will contact you shortly.'
      : 'Lead received. No specialists available right now — we will call you back.',
  });
});

// ---------------------------------------------------------------------------
// GET /api/leads  (admin, paginated)
// ---------------------------------------------------------------------------

router.get('/', auth, async (req, res) => {
  const limit  = Math.min(parseInt(req.query.limit, 10)  || 50, 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0,  0);
  const status = req.query.status ?? null;

  if (status !== null && !LEAD_STATUSES.includes(status)) {
    return res.status(400).json({
      error: `Unknown status "${status}". Allowed: ${LEAD_STATUSES.join(', ')}.`,
      code:  'INVALID_STATUS',
    });
  }

  const SORT_MAP = {
    'created_at_desc': 'l.created_at DESC',
    'created_at_asc':  'l.created_at ASC',
  };
  const orderBy = SORT_MAP[req.query.sort] ?? 'l.created_at DESC';

  const conditions = [];
  const values     = [];
  let   idx        = 1;

  if (status) {
    conditions.push(`l.status = $${idx++}`);
    values.push(status);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  try {
    const countRes = await pool.query(
      `SELECT COUNT(*) FROM leads l ${where}`,
      values
    );
    const total = parseInt(countRes.rows[0].count, 10);

    values.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT l.id, l.name, l.phone_normalized, l.phone_raw, l.service_type,
              l.area, l.total_price, l.city_id, l.out_of_city, l.status,
              l.comment, l.created_at, l.updated_at,
              c.name AS city_name,
              -- Only expose current assignee; stale worker_id on unassigned/new must not leak.
              CASE
                WHEN l.status IN ('unassigned', 'new', 'canceled') THEN NULL
                ELSE w.id
              END AS worker_id,
              CASE
                WHEN l.status IN ('unassigned', 'new', 'canceled') THEN NULL
                ELSE w.name
              END AS worker_name
       FROM   leads l
       LEFT JOIN cities  c ON c.id = l.city_id
       LEFT JOIN workers w ON w.id = l.worker_id
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${idx++} OFFSET $${idx++}`,
      values
    );

    res.json({
      total,
      limit,
      offset,
      data: rows,
    });
  } catch (err) {
    console.error('[GET /leads]', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/leads/stats  (admin) — must be before /:id
// Alias: /debug/stats (older clients)
//
// Tile semantics (must match the Заявки UI badges/filters):
//   Сьогодні        — created on the current calendar day in Europe/Kiev
//   Очікують        — status IN (new, assigned) — waiting to be sent / accepted
//   Без виконавця   — status = unassigned — same as badge «Без виконавця»
//   Активні виконавці — workers.is_active
// ---------------------------------------------------------------------------

async function sendLeadStats(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT
         COUNT(*)::int AS total_leads,
         COUNT(*) FILTER (WHERE status IN ('new', 'assigned'))::int AS pending_leads,
         COUNT(*) FILTER (WHERE status = 'unassigned')::int AS unassigned_leads,
         COUNT(*) FILTER (
           WHERE (created_at AT TIME ZONE 'Europe/Kiev')::date
               = (NOW() AT TIME ZONE 'Europe/Kiev')::date
         )::int AS today_leads,
         (SELECT COUNT(*)::int FROM workers WHERE is_active = TRUE) AS active_workers
       FROM leads`
    );
    const r = rows[0] ?? {};
    const n = (v) => {
      const x = typeof v === 'number' ? v : parseInt(v, 10);
      return Number.isFinite(x) ? x : 0;
    };
    res.json({
      total_leads:      n(r.total_leads),
      active_workers:   n(r.active_workers),
      pending_leads:    n(r.pending_leads),
      unassigned_leads: n(r.unassigned_leads),
      today_leads:      n(r.today_leads),
    });
  } catch (err) {
    console.error('[GET /leads/stats]', err);
    res.status(500).json({ error: 'Database error' });
  }
}

router.get('/stats', auth, sendLeadStats);
router.get('/debug/stats', auth, sendLeadStats);

// ---------------------------------------------------------------------------
// GET /api/leads/:id  (admin)
// ---------------------------------------------------------------------------

router.get('/:id', auth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ error: 'Invalid lead id' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT
         l.*,
         c.name AS city_name,
         w.name AS worker_name,
         w.phone AS worker_phone,
         COALESCE(
           json_agg(
             json_build_object(
               'worker_id',  la.worker_id,
               'status',     la.status,
               'created_at', la.created_at
             ) ORDER BY la.created_at
           ) FILTER (WHERE la.id IS NOT NULL),
           '[]'
         ) AS assignment_history
       FROM   leads l
       LEFT JOIN cities           c  ON c.id = l.city_id
       LEFT JOIN workers          w  ON w.id = l.worker_id
       LEFT JOIN lead_assignments la ON la.lead_id = l.id
       WHERE  l.id = $1
       GROUP BY l.id, c.name, w.name, w.phone`,
      [id]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Lead not found' });
    }
    return res.json(rows[0]);

  } catch (err) {
    console.error('[GET /leads/:id]', err);
    return res.status(500).json({ error: 'Database error' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/leads/:id/assign  (admin) — manual assign to a concrete worker
// ---------------------------------------------------------------------------

router.post('/:id/assign', auth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ error: 'Invalid lead id', code: 'INVALID_INPUT' });
  }

  const workerId = parseInt(req.body?.worker_id, 10);
  if (!Number.isFinite(workerId) || workerId < 1) {
    return res.status(400).json({
      error: 'Body must include a positive integer worker_id',
      code:  'INVALID_INPUT',
    });
  }

  try {
    const result = await assignmentService.assignLeadToWorker(id, workerId);
    return res.json(result);
  } catch (err) {
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      console.error(`[POST /leads/${id}/assign]`, err);
      return res.status(500).json({ error: 'Database error' });
    }
    return res.status(status).json({
      error: err.message,
      code:  err.code ?? undefined,
    });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/leads/:id/complete  (admin) — accepted → completed (#58)
// ---------------------------------------------------------------------------

router.patch('/:id/complete', auth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ error: 'Invalid lead id', code: 'INVALID_INPUT' });
  }

  try {
    const result = await resolveAcceptedLead(id, 'completed', { source: 'admin' });
    return res.json({
      lead_id: id,
      status:  result.status,
      already_resolved: Boolean(result.alreadyResolved),
    });
  } catch (err) {
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      console.error(`[PATCH /leads/${id}/complete]`, err);
      return res.status(500).json({ error: 'Database error' });
    }
    return res.status(status).json({
      error: err.message,
      code:  err.code ?? undefined,
    });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/leads/:id/cancel  (admin)
// Cancel only allowed from: new, assigned, timeout
// ---------------------------------------------------------------------------

router.patch('/:id/cancel', auth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ error: 'Invalid lead id' });
  }

  try {
    // One conditional UPDATE: a worker accepting in parallel can't be overwritten.
    const { rows } = await pool.query(
      `UPDATE leads
       SET    status     = 'canceled',
              updated_at = NOW()
       WHERE  id = $1
         AND  status = ANY($2::lead_status_enum[])
       RETURNING id`,
      [id, CANCELABLE_STATUSES]
    );

    if (!rows.length) {
      const { rows: current } = await pool.query(`SELECT status FROM leads WHERE id = $1`, [id]);
      if (!current.length) {
        return res.status(404).json({ error: 'Lead not found' });
      }
      return res.status(400).json({
        error: `Cannot cancel a lead with status "${current[0].status}". Allowed: ${CANCELABLE_STATUSES.join(', ')}.`,
        code:  'INVALID_TRANSITION',
      });
    }

    return res.json({ lead_id: id, status: 'canceled' });

  } catch (err) {
    console.error('[PATCH /leads/:id/cancel]', err);
    return res.status(500).json({ error: 'Database error' });
  }
});

module.exports = router;
