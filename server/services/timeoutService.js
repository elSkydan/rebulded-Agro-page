'use strict';

/**
 * timeoutService.js
 *
 * Cron: every minute.
 * Case 1 — 'assigned' leads past TIMEOUT_MINUTES → timeout + 1 reassignment attempt
 * Case 2 — 'accepted' past ACCEPTED_TTL_MINUTES → reminder to worker (once)
 * Case 3 — 'accepted' past FAILED_CONTACT_TTL_MINUTES → failed_contact + admin notify
 *
 * FOR UPDATE SKIP LOCKED prevents double-processing under concurrent cron ticks.
 * Max 1 reassignment attempt per lead per timeout event.
 */

const pool             = require('../../db/pool');
const { reassignLead, resolveAcceptedLead } = require('./assignmentService');
const telegramService  = require('./telegramService');
const { ADMIN }        = require('./telegramTexts');
const {
  TIMEOUT_MINUTES,
  ACCEPTED_TTL_MINUTES,
  FAILED_CONTACT_TTL_MINUTES,
  ADMIN_CHAT_ID,
} = require('../../config/config');

const BATCH_SIZE = 20;

function log(event, leadId, workerId = null) {
  try {
    console.log(JSON.stringify({
      event,
      leadId,
      workerId,
      timestamp: new Date().toISOString(),
    }));
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// Case 1: assigned → timeout → try 1 reassignment
// ---------------------------------------------------------------------------

async function processAssignedTimeouts() {
  const client = await pool.connect();
  let timedOutIds = [];

  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      `SELECT id
       FROM   leads
       WHERE  status     = 'assigned'
         AND  updated_at < NOW() - ($1 || ' minutes')::INTERVAL
       ORDER BY updated_at ASC
       LIMIT  $2
       FOR UPDATE SKIP LOCKED`,
      [TIMEOUT_MINUTES, BATCH_SIZE]
    );

    timedOutIds = rows.map(r => r.id);

    if (!timedOutIds.length) {
      await client.query('ROLLBACK');
      return;
    }

    // Bulk-mark timeout — individual reassignment happens outside this tx
    await client.query(
      `UPDATE leads
       SET    status = 'timeout', updated_at = NOW()
       WHERE  id = ANY($1::int[])`,
      [timedOutIds]
    );

    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[timeoutService] processAssignedTimeouts:', err.message);
    return;
  } finally {
    client.release();
  }

  // One reassignment attempt per lead — failure is logged, not re-thrown
  for (const leadId of timedOutIds) {
    log('lead_timeout', leadId, null);
    try {
      await reassignLead(leadId, 'timeout');
    } catch (err) {
      console.error(`[timeoutService] reassignLead failed for lead ${leadId}:`, err.message);
      // No further attempts — lead stays in current status (unassigned or timeout)
    }
  }
}

// ---------------------------------------------------------------------------
// Case 2: accepted past reminder TTL → nudge worker once (#58)
// Does NOT change lead status and does NOT bump updated_at.
// ---------------------------------------------------------------------------

async function processAcceptedReminders() {
  const client = await pool.connect();
  let batch = [];

  try {
    await client.query('BEGIN');

    // Still inside the failed-contact window: remind, don't auto-fail yet.
    const { rows } = await client.query(
      `SELECT l.id,
              l.worker_id,
              w.telegram_chat_id
       FROM   leads l
       JOIN   workers w ON w.id = l.worker_id
       WHERE  l.status = 'accepted'
         AND  l.contact_reminder_sent_at IS NULL
         AND  l.updated_at <  NOW() - ($1 || ' minutes')::INTERVAL
         AND  l.updated_at >= NOW() - ($2 || ' minutes')::INTERVAL
       ORDER BY l.updated_at ASC
       LIMIT  $3
       FOR UPDATE OF l SKIP LOCKED`,
      [ACCEPTED_TTL_MINUTES, FAILED_CONTACT_TTL_MINUTES, BATCH_SIZE]
    );

    batch = rows;

    if (!batch.length) {
      await client.query('ROLLBACK');
      return;
    }

    // Mark reminder sent without touching updated_at (failed_contact clock stays on Accept).
    await client.query(
      `UPDATE leads
       SET    contact_reminder_sent_at = NOW()
       WHERE  id = ANY($1::int[])`,
      [batch.map(r => r.id)]
    );

    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[timeoutService] processAcceptedReminders:', err.message);
    return;
  } finally {
    client.release();
  }

  for (const row of batch) {
    log('lead_accepted_reminder', row.id, row.worker_id);
    telegramService
      .sendOutcomeReminder(row.telegram_chat_id, row.id, row.worker_id)
      .catch(err =>
        console.error(
          `[timeoutService] sendOutcomeReminder failed for lead ${row.id}:`,
          err.message
        )
      );
  }
}

// ---------------------------------------------------------------------------
// Case 3: accepted past long TTL → failed_contact + admin notify (#58)
// ---------------------------------------------------------------------------

async function processAcceptedFailedContact() {
  const client = await pool.connect();
  let expiredIds = [];

  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      `SELECT id
       FROM   leads
       WHERE  status     = 'accepted'
         AND  updated_at < NOW() - ($1 || ' minutes')::INTERVAL
       ORDER BY updated_at ASC
       LIMIT  $2
       FOR UPDATE SKIP LOCKED`,
      [FAILED_CONTACT_TTL_MINUTES, BATCH_SIZE]
    );

    expiredIds = rows.map(r => r.id);

    if (!expiredIds.length) {
      await client.query('ROLLBACK');
      return;
    }

    // Commit the lock selection; resolveAcceptedLead opens its own transactions.
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[timeoutService] processAcceptedFailedContact:', err.message);
    return;
  } finally {
    client.release();
  }

  for (const leadId of expiredIds) {
    try {
      const result = await resolveAcceptedLead(leadId, 'failed_contact', { source: 'cron' });
      if (result.alreadyResolved) continue;

      log('lead_failed_contact', leadId, result.worker_id ?? null);
      telegramService
        .notifyAdmin(ADMIN_CHAT_ID, leadId, ADMIN.reasons.noContact)
        .catch(err =>
          console.error(`[timeoutService] notifyAdmin failed for lead ${leadId}:`, err.message)
        );
    } catch (err) {
      // INVALID_TRANSITION / CONFLICT — lead moved meanwhile; skip quietly.
      if (err.code === 'INVALID_TRANSITION' || err.code === 'CONFLICT' || err.code === 'NOT_FOUND') {
        continue;
      }
      console.error(
        `[timeoutService] resolveAcceptedLead failed for lead ${leadId}:`,
        err.message
      );
    }
  }
}

/** @deprecated name kept for callers/tests — now the long TTL path. */
async function processAcceptedTTL() {
  return processAcceptedFailedContact();
}

// ---------------------------------------------------------------------------
// handleLeadTimeout — single-lead timeout (callable on demand or by cron)
// ---------------------------------------------------------------------------

async function handleLeadTimeout(leadId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: leadRows } = await client.query(
      `SELECT id, status FROM leads WHERE id = $1 FOR UPDATE`,
      [leadId]
    );

    if (!leadRows.length) {
      await client.query('ROLLBACK');
      return { result: 'not_found' };
    }

    const { status } = leadRows[0];

    if (!['assigned', 'new'].includes(status)) {
      await client.query('ROLLBACK');
      return { result: 'skipped', status };
    }

    // Mark stale pending assignments as timeout
    const { rowCount: timedOut } = await client.query(
      `UPDATE lead_assignments
       SET    status = 'timeout'
       WHERE  lead_id    = $1
         AND  status     = 'sent'
         AND  created_at < NOW() - ($2 || ' minutes')::INTERVAL`,
      [leadId, TIMEOUT_MINUTES]
    );

    // Check whether any worker already accepted
    const { rows: acceptedRows } = await client.query(
      `SELECT COUNT(*) AS count
       FROM   lead_assignments
       WHERE  lead_id = $1 AND status = 'accepted'`,
      [leadId]
    );
    const acceptedCount = parseInt(acceptedRows[0].count, 10);

    if (acceptedCount === 0) {
      await client.query(
        `UPDATE leads
         SET    status     = 'unassigned',
                worker_id  = NULL,
                updated_at = NOW()
         WHERE  id = $1`,
        [leadId]
      );
      await client.query('COMMIT');

      log('lead_timeout', leadId, null);

      telegramService
        .notifyAdmin(ADMIN_CHAT_ID, leadId, ADMIN.reasons.timedOut)
        .catch(err => console.error('[timeoutService] notifyAdmin failed:', err.message));

      return { result: 'expired', timedOutCount: timedOut ?? 0 };
    }

    await client.query('COMMIT');
    return { result: 'accepted_exists', timedOutCount: timedOut ?? 0 };

  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error(`[handleLeadTimeout] lead ${leadId}:`, err.message);
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Start cron
// ---------------------------------------------------------------------------

function startTimeoutCron() {
  const cron = require('node-cron');

  cron.schedule('* * * * *', async () => {
    try {
      await processAssignedTimeouts();
      await processAcceptedReminders();
      await processAcceptedFailedContact();
    } catch (err) {
      console.error('[timeoutService] cron tick error:', err.message);
    }
  });

  console.log(
    `[timeoutService] Cron started (every minute); ` +
    `reminder=${ACCEPTED_TTL_MINUTES}m, failed_contact=${FAILED_CONTACT_TTL_MINUTES}m`
  );
}

module.exports = {
  startTimeoutCron,
  handleLeadTimeout,
  processAcceptedReminders,
  processAcceptedFailedContact,
  processAcceptedTTL,
};
