'use strict';

/**
 * leadStatsService.js — admin lead summary + funnel (#61).
 *
 * Operational tiles (total / pending / unassigned / today / active workers)
 * are always a live snapshot and must keep their existing meanings.
 *
 * When `period` is set, a nested `funnel` object is added for leads *created*
 * in that window (Europe/Kiev calendar dates).
 */

const VALID_PERIODS = new Set(['today', '7d', '30d', 'all']);

/**
 * @param {unknown} raw
 * @returns {string|null} null = legacy (no funnel)
 * @throws {{ statusCode: number, code: string, message: string }}
 */
function parseStatsPeriod(raw) {
  if (raw == null || raw === '') return null;
  const period = String(raw).trim().toLowerCase();
  if (!VALID_PERIODS.has(period)) {
    const err = new Error(
      `Invalid period "${raw}". Allowed: today, 7d, 30d, all`
    );
    err.statusCode = 400;
    err.code = 'INVALID_PERIOD';
    throw err;
  }
  return period;
}

/**
 * SQL boolean predicate (no leading AND) scoping leads by created_at in Kiev.
 * @param {'today'|'7d'|'30d'|'all'} period
 */
function periodCreatedSql(period) {
  const kievDay = `(created_at AT TIME ZONE 'Europe/Kiev')::date`;
  const today = `(NOW() AT TIME ZONE 'Europe/Kiev')::date`;
  switch (period) {
    case 'today':
      return `${kievDay} = ${today}`;
    case '7d':
      return `${kievDay} >= (${today} - 6)`;
    case '30d':
      return `${kievDay} >= (${today} - 29)`;
    case 'all':
      return 'TRUE';
    default:
      return 'TRUE';
  }
}

function toInt(v) {
  const x = typeof v === 'number' ? v : parseInt(v, 10);
  return Number.isFinite(x) ? x : 0;
}

function toMoney(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v * 100) / 100;
  if (typeof v === 'string' && v.trim() !== '') {
    const x = Number(v);
    if (Number.isFinite(x)) return Math.round(x * 100) / 100;
  }
  return 0;
}

/**
 * Ratio a/b, or null when denominator is 0 (UI shows «—»).
 * @param {number} numerator
 * @param {number} denominator
 * @returns {number|null}
 */
function safeRatio(numerator, denominator) {
  if (!denominator) return null;
  return Math.round((numerator / denominator) * 10000) / 10000;
}

/**
 * Live operational snapshot — same fields/semantics as pre-#61.
 * @param {import('pg').Pool} pool
 */
async function fetchOperationalStats(pool) {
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
  return {
    total_leads:      toInt(r.total_leads),
    active_workers:   toInt(r.active_workers),
    pending_leads:    toInt(r.pending_leads),
    unassigned_leads: toInt(r.unassigned_leads),
    today_leads:      toInt(r.today_leads),
  };
}

/**
 * Funnel for leads created in `period` (Europe/Kiev).
 * Status counts = current status of that cohort.
 * «Reached accepted» = accepted + completed + failed_contact
 *   (completed/failed leave the accepted status but still count as accepted once).
 *
 * @param {import('pg').Pool} pool
 * @param {'today'|'7d'|'30d'|'all'} period
 */
async function fetchFunnelStats(pool, period) {
  const scope = periodCreatedSql(period);

  const { rows } = await pool.query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE status = 'accepted')::int AS accepted,
       COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
       COUNT(*) FILTER (WHERE status = 'failed_contact')::int AS failed_contact,
       COUNT(*) FILTER (WHERE status = 'canceled')::int AS canceled,
       COUNT(*) FILTER (WHERE status = 'unassigned')::int AS unassigned,
       COUNT(*) FILTER (
         WHERE status IN ('accepted', 'completed', 'failed_contact')
       )::int AS reached_accepted,
       COALESCE(
         SUM(total_price) FILTER (WHERE status = 'completed'),
         0
       )::float8 AS completed_revenue
     FROM leads
     WHERE ${scope}`
  );

  const r = rows[0] ?? {};
  const total = toInt(r.total);
  const accepted = toInt(r.accepted);
  const completed = toInt(r.completed);
  const failedContact = toInt(r.failed_contact);
  const canceled = toInt(r.canceled);
  const unassigned = toInt(r.unassigned);
  const reachedAccepted = toInt(r.reached_accepted);
  const completedRevenue = toMoney(r.completed_revenue);

  const { rows: byServiceRows } = await pool.query(
    `SELECT
       service_type::text AS service_type,
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
       COALESCE(
         SUM(total_price) FILTER (WHERE status = 'completed'),
         0
       )::float8 AS revenue
     FROM leads
     WHERE ${scope}
     GROUP BY service_type
     ORDER BY total DESC, service_type ASC`
  );

  return {
    period,
    total,
    accepted,
    completed,
    failed_contact: failedContact,
    canceled,
    unassigned,
    reached_accepted: reachedAccepted,
    conversion_accepted: safeRatio(reachedAccepted, total),
    conversion_completed: safeRatio(completed, reachedAccepted),
    completed_revenue: completedRevenue,
    by_service: byServiceRows.map((row) => ({
      service_type: row.service_type,
      total: toInt(row.total),
      completed: toInt(row.completed),
      revenue: toMoney(row.revenue),
    })),
  };
}

/**
 * @param {import('pg').Pool} pool
 * @param {unknown} periodRaw  query.period
 */
async function buildLeadStats(pool, periodRaw) {
  const period = parseStatsPeriod(periodRaw);
  const operational = await fetchOperationalStats(pool);
  if (!period) return operational;

  const funnel = await fetchFunnelStats(pool, period);
  return { ...operational, funnel };
}

module.exports = {
  VALID_PERIODS,
  parseStatsPeriod,
  periodCreatedSql,
  safeRatio,
  toInt,
  toMoney,
  fetchOperationalStats,
  fetchFunnelStats,
  buildLeadStats,
};
