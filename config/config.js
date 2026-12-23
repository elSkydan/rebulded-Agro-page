'use strict';

module.exports = {
  DATABASE_URL:          process.env.DATABASE_URL,
  TELEGRAM_TOKEN:        process.env.TELEGRAM_BOT_TOKEN,
  ADMIN_CHAT_ID:         Number(process.env.ADMIN_CHAT_ID)          || 0,
  // Separate channel for delivery-failure alerts (e.g. blocked bot, missing chat_id).
  // Defaults to ADMIN_CHAT_ID when not set independently.
  ADMIN_LOG_CHANNEL:     Number(process.env.ADMIN_LOG_CHANNEL)       ||
                         Number(process.env.ADMIN_CHAT_ID)           || 0,
  // No default: an empty token makes the auth middleware reject every request (fail closed).
  ADMIN_TOKEN:           process.env.ADMIN_TOKEN                    || '',
  ACTIVE_LEAD_LIMIT:     Number(process.env.ACTIVE_LEAD_LIMIT)      || 3,
  TIMEOUT_MINUTES:       Number(process.env.TIMEOUT_MINUTES)        || 3,
  /** Minutes after Accept before the worker gets a «did you contact?» reminder. */
  ACCEPTED_TTL_MINUTES:  Number(process.env.ACCEPTED_TTL_MINUTES)   || 30,
  /** Minutes after Accept before auto `failed_contact` if still unresolved (#58). */
  FAILED_CONTACT_TTL_MINUTES:
    Number(process.env.FAILED_CONTACT_TTL_MINUTES) || 1440,
  SPAM_WINDOW_MINUTES:   Number(process.env.SPAM_WINDOW_MINUTES)    || 10,
  /** Minutes between admin alerts for repeated /start from the same candidate (#62). */
  CONTRACTOR_START_COOLDOWN_MINUTES:
    Number(process.env.CONTRACTOR_START_COOLDOWN_MINUTES) || 30,
  RATE_LIMIT_MAX:        Number(process.env.RATE_LIMIT_MAX)         || 5,
  RATE_LIMIT_WINDOW_MS:  Number(process.env.RATE_LIMIT_WINDOW_MS)   || 60000,
  /**
   * Shared secret between the Next frontend and this API (same value on both).
   * When set, reviews are accepted only through the site and limited per visitor IP.
   */
  REVIEWS_PROXY_SECRET:  process.env.REVIEWS_PROXY_SECRET           || '',
  /** Reviews one visitor may have waiting for moderation per 24 h. */
  REVIEWS_PER_CLIENT_DAY: Number(process.env.REVIEWS_PER_CLIENT_DAY) || 3,
  /** Stop accepting new reviews while this many wait for moderation. */
  REVIEWS_MAX_PENDING:   Number(process.env.REVIEWS_MAX_PENDING)    || 200,
  PORT:                  Number(process.env.PORT)                   || 3000,
};
