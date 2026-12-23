'use strict';

/**
 * Identifies the visitor behind a review submission.
 *
 * The API sits behind the Next frontend, so req.ip is the frontend, not the
 * visitor, and X-Forwarded-For can be forged. The frontend therefore passes the
 * visitor IP in X-Client-IP together with a shared secret:
 *   • secret configured, header matches → req.clientKey = visitor IP (IPv6: its /64);
 *     an internal address there means unknown → null
 *   • secret configured, no match       → 403, posting past the site is not allowed
 *   • secret not configured             → req.clientKey = null, only global limits apply
 */

const crypto = require('crypto');
const net    = require('net');
const { REVIEWS_PROXY_SECRET } = require('../../config/config');

const sha256 = (v) => crypto.createHash('sha256').update(v).digest();

// An internal address means the frontend saw a load balancer instead of the visitor.
// Treat it as unknown: otherwise all visitors would share one personal limit.
const INTERNAL_V4 = /^(?:10|127|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;
const INTERNAL_V6 = /^(?:::1$|f[cd]|fe[89ab])/;

/** One IPv6 customer owns a whole /64, so rotating inside it must not reset limits. */
function clientKeyFromIp(raw) {
  const ip = String(raw ?? '').trim().toLowerCase();
  if (net.isIPv4(ip)) return INTERNAL_V4.test(ip) ? null : ip;
  if (!net.isIPv6(ip) || INTERNAL_V6.test(ip)) return null;

  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return clientKeyFromIp(mapped[1]);

  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  if (tail !== undefined) {
    const right = tail ? tail.split(':') : [];
    // Embedded IPv4 (a.b.c.d) takes two groups.
    const size = right.length + (tail.includes('.') ? 1 : 0);
    while (left.length + size < 8) left.push('0');
    left.push(...right);
  }
  return `${left.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

function reviewClient(req, res, next) {
  if (!REVIEWS_PROXY_SECRET) {
    req.clientKey = null;
    return next();
  }
  const given = req.get('x-proxy-secret') ?? '';
  if (!crypto.timingSafeEqual(sha256(given), sha256(REVIEWS_PROXY_SECRET))) {
    return res.status(403).json({ error: 'Forbidden', code: 'DIRECT_ACCESS' });
  }
  req.clientKey = clientKeyFromIp(req.get('x-client-ip'));
  next();
}

module.exports = { reviewClient, clientKeyFromIp };
