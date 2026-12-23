'use strict';

const { VALID_SERVICE_TYPES } = require('./validateLead');

const NAME_MIN = 2;
const NAME_MAX = 60;
const TEXT_MIN = 20;
const TEXT_MAX = 1000;

// Control, zero-width and bidi-override characters: invisible in moderation, useful only for tricks.
const INVISIBLE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
// Links are the whole point of review spam, and a genuine review doesn't need one.
const LINK = /https?:|www\.|\bt\.me\b|[a-z0-9-]\.(?:com|net|org|info|biz|ua|ru|io|me|xyz|top|site|online|shop|store|click|link|club|pro)\b/i;

function clean(value) {
  return value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(INVISIBLE, '');
}

function cleanName(value) {
  return typeof value === 'string' ? clean(value).replace(/\s+/g, ' ').trim() : '';
}

function cleanText(value) {
  return typeof value === 'string'
    ? clean(value).replace(/ {2,}/g, ' ').replace(/\s*\n\s*\n\s*/g, '\n\n').trim()
    : '';
}

/** Puts the cleaned review on req.review or answers 422 with per-field codes. */
function validateReview(req, res, next) {
  const body   = req.body ?? {};
  const fields = [];
  const fail   = (field, code) => fields.push({ field, code });

  const name = cleanName(body.name);
  if (name.length < NAME_MIN || name.length > NAME_MAX) fail('name', 'LENGTH');
  else if (LINK.test(name)) fail('name', 'LINK');

  const text = cleanText(body.text);
  if (text.length < TEXT_MIN || text.length > TEXT_MAX) fail('text', 'LENGTH');
  else if (LINK.test(text)) fail('text', 'LINK');

  if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) fail('rating', 'RANGE');

  const serviceType = body.service_type || null;
  if (serviceType !== null && !VALID_SERVICE_TYPES.includes(serviceType)) fail('service_type', 'UNKNOWN');

  if (fields.length) {
    return res.status(422).json({ error: 'Validation failed', code: 'VALIDATION', fields });
  }

  req.review = { name, text, rating: body.rating, serviceType };
  next();
}

module.exports = { validateReview };
