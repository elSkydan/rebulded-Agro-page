'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseStatsPeriod,
  periodCreatedSql,
  safeRatio,
  toInt,
  toMoney,
  buildLeadStats,
} = require('../server/services/leadStatsService');

describe('leadStatsService helpers', () => {
  test('parseStatsPeriod: empty → null (legacy)', () => {
    assert.equal(parseStatsPeriod(undefined), null);
    assert.equal(parseStatsPeriod(null), null);
    assert.equal(parseStatsPeriod(''), null);
  });

  test('parseStatsPeriod: accepts today|7d|30d|all', () => {
    assert.equal(parseStatsPeriod('today'), 'today');
    assert.equal(parseStatsPeriod('7D'), '7d');
    assert.equal(parseStatsPeriod('30d'), '30d');
    assert.equal(parseStatsPeriod('ALL'), 'all');
  });

  test('parseStatsPeriod: invalid → 400 INVALID_PERIOD', () => {
    assert.throws(
      () => parseStatsPeriod('week'),
      (err) => err.statusCode === 400 && err.code === 'INVALID_PERIOD'
    );
  });

  test('periodCreatedSql scopes by Europe/Kiev calendar days', () => {
    assert.match(periodCreatedSql('today'), /Europe\/Kiev/);
    assert.match(periodCreatedSql('7d'), /- 6\)/);
    assert.match(periodCreatedSql('30d'), /- 29\)/);
    assert.equal(periodCreatedSql('all'), 'TRUE');
  });

  test('safeRatio returns null when denominator is 0', () => {
    assert.equal(safeRatio(1, 0), null);
    assert.equal(safeRatio(0, 0), null);
    assert.equal(safeRatio(1, 4), 0.25);
    assert.equal(safeRatio(1, 3), 0.3333);
  });

  test('toInt / toMoney coerce safely', () => {
    assert.equal(toInt('12'), 12);
    assert.equal(toInt(undefined), 0);
    assert.equal(toMoney('12.345'), 12.35);
    assert.equal(toMoney(null), 0);
  });
});

describe('buildLeadStats', () => {
  function mockPool(handlers) {
    let i = 0;
    return {
      query: async (sql) => {
        const h = handlers[i++];
        if (!h) throw new Error(`Unexpected query #${i}: ${sql.slice(0, 80)}`);
        return typeof h === 'function' ? h(sql) : h;
      },
    };
  }

  test('without period returns only operational tiles', async () => {
    const pool = mockPool([
      {
        rows: [{
          total_leads: 10,
          active_workers: 2,
          pending_leads: 1,
          unassigned_leads: 0,
          today_leads: 3,
        }],
      },
    ]);
    const out = await buildLeadStats(pool, undefined);
    assert.deepEqual(out, {
      total_leads: 10,
      active_workers: 2,
      pending_leads: 1,
      unassigned_leads: 0,
      today_leads: 3,
    });
    assert.equal('funnel' in out, false);
  });

  test('with period nests funnel and uses reached_accepted for conversions', async () => {
    const pool = mockPool([
      {
        rows: [{
          total_leads: 10,
          active_workers: 2,
          pending_leads: 1,
          unassigned_leads: 0,
          today_leads: 3,
        }],
      },
      (sql) => {
        assert.match(sql, /reached_accepted|accepted', 'completed', 'failed_contact/i);
        assert.match(sql, /TRUE/); // period=all
        return {
          rows: [{
            total: 10,
            accepted: 1,
            completed: 4,
            failed_contact: 1,
            canceled: 2,
            unassigned: 1,
            reached_accepted: 6,
            completed_revenue: '7200.50',
          }],
        };
      },
      {
        rows: [
          { service_type: 'ogorod', total: 7, completed: 3, revenue: '5400' },
          { service_type: 'mowing', total: 3, completed: 1, revenue: '1800.5' },
        ],
      },
    ]);

    const out = await buildLeadStats(pool, 'all');
    assert.equal(out.total_leads, 10);
    assert.ok(out.funnel);
    assert.equal(out.funnel.period, 'all');
    assert.equal(out.funnel.total, 10);
    assert.equal(out.funnel.accepted, 1);
    assert.equal(out.funnel.completed, 4);
    assert.equal(out.funnel.reached_accepted, 6);
    assert.equal(out.funnel.conversion_accepted, 0.6);
    assert.equal(out.funnel.conversion_completed, 0.6667);
    assert.equal(out.funnel.completed_revenue, 7200.5);
    assert.equal(out.funnel.by_service.length, 2);
    assert.equal(out.funnel.by_service[0].revenue, 5400);
  });

  test('zero cohort → null conversions, zero revenue', async () => {
    const pool = mockPool([
      {
        rows: [{
          total_leads: 0,
          active_workers: 0,
          pending_leads: 0,
          unassigned_leads: 0,
          today_leads: 0,
        }],
      },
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
    ]);

    const out = await buildLeadStats(pool, 'today');
    assert.equal(out.funnel.conversion_accepted, null);
    assert.equal(out.funnel.conversion_completed, null);
    assert.equal(out.funnel.completed_revenue, 0);
    assert.deepEqual(out.funnel.by_service, []);
  });
});
