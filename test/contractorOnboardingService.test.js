'use strict';

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseBotCommand,
  handleContractorInboundMessage,
  CANDIDATE,
  claimStartAdminNotify,
} = require('../server/services/contractorOnboardingService');

describe('parseBotCommand', () => {
  test('parses /start, payload, and @bot suffix', () => {
    assert.deepEqual(parseBotCommand('/start'), { command: 'start', payload: '' });
    assert.deepEqual(parseBotCommand('/start contractor'), {
      command: 'start',
      payload: 'contractor',
    });
    assert.deepEqual(parseBotCommand('/start@AgroBot contractor'), {
      command: 'start',
      payload: 'contractor',
    });
    assert.deepEqual(parseBotCommand('/HELP'), { command: 'help', payload: '' });
    assert.equal(parseBotCommand('hello'), null);
  });
});

describe('handleContractorInboundMessage', () => {
  let sent;
  let queries;
  let results;

  function pool() {
    return {
      query: async (sql, params) => {
        queries.push({ sql, params });
        return results.length ? results.shift() : { rows: [] };
      },
    };
  }

  function telegram() {
    return {
      sendMessage: async (chatId, text, options) => {
        sent.push({ chatId, text, options });
        return { message_id: 1 };
      },
    };
  }

  beforeEach(() => {
    sent = [];
    queries = [];
    results = [];
  });

  test('unknown /start contractor → welcome + admin notify', async () => {
    results = [
      { rows: [] }, // worker lookup
      { rows: [{ chat_id: 111 }] }, // cooldown claim
    ];
    const out = await handleContractorInboundMessage({
      pool: pool(),
      telegram: telegram(),
      adminChatId: 999,
      startCooldownMinutes: 30,
      message: {
        chat: { id: 111, type: 'private' },
        from: { id: 111, first_name: 'Олег', username: 'oleg_tr' },
        text: '/start contractor',
      },
    });

    assert.equal(out.kind, 'candidate_start');
    assert.equal(out.admin_notified, true);
    assert.equal(sent.length, 2);
    assert.match(sent[0].text, /Вітаємо/);
    assert.equal(sent[0].chatId, 111);
    assert.equal(sent[1].chatId, 999);
    assert.match(sent[1].text, /Кандидат/);
    assert.match(sent[1].text, /oleg_tr/);
    assert.match(sent[1].text, /111/);
    assert.match(sent[1].text, /contractor/);
  });

  test('repeat /start within cooldown → welcomeAgain, no admin', async () => {
    results = [
      { rows: [] },
      { rows: [] }, // cooldown not claimed
    ];
    const out = await handleContractorInboundMessage({
      pool: pool(),
      telegram: telegram(),
      adminChatId: 999,
      message: {
        chat: { id: 111, type: 'private' },
        from: { id: 111, first_name: 'Олег' },
        text: '/start',
      },
    });
    assert.equal(out.admin_notified, false);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].text, CANDIDATE.welcomeAgain);
  });

  test('known active worker /start does not notify admin', async () => {
    results = [{ rows: [{ id: 5, name: 'Іван', is_active: true }] }];
    const out = await handleContractorInboundMessage({
      pool: pool(),
      telegram: telegram(),
      adminChatId: 999,
      message: {
        chat: { id: 222, type: 'private' },
        from: { id: 222, first_name: 'Іван' },
        text: '/start',
      },
    });
    assert.equal(out.kind, 'worker_start');
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /Іван/);
    assert.equal(sent.some((s) => s.chatId === 999), false);
  });

  test('unknown free text is forwarded to admin', async () => {
    results = [{ rows: [] }];
    const out = await handleContractorInboundMessage({
      pool: pool(),
      telegram: telegram(),
      adminChatId: 999,
      message: {
        chat: { id: 111, type: 'private' },
        from: { id: 111, first_name: 'Олег', username: 'oleg_tr' },
        text: 'Мотоблок, Харків, 5 років',
      },
    });
    assert.equal(out.kind, 'candidate_message');
    assert.equal(sent[0].chatId, 999);
    assert.match(sent[0].text, /Мотоблок/);
    assert.equal(sent[1].chatId, 111);
    assert.equal(sent[1].text, CANDIDATE.messageReceived);
  });

  test('known worker free text does not forward to admin', async () => {
    results = [{ rows: [{ id: 5, name: 'Іван', is_active: true }] }];
    const out = await handleContractorInboundMessage({
      pool: pool(),
      telegram: telegram(),
      adminChatId: 999,
      message: {
        chat: { id: 222, type: 'private' },
        from: { id: 222 },
        text: 'Привіт',
      },
    });
    assert.equal(out.kind, 'worker_inbound');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chatId, 222);
    assert.equal(sent.some((s) => s.chatId === 999), false);
  });

  test('group chats are ignored', async () => {
    const out = await handleContractorInboundMessage({
      pool: pool(),
      telegram: telegram(),
      adminChatId: 999,
      message: {
        chat: { id: -100, type: 'supergroup' },
        from: { id: 1 },
        text: '/start',
      },
    });
    assert.equal(out.handled, false);
    assert.equal(out.reason, 'not_private');
    assert.equal(sent.length, 0);
    assert.equal(queries.length, 0);
  });
});

describe('claimStartAdminNotify SQL shape', () => {
  test('uses interval minutes bind', async () => {
    const seen = [];
    const pool = {
      query: async (sql, params) => {
        seen.push({ sql, params });
        return { rows: [{ chat_id: 1 }] };
      },
    };
    assert.equal(await claimStartAdminNotify(pool, 1, 30), true);
    assert.match(seen[0].sql, /telegram_inbound_cooldowns/);
    assert.match(seen[0].sql, /INTERVAL '1 minute'/);
    assert.deepEqual(seen[0].params, [1, 30]);
  });
});
