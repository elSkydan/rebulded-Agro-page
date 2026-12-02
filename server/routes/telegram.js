'use strict';

/**
 * server/routes/telegram.js
 *
 * Receives Telegram Bot webhook updates (POST /api/telegram/webhook).
 *
 * Design:
 *   • Responds HTTP 200 immediately — Telegram MUST receive 200 quickly or
 *     it will retry the update, causing duplicate processing.
 *   • All async processing runs inside setImmediate() after the response.
 *   • Identity is verified BEFORE any DB write for Accept / Reject / outcomes,
 *     using the shared verifyWorkerTelegramIdentity helper.
 *   • User-facing errors are mapped to friendly Telegram toast messages via
 *     answerCallbackQuery.  Internal details NEVER reach the user.
 *
 * Callback data format:
 *   { l: leadId, w: workerId, a: 'accept' | 'reject' | 'complete' | 'fail_contact' }
 *
 * Flows:
 *   accept       → verifyIdentity → acceptLead → editMessage (contacts + outcome buttons)
 *   reject       → verifyIdentity → applyWorkerResponse → editMessage (decliner)
 *   complete     → verifyIdentity → resolveAcceptedLead(completed)
 *   fail_contact → verifyIdentity → resolveAcceptedLead(failed_contact)
 *   message      → contractor onboarding /start + candidate → admin (#62)
 */

const express                          = require('express');
const router                           = express.Router();
const { acceptLead,
        applyWorkerResponse,
        resolveAcceptedLead,
        verifyWorkerTelegramIdentity } = require('../services/assignmentService');
const telegramService                  = require('../services/telegramService');
const { handleContractorInboundMessage } = require('../services/contractorOnboardingService');
const {
  ADMIN_CHAT_ID,
  CONTRACTOR_START_COOLDOWN_MINUTES,
} = require('../../config/config');
const pool                             = require('../../db/pool');
const { WORKER,
        ADMIN,
        getCallbackErrorMessage }      = require('../services/telegramTexts');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Structured JSON logger — all lines are grep-friendly with a consistent prefix.
 *
 * @param {'info'|'error'} level
 * @param {string}         prefix  — e.g. '[telegram:callback]'
 * @param {object}         data
 */
function logEvent(level, prefix, data) {
  const line = JSON.stringify({ ...data, timestamp: new Date().toISOString() });
  (level === 'error' ? console.error : console.log)(`${prefix} ${line}`);
}

async function fetchLeadForMessage(leadId) {
  try {
    const { rows } = await pool.query(
      `SELECT l.name, l.phone_normalized, l.service_type, l.area,
              l.total_price, l.city_id, l.out_of_city, l.comment,
              c.name AS city_name
       FROM   leads l
       LEFT JOIN cities c ON c.id = l.city_id
       WHERE  l.id = $1`,
      [leadId]
    );
    return rows[0] ?? null;
  } catch (err) {
    console.error(
      `[telegram:error] lead fetch failed (lead ${leadId}):`,
      err.message
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// POST /api/telegram/webhook
// ---------------------------------------------------------------------------

// Middleware 1 — raw request logger.
router.post('/webhook', (req, res, next) => {
  console.log('[telegram:webhook] incoming update:', JSON.stringify(req.body));
  next();
});

// Middleware 2 — main handler
router.post('/webhook', (req, res) => {
  // ACK immediately — never let processing latency cause Telegram retries
  res.sendStatus(200);

  setImmediate(async () => {
    let callbackQueryId;

    try {
      const update = req.body;

      if (update?.message) {
        await handleInboundMessage(update.message);
        return;
      }

      if (!update?.callback_query) {
        console.log('[telegram:webhook] unsupported update ignored');
        return;
      }

      const cq             = update.callback_query;
      callbackQueryId      = cq.id;
      const telegramChatId = cq.from?.id;
      const messageId      = cq.message?.message_id;

      // ── Parse callback_data ────────────────────────────────────────────
      let parsed;
      try {
        parsed = JSON.parse(cq.data);
      } catch {
        console.error('[telegram:webhook] unparseable callback_data:', cq.data);
        await telegramService.answerCallback(callbackQueryId, WORKER.invalidButton).catch(() => {});
        return;
      }

      const { l: leadIdRaw, w: workerIdRaw, a: action } = parsed;
      const leadId   = Number(leadIdRaw);
      const workerId = Number(workerIdRaw);

      if (!Number.isFinite(leadId) || !Number.isFinite(workerId) || !action) {
        console.error('[telegram:webhook] invalid callback payload:', JSON.stringify(parsed));
        await telegramService.answerCallback(callbackQueryId, WORKER.invalidButton).catch(() => {});
        return;
      }

      logEvent('info', '[telegram:callback]', {
        event:            'callback_received',
        callback_id:      callbackQueryId,
        telegram_user_id: telegramChatId,
        action,
        worker_id:        workerId,
        lead_id:          leadId,
      });

      // ── Route by action ───────────────────────────────────────────────
      if (action === 'accept') {
        await handleAccept({ leadId, workerId, telegramChatId, messageId, callbackQueryId });
      } else if (action === 'reject') {
        await handleReject({ leadId, workerId, telegramChatId, messageId, callbackQueryId });
      } else if (action === 'complete') {
        await handleOutcome({
          leadId, workerId, telegramChatId, messageId, callbackQueryId,
          outcome: 'completed',
        });
      } else if (action === 'fail_contact') {
        await handleOutcome({
          leadId, workerId, telegramChatId, messageId, callbackQueryId,
          outcome: 'failed_contact',
        });
      } else {
        console.error('[telegram:webhook] unknown action:', action);
        await telegramService.answerCallback(callbackQueryId, WORKER.unknownAction).catch(() => {});
      }

    } catch (err) {
      logEvent('error', '[telegram:error]', {
        event:  'unhandled_webhook_error',
        error:  err.message,
        code:   err.code   ?? null,
        status: err.statusCode ?? null,
      });

      try {
        if (callbackQueryId) {
          const userMsg = getCallbackErrorMessage(err);
          await telegramService.answerCallback(callbackQueryId, userMsg).catch(() => {});
        }
      } catch (_) { /* answerCallback failure must not propagate */ }
    }
  });
});

/**
 * Private-chat text /start and candidate inbound (#62).
 * Never throws into Telegram retries — errors are logged here.
 */
async function handleInboundMessage(message) {
  try {
    const result = await handleContractorInboundMessage({
      pool,
      telegram: telegramService,
      adminChatId: ADMIN_CHAT_ID,
      startCooldownMinutes: CONTRACTOR_START_COOLDOWN_MINUTES,
      message,
    });
    logEvent('info', '[telegram:inbound]', {
      event:   'message_handled',
      kind:    result.kind ?? null,
      handled: Boolean(result.handled),
      reason:  result.reason ?? null,
      chat_id: message?.chat?.id ?? message?.from?.id ?? null,
    });
  } catch (err) {
    logEvent('error', '[telegram:inbound]', {
      event: 'message_handler_error',
      error: err.message,
      chat_id: message?.chat?.id ?? message?.from?.id ?? null,
    });
  }
}

// ---------------------------------------------------------------------------
// Accept handler
// ---------------------------------------------------------------------------

async function handleAccept({ leadId, workerId, telegramChatId, messageId, callbackQueryId }) {
  await verifyWorkerTelegramIdentity(workerId, telegramChatId);

  const result = await acceptLead(workerId, leadId);

  if (result.result === 'success') {
    const leadData = await fetchLeadForMessage(leadId);
    const confirmText = telegramService.buildLeadText(leadId, leadData, 'accepted');
    const outcomeKb = telegramService.buildOutcomeKeyboard(leadId, workerId);

    logEvent('info', '[telegram:callback]', {
      event:     'accept_success',
      lead_id:   leadId,
      worker_id: workerId,
      already:   Boolean(result.alreadyAccepted),
    });

    await Promise.allSettled([
      messageId
        ? telegramService.editMessageText(telegramChatId, messageId, confirmText, outcomeKb)
        : Promise.resolve(),
      result.alreadyAccepted
        ? Promise.resolve()
        : telegramService.notifyAdmin(ADMIN_CHAT_ID, leadId, ADMIN.reasons.acceptedBy(workerId)),
      telegramService.answerCallback(
        callbackQueryId,
        result.alreadyAccepted ? WORKER.toastConfirmed : WORKER.toastAccepted,
      ),
    ]);

    for (const loser of (result.rejectedWorkers ?? [])) {
      if (!loser.message_id || !loser.telegram_chat_id) continue;
      telegramService
        .editMessageText(
          loser.telegram_chat_id,
          loser.message_id,
          WORKER.takenByOther(leadId)
        )
        .catch(err =>
          console.error(
            `[telegram:error] editMessage for rejected worker ${loser.worker_id} failed:`,
            err.message
          )
        );
    }

  } else if (result.result === 'already_taken') {
    logEvent('info', '[telegram:callback]', {
      event:     'accept_already_taken',
      lead_id:   leadId,
      worker_id: workerId,
    });

    await Promise.allSettled([
      messageId
        ? telegramService.editMessageText(
            telegramChatId, messageId,
            WORKER.alreadyTaken(leadId)
          )
        : Promise.resolve(),
      telegramService.answerCallback(callbackQueryId, WORKER.toastTaken),
    ]);

  } else {
    await telegramService.answerCallback(callbackQueryId, WORKER.toastConfirmed).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Reject handler
// ---------------------------------------------------------------------------

async function handleReject({ leadId, workerId, telegramChatId, messageId, callbackQueryId }) {
  await verifyWorkerTelegramIdentity(workerId, telegramChatId);

  await applyWorkerResponse(leadId, workerId, telegramChatId, 'reject');

  logEvent('info', '[telegram:callback]', {
    event:     'reject_success',
    lead_id:   leadId,
    worker_id: workerId,
  });

  await Promise.allSettled([
    messageId
      ? telegramService.editMessageText(
          telegramChatId, messageId,
          WORKER.declined(leadId)
        )
      : Promise.resolve(),
    telegramService.answerCallback(callbackQueryId, WORKER.toastDeclined),
  ]);
}

// ---------------------------------------------------------------------------
// Outcome handler (complete / fail_contact) — #58
// ---------------------------------------------------------------------------

async function handleOutcome({
  leadId, workerId, telegramChatId, messageId, callbackQueryId, outcome,
}) {
  await verifyWorkerTelegramIdentity(workerId, telegramChatId);

  const result = await resolveAcceptedLead(leadId, outcome, {
    workerId,
    source: 'worker',
  });

  const leadData = await fetchLeadForMessage(leadId);
  const text = telegramService.buildLeadText(leadId, leadData, outcome);
  const toast = result.alreadyResolved
    ? WORKER.toastAlreadyDone
    : (outcome === 'completed' ? WORKER.toastCompleted : WORKER.toastFailedContact);

  logEvent('info', '[telegram:callback]', {
    event:     outcome === 'completed' ? 'complete_success' : 'fail_contact_success',
    lead_id:   leadId,
    worker_id: workerId,
    already:   Boolean(result.alreadyResolved),
  });

  await Promise.allSettled([
    messageId
      ? telegramService.editMessageText(telegramChatId, messageId, text)
      : Promise.resolve(),
    telegramService.answerCallback(callbackQueryId, toast),
  ]);
}

module.exports = router;
