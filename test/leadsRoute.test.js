'use strict';

/**
 * leadsRoute.test.js — node:test
 *
 * Admin side of /api/leads (list, stats, cancel) on a real Express router with
 * db/pool, config and the assignment service stubbed via require.cache.
 */

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');

const TOKEN = 'test-admin-token-0123456789abcdef0123';

// ── Stubs ────────────────────────────────────────────────────────────────────
const queries = [];
/** Results returned by successive pool.query calls (FIFO). */
let results = [];

function stub(relPath, exportsValue) {
  const file = require.resolve(path.join('..', relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsValue };
}

stub('db/pool', {
  query: async (sql, params) => {
    queries.push({ sql, params });
    const next = results.length ? results.shift() : { rows: [] };
    if (next instanceof Error) throw next;
    return next;
  },
});
stub('config/config', {
  ...require('../config/config'),
  ADMIN_TOKEN: TOKEN,
  ADMIN_CHAT_ID: 999001,
});
const assignmentStub = {
  assignLead: async () => ({ assigned: false }),
  assignLeadToWorker: async () => ({
    lead_id: 5,
    status: 'assigned',
    worker_id: 2,
    worker_name: 'Іван',
  }),
};
stub('server/services/assignmentService', assignmentStub);

const telegramAlerts = [];
stub('server/services/telegramService', {
  notifyAdmin: async (chatId, leadId, reason) => {
    telegramAlerts.push({ type: 'lead', chatId, leadId, reason });
  },
  notifyAdminMessage: async (chatId, text) => {
    telegramAlerts.push({ type: 'message', chatId, text });
  },
});

const leadsRoute = require('../server/routes/leads');

// ── Server ───────────────────────────────────────────────────────────────────
let server;
let base;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/leads', leadsRoute);
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/api/leads`;
});

after(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  queries.length = 0;
  results = [];
  telegramAlerts.length = 0;
  assignmentStub.assignLead = async () => ({ assigned: false });
});

const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

describe('GET /api/leads', () => {
  test('rejects an unknown status without querying the database', async () => {
    const res = await fetch(`${base}?status=bogus`, { headers: auth });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'INVALID_STATUS');
    assert.equal(queries.length, 0);
  });

  test('filters by a valid status and returns the columns the admin list needs', async () => {
    results = [{ rows: [{ count: '1' }] }, { rows: [{ id: 41 }] }];
    const res = await fetch(`${base}?status=unassigned&limit=20&offset=40`, { headers: auth });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { total: 1, limit: 20, offset: 40, data: [{ id: 41 }] });

    const listSql = queries[1].sql;
    for (const col of ['c.name AS city_name', 'l.out_of_city', 'l.comment', 'l.phone_raw']) {
      assert.ok(listSql.includes(col), `list should select ${col}`);
    }
    assert.match(listSql, /WHEN l\.status IN \('unassigned', 'new', 'canceled'\) THEN NULL/i);
    assert.deepEqual(queries[1].params, ['unassigned', 20, 40]);
  });
});

describe('GET /api/leads/stats', () => {
  test('returns unassigned and today counts from a single FILTER query', async () => {
    results = [
      { rows: [{ total_leads: 37, active_workers: 3, pending_leads: 2, unassigned_leads: 1, today_leads: 4 }] },
    ];
    const res = await fetch(`${base}/stats`, { headers: auth });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      total_leads: 37,
      active_workers: 3,
      pending_leads: 2,
      unassigned_leads: 1,
      today_leads: 4,
    });
    assert.match(queries[0].sql, /FILTER \(WHERE status = 'unassigned'\)/);
    assert.match(queries[0].sql, /Europe\/Kiev/);
  });

  test('debug/stats alias returns the same payload', async () => {
    results = [
      { rows: [{ total_leads: '3', active_workers: '1', pending_leads: '0', unassigned_leads: '3', today_leads: '3' }] },
    ];
    const res = await fetch(`${base}/debug/stats`, { headers: auth });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      total_leads: 3,
      active_workers: 1,
      pending_leads: 0,
      unassigned_leads: 3,
      today_leads: 3,
    });
  });

  test('?period=7d adds nested funnel without changing tile fields', async () => {
    results = [
      { rows: [{ total_leads: 37, active_workers: 3, pending_leads: 2, unassigned_leads: 1, today_leads: 4 }] },
      {
        rows: [{
          total: 12,
          accepted: 2,
          completed: 5,
          failed_contact: 1,
          canceled: 1,
          unassigned: 0,
          reached_accepted: 8,
          completed_revenue: 9000,
        }],
      },
      { rows: [{ service_type: 'ogorod', total: 12, completed: 5, revenue: 9000 }] },
    ];
    const res = await fetch(`${base}/stats?period=7d`, { headers: auth });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total_leads, 37);
    assert.equal(body.unassigned_leads, 1);
    assert.equal(body.funnel.period, '7d');
    assert.equal(body.funnel.total, 12);
    assert.equal(body.funnel.completed, 5);
    assert.equal(body.funnel.conversion_accepted, 0.6667);
    assert.equal(body.funnel.conversion_completed, 0.625);
    assert.equal(body.funnel.completed_revenue, 9000);
    assert.equal(body.funnel.by_service[0].service_type, 'ogorod');
    assert.match(queries[1].sql, /- 6\)/);
    assert.match(queries[1].sql, /Europe\/Kiev/);
  });

  test('invalid period → 400 INVALID_PERIOD', async () => {
    const res = await fetch(`${base}/stats?period=week`, { headers: auth });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'INVALID_PERIOD');
    assert.equal(queries.length, 0);
  });

  test('zero funnel denominators yield null conversions', async () => {
    results = [
      { rows: [{ total_leads: 0, active_workers: 0, pending_leads: 0, unassigned_leads: 0, today_leads: 0 }] },
      {
        rows: [{
          total: 0,
          accepted: 0,
          completed: 0,
          failed_contact: 0,
          canceled: 0,
          unassigned: 0,
          reached_accepted: 0,
          completed_revenue: 0,
        }],
      },
      { rows: [] },
    ];
    const res = await fetch(`${base}/stats?period=today`, { headers: auth });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.funnel.conversion_accepted, null);
    assert.equal(body.funnel.conversion_completed, null);
  });
});

describe('PATCH /api/leads/:id/cancel', () => {
  test('cancels with a single conditional UPDATE', async () => {
    results = [{ rows: [{ id: 5, status: 'canceled' }] }];
    const res = await fetch(`${base}/5/cancel`, { method: 'PATCH', headers: auth });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { lead_id: 5, status: 'canceled' });
    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /UPDATE leads[\s\S]*WHERE[\s\S]*status = ANY/);
  });

  test('400 INVALID_TRANSITION when the lead has already moved on', async () => {
    results = [{ rows: [] }, { rows: [{ status: 'accepted' }] }];
    const res = await fetch(`${base}/5/cancel`, { method: 'PATCH', headers: auth });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'INVALID_TRANSITION');
  });

  test('404 for a missing lead', async () => {
    results = [{ rows: [] }, { rows: [] }];
    const res = await fetch(`${base}/999/cancel`, { method: 'PATCH', headers: auth });
    assert.equal(res.status, 404);
  });
});

describe('POST /api/leads/:id/assign', () => {
  test('requires auth', async () => {
    const res = await fetch(`${base}/5/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ worker_id: 2 }),
    });
    assert.equal(res.status, 401);
  });

  test('400 INVALID_INPUT when worker_id is missing', async () => {
    const res = await fetch(`${base}/5/assign`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'INVALID_INPUT');
  });

  test('delegates to assignLeadToWorker and returns its payload', async () => {
    const res = await fetch(`${base}/5/assign`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ worker_id: 2 }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      lead_id: 5,
      status: 'assigned',
      worker_id: 2,
      worker_name: 'Іван',
    });
  });

  test('maps service statusCode / code onto the HTTP response', async () => {
    const err = new Error('Worker is inactive');
    err.statusCode = 400;
    err.code = 'INVALID_WORKER';
    assignmentStub.assignLeadToWorker = async () => { throw err; };

    const res = await fetch(`${base}/5/assign`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ worker_id: 9 }),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Worker is inactive', code: 'INVALID_WORKER' });

    assignmentStub.assignLeadToWorker = async () => ({
      lead_id: 5,
      status: 'assigned',
      worker_id: 2,
      worker_name: 'Іван',
    });
  });
});

const publicLeadBody = {
  name: 'Test',
  phone: '+380671112233',
  service_type: 'ogorod',
  area: 6,
  city_id: 1,
  out_of_city: false,
};

describe('POST /api/leads — admin alerts', () => {
  test('notifies admin when assignLead throws after the lead was saved', async () => {
    assignmentStub.assignLead = async () => {
      throw new Error('telegram down');
    };
    results = [
      { rows: [{ id: 1, name: 'Харків', delivery_price: 0, delivery_type: 'fixed' }] },
      { rows: [] },
      { rows: [{ id: 77 }] },
    ];

    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(publicLeadBody),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.lead_id, 77);
    assert.equal(body.assigned, false);
    assert.match(body.message, /admin has been notified/i);
    assert.ok(
      telegramAlerts.some((a) => a.type === 'message' && /Lead #77: assignment failed/i.test(a.text)),
      `expected assignment alert, got ${JSON.stringify(telegramAlerts)}`,
    );
  });

  test('notifies admin when the lead insert fails', async () => {
    const dbErr = new Error('connection lost');
    dbErr.code = 'ECONNREFUSED';
    results = [
      { rows: [{ id: 1, name: 'Харків', delivery_price: 0, delivery_type: 'fixed' }] },
      { rows: [] },
      dbErr,
    ];

    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(publicLeadBody),
    });
    assert.equal(res.status, 500);
    assert.ok(
      telegramAlerts.some((a) => a.type === 'message' && /Lead save failed/i.test(a.text)),
      `expected save alert, got ${JSON.stringify(telegramAlerts)}`,
    );
  });
});
