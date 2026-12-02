'use strict';

/**
 * contractorOnboardingService — Telegram /start + candidate inbound (#62).
 *
 * Registered workers (row in `workers` by telegram_chat_id) get a short hint
 * and never create "candidate" admin noise.
 *
 * Unknown private chats:
 *   • /start → Ukrainian welcome; admin is notified at most once per cooldown
 *   • free text → forwarded to admin + ack to the candidate
 *
 * Pure orchestration: pool + telegram deps are injected for tests.
 */

const { escapeHtml } = require('./telegramTexts');

/** Default admin-notify cooldown for repeated /start from the same chat. */
const DEFAULT_START_COOLDOWN_MINUTES = 30;

/**
 * Parse a bot command from message text.
 * Supports `/start`, `/start@BotName`, `/start contractor`, `/start@Bot contractor`.
 *
 * @param {unknown} text
 * @returns {{ command: string, payload: string } | null}
 */
function parseBotCommand(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const m = trimmed.match(/^\/([a-zA-Z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  return {
    command: m[1].toLowerCase(),
    payload: (m[3] || '').trim(),
  };
}

/**
 * @param {import('pg').Pool} pool
 * @param {number|string|bigint} chatId
 * @returns {Promise<{ id: number, name: string, is_active: boolean } | null>}
 */
async function findWorkerByChatId(pool, chatId) {
  const id = Number(chatId);
  if (!Number.isFinite(id)) return null;
  const { rows } = await pool.query(
    `SELECT id, name, is_active
     FROM   workers
     WHERE  telegram_chat_id = $1
     LIMIT  1`,
    [id]
  );
  return rows[0] ?? null;
}

/**
 * Atomically claim an admin /start notification slot for this chat.
 * Returns true when the admin should be notified.
 *
 * @param {import('pg').Pool} pool
 * @param {number} chatId
 * @param {number} cooldownMinutes
 */
async function claimStartAdminNotify(pool, chatId, cooldownMinutes) {
  const minutes = Math.max(1, Number(cooldownMinutes) || DEFAULT_START_COOLDOWN_MINUTES);
  const { rows } = await pool.query(
    `INSERT INTO telegram_inbound_cooldowns (chat_id, last_start_admin_notify_at, updated_at)
     VALUES ($1, NOW(), NOW())
     ON CONFLICT (chat_id) DO UPDATE
       SET last_start_admin_notify_at = NOW(),
           updated_at = NOW()
     WHERE telegram_inbound_cooldowns.last_start_admin_notify_at IS NULL
        OR telegram_inbound_cooldowns.last_start_admin_notify_at
           < NOW() - ($2 * INTERVAL '1 minute')
     RETURNING chat_id`,
    [chatId, minutes]
  );
  return rows.length > 0;
}

/**
 * @param {object} from  Telegram User
 * @returns {string} HTML fragment
 */
function formatTelegramUser(from = {}) {
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || '—';
  const username = from.username ? `@${from.username}` : '—';
  const chatId = from.id != null ? String(from.id) : '—';
  return (
    `👤 <b>Імʼя:</b> ${escapeHtml(name)}\n` +
    `🔗 <b>Username:</b> ${escapeHtml(username)}\n` +
    `🆔 <b>chat_id:</b> <code>${escapeHtml(chatId)}</code>`
  );
}

function buildCandidateStartAdminText(from, payload) {
  const via = payload ? `\n🏷 <b>start payload:</b> <code>${escapeHtml(payload)}</code>` : '';
  return (
    `🆕 <b>Кандидат у виконавці натиснув Start</b>\n\n` +
    `${formatTelegramUser(from)}${via}\n\n` +
    `Додайте виконавця в адмінці з цим <code>chat_id</code> після перевірки.`
  );
}

function buildCandidateMessageAdminText(from, text) {
  const body = String(text || '').trim().slice(0, 3000);
  return (
    `📨 <b>Повідомлення від кандидата</b>\n\n` +
    `${formatTelegramUser(from)}\n\n` +
    `💬 <b>Текст:</b>\n${escapeHtml(body || '(порожньо)')}`
  );
}

/** User-facing Ukrainian copy for candidates / workers. */
const CANDIDATE = {
  welcome:
    '👋 Вітаємо в <b>Agro Aggregator</b>!\n\n' +
    'Ви відгукнулись як виконавець. Коротко напишіть у відповідь:\n' +
    '• яка техніка (мотоблок / трактор / …)\n' +
    '• район виїзду (Харків і область)\n' +
    '• досвід і зручний час звʼязку\n\n' +
    'Менеджер отримає ваше повідомлення й відповість після перевірки.',
  welcomeAgain:
    '👋 Знову вітаємо!\n\n' +
    'Напишіть техніку, район виїзду і досвід — менеджер уже отримав ваш контакт ' +
    'і відповість після перевірки.',
  messageReceived:
    '✅ Дякуємо! Повідомлення передано менеджеру. Очікуйте відповіді в цьому чаті.',
  needText:
    'Будь ласка, напишіть текстом: техніка, район виїзду і досвід.',
  help:
    'Щоб подати заявку виконавця — коротко опишіть техніку, район і досвід.\n' +
    'Або натисніть /start ще раз.',
};

const WORKER_INBOUND = {
  active:
    'Ви вже підключені як виконавець. Нові заявки приходять окремими повідомленнями ' +
    'з кнопками «Прийняти» / «Відмовитись».\n\n' +
    'Якщо щось не так — напишіть адміністратору поза ботом.',
  inactive:
    'Ваш профіль виконавця зараз неактивний. Зверніться до адміністратора, ' +
    'щоб знову отримувати заявки.',
  startActive:
    '👋 Вітаємо, <b>%s</b>!\n\n' +
    'Ви вже в системі. Чекайте на заявки в цьому чаті та відповідайте кнопками під ними.',
  startInactive:
    '👋 Вітаємо, <b>%s</b>!\n\n' +
    'Профіль знайдено, але він неактивний. Напишіть адміністратору для активації.',
};

/**
 * @param {object} deps
 * @param {import('pg').Pool} deps.pool
 * @param {{ sendMessage: Function }} deps.telegram
 * @param {number} deps.adminChatId
 * @param {number} [deps.startCooldownMinutes]
 * @param {object} deps.message  Telegram Message
 */
async function handleContractorInboundMessage(deps) {
  const {
    pool,
    telegram,
    adminChatId,
    startCooldownMinutes = DEFAULT_START_COOLDOWN_MINUTES,
    message,
  } = deps;

  if (!message || typeof message !== 'object') {
    return { handled: false, reason: 'no_message' };
  }

  // Only private chats — never react in groups/channels.
  if (message.chat && message.chat.type && message.chat.type !== 'private') {
    return { handled: false, reason: 'not_private' };
  }

  const from = message.from || {};
  const chatId = Number(message.chat?.id ?? from.id);
  if (!Number.isFinite(chatId)) {
    return { handled: false, reason: 'no_chat_id' };
  }

  const text = typeof message.text === 'string'
    ? message.text
    : (typeof message.caption === 'string' ? message.caption : '');
  const cmd = parseBotCommand(text);
  const worker = await findWorkerByChatId(pool, chatId);

  const reply = (body) =>
    telegram.sendMessage(chatId, body, { parse_mode: 'HTML' });

  const notifyAdminHtml = async (body) => {
    if (!adminChatId) return false;
    await telegram.sendMessage(adminChatId, body, { parse_mode: 'HTML' });
    return true;
  };

  // ── /start ──────────────────────────────────────────────────────────────
  if (cmd?.command === 'start') {
    if (worker) {
      const name = escapeHtml(worker.name || 'виконавцю');
      const body = worker.is_active
        ? WORKER_INBOUND.startActive.replace('%s', name)
        : WORKER_INBOUND.startInactive.replace('%s', name);
      await reply(body);
      return { handled: true, kind: 'worker_start', worker_id: worker.id };
    }

    const notify = await claimStartAdminNotify(pool, chatId, startCooldownMinutes);
    if (notify) {
      await reply(CANDIDATE.welcome);
      try {
        await notifyAdminHtml(buildCandidateStartAdminText(from, cmd.payload));
      } catch (err) {
        // User already got welcome — log path is the caller's responsibility via throw or catch here.
        err.candidateWelcomed = true;
        throw err;
      }
      return { handled: true, kind: 'candidate_start', admin_notified: true };
    }

    await reply(CANDIDATE.welcomeAgain);
    return { handled: true, kind: 'candidate_start', admin_notified: false };
  }

  // ── /help ───────────────────────────────────────────────────────────────
  if (cmd?.command === 'help') {
    if (worker) {
      await reply(worker.is_active ? WORKER_INBOUND.active : WORKER_INBOUND.inactive);
      return { handled: true, kind: 'worker_help', worker_id: worker.id };
    }
    await reply(CANDIDATE.help);
    return { handled: true, kind: 'candidate_help' };
  }

  // ── Registered worker free text ─────────────────────────────────────────
  if (worker) {
    await reply(worker.is_active ? WORKER_INBOUND.active : WORKER_INBOUND.inactive);
    return { handled: true, kind: 'worker_inbound', worker_id: worker.id };
  }

  // ── Unknown: non-text media ─────────────────────────────────────────────
  if (!text.trim()) {
    await reply(CANDIDATE.needText);
    return { handled: true, kind: 'candidate_need_text' };
  }

  // ── Unknown free text → admin ───────────────────────────────────────────
  await notifyAdminHtml(buildCandidateMessageAdminText(from, text));
  await reply(CANDIDATE.messageReceived);
  return { handled: true, kind: 'candidate_message', admin_notified: true };
}

module.exports = {
  DEFAULT_START_COOLDOWN_MINUTES,
  parseBotCommand,
  findWorkerByChatId,
  claimStartAdminNotify,
  formatTelegramUser,
  buildCandidateStartAdminText,
  buildCandidateMessageAdminText,
  CANDIDATE,
  WORKER_INBOUND,
  handleContractorInboundMessage,
};
