'use strict';

/**
 * telegramWebhookRoute.test.js — message vs callback dispatch (#62).
 */

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');

const queries = [];
let results = [];
const sent = [];
const callbacks = [];

function stub(relPath, exportsValue) {
  const file = require.resolve(path.join('..', relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsValue };
}

stub('db/pool', {
  query: async (sql, params) => {
    queries.push({ sql, params });
    return results.length ? results.shift() : { rows: [] };
  },
});
stub('config/config', {
  ...require('../config/config'),
  ADMIN_CHAT_ID: 999001,
  CONTRACTOR_START_COOLDOWN_MINUTES: 30,
});
stub('server/services/assignmentService', {
  acceptLead: async () => ({ result: 'success', alreadyAccepted: false, rejectedWorkers: [] }),
  applyWorkerResponse: async () => {},
  resolveAcceptedLead: async () => ({ alreadyResolved: false }),
  verifyWorkerTelegramIdentity: async () => {},
});
stub('server/services/telegramService', {
  sendMessage: async (chatId, text, options) => {
    sent.push({ chatId, text, options });
    return { message_id: 10 };
  },
  answerCallback: async (id, text) => {
    callbacks.push({ id, text });
  },
  editMessageText: async () => {},
  notifyAdmin: async () => {},
  buildLeadText: () => 'lead',
  buildOutcomeKeyboard: () => ({}),
});

// Clear cached route so stubs apply
const routePath = require.resolve('../server/routes/telegram');
delete require.cache[routePath];
const telegramRoute = require('../server/routes/telegram');

let server;
let base;

function flushAsync() {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/telegram', telegramRoute);
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/api/telegram`;
});

after(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  queries.length = 0;
  results = [];
  sent.length = 0;
  callbacks.length = 0;
});

describe('POST /api/telegram/webhook', () => {
  test('handles /start contractor message without touching callbacks', async () => {
    results = [
      { rows: [] },
      { rows: [{ chat_id: 555 }] },
    ];
    const res = await fetch(`${base}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        update_id: 1,
        message: {
          message_id: 9,
          text: '/start contractor',
          chat: { id: 555, type: 'private' },
          from: { id: 555, first_name: 'Олег', username: 'oleg' },
        },
      }),
    });
    assert.equal(res.status, 200);
    await flushAsync();
    assert.ok(sent.length >= 2);
    assert.equal(callbacks.length, 0);
    assert.match(sent[0].text, /Вітаємо/);
    assert.equal(sent[1].chatId, 999001);
  });

  test('unsupported updates still return 200', async () => {
    const res = await fetch(`${base}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ update_id: 2, edited_message: { text: 'x' } }),
    });
    assert.equal(res.status, 200);
    await flushAsync();
    assert.equal(sent.length, 0);
  });

  test('malformed callback still answers toast and does not throw', async () => {
    const res = await fetch(`${base}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        update_id: 3,
        callback_query: {
          id: 'cq1',
          from: { id: 1 },
          data: 'not-json',
          message: { message_id: 1 },
        },
      }),
    });
    assert.equal(res.status, 200);
    await flushAsync();
    assert.equal(callbacks.length, 1);
    assert.equal(callbacks[0].id, 'cq1');
  });
});
