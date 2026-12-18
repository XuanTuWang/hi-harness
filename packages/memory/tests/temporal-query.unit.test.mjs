import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeQuery, recallAgeWeight, resolveTimeLiteral } from '../dist/time.js';

const range = (from, to, precision) => ({ from, to, precision });

test('absolute literals resolve without an anchor; invalid calendar dates do not', () => {
  assert.deepEqual(resolveTimeLiteral('2026-11-06'), range('2026-11-06', '2026-11-07', 'day'));
  assert.deepEqual(resolveTimeLiteral('2026年11月6日'), range('2026-11-06', '2026-11-07', 'day'));
  assert.deepEqual(resolveTimeLiteral('2026年12月'), range('2026-12-01', '2027-01-01', 'month'));
  assert.deepEqual(resolveTimeLiteral('2026年'), range('2026-01-01', '2027-01-01', 'year'));
  assert.equal(resolveTimeLiteral('2026-02-31'), undefined);
  assert.equal(resolveTimeLiteral('11月6日'), undefined, 'a missing year needs an anchor');
  assert.equal(resolveTimeLiteral('昨天'), undefined, 'relative words need an anchor');
});

test('relative literals resolve against the anchor with Monday-based weeks', () => {
  const anchor = '2026-11-11'; // Wednesday
  assert.deepEqual(resolveTimeLiteral('昨天', anchor), range('2026-11-10', '2026-11-11', 'day'));
  assert.deepEqual(resolveTimeLiteral('前天', anchor), range('2026-11-09', '2026-11-10', 'day'));
  assert.deepEqual(resolveTimeLiteral('上周', anchor), range('2026-11-02', '2026-11-09', 'week'));
  assert.deepEqual(resolveTimeLiteral('本周', anchor), range('2026-11-09', '2026-11-16', 'week'));
  assert.deepEqual(resolveTimeLiteral('下周一', anchor), range('2026-11-16', '2026-11-17', 'day'));
  assert.deepEqual(resolveTimeLiteral('上周五', anchor), range('2026-11-06', '2026-11-07', 'day'));
  assert.deepEqual(
    resolveTimeLiteral('11月13日', anchor),
    range('2026-11-13', '2026-11-14', 'day'),
  );
  assert.deepEqual(resolveTimeLiteral('三天前', anchor), range('2026-11-08', '2026-11-09', 'day'));
  assert.deepEqual(
    resolveTimeLiteral('最近7天', anchor),
    range('2026-11-05', '2026-11-12', 'range'),
  );
  assert.deepEqual(
    resolveTimeLiteral('last week', anchor),
    range('2026-11-02', '2026-11-09', 'week'),
  );
  assert.deepEqual(
    resolveTimeLiteral('上个月', '2026-01-15'),
    range('2025-12-01', '2026-01-01', 'month'),
  );
  assert.deepEqual(
    resolveTimeLiteral('两个月前', '2026-01-15'),
    range('2025-11-01', '2025-12-01', 'month'),
  );
  assert.deepEqual(
    resolveTimeLiteral('周五', anchor),
    range('2026-11-13', '2026-11-14', 'day'),
    'a bare weekday is the next such day',
  );
  assert.deepEqual(resolveTimeLiteral('周三', anchor), range('2026-11-11', '2026-11-12', 'day'));
  assert.deepEqual(resolveTimeLiteral('周一', anchor), range('2026-11-16', '2026-11-17', 'day'));
});

test('query analysis finds the time window and intent flags deterministically', () => {
  const now = '2026-11-11T09:00:00+08:00';
  assert.deepEqual(analyzeQuery('总结下我今天干了啥', { now }), {
    current: false,
    history: false,
    causal: false,
    timeWindow: { ...range('2026-11-11', '2026-11-12', 'day'), source: 'query', literal: '今天' },
  });
  assert.deepEqual(analyzeQuery('为什么 OPS-217 改期了', { now }), {
    current: false,
    history: false,
    causal: true,
  });
  assert.equal(analyzeQuery('现在的负责人是谁', { now }).current, true);
  const history = analyzeQuery('之前的负责人是谁，现在改成谁了', { now });
  assert.equal(history.history, true);
  assert.equal(history.current, false, 'a history question keeps superseded facts');
  assert.deepEqual(
    analyzeQuery('上周的会', { now, timeWindow: { from: '2026-10-01', to: '2026-10-02' } })
      .timeWindow,
    { from: '2026-10-01', to: '2026-10-02', precision: 'range', source: 'request' },
  );
  assert.equal(analyzeQuery('DAU 口径', { now }).timeWindow, undefined);
});

test('relative years and months retain the more specific date in a query', () => {
  const now = '2026-01-02T09:00:00+08:00';
  for (const [literal, from, to, precision] of [
    ['去年12月', '2025-12-01', '2026-01-01', 'month'],
    ['去年12月15日', '2025-12-15', '2025-12-16', 'day'],
    ['今年3月8号', '2026-03-08', '2026-03-09', 'day'],
    ['上个月15号', '2025-12-15', '2025-12-16', 'day'],
    ['本月3日至下月2日', '2026-01-03', '2026-02-03', 'range'],
    ['上个月15号到18号', '2025-12-15', '2025-12-19', 'range'],
    ['去年11月28日至12月3日', '2025-11-28', '2025-12-04', 'range'],
  ]) {
    assert.deepEqual(analyzeQuery(`查${literal}的会议`, { now }).timeWindow, {
      ...range(from, to, precision),
      source: 'query',
      literal,
    });
  }
  assert.equal(resolveTimeLiteral('去年2月29日', '2026-01-02'), undefined);
  assert.equal(resolveTimeLiteral('上个月15号'), undefined);
});

test('大前天 and 大后天 stay distinct from 前天 and 后天 across New Year', () => {
  const now = '2026-01-01T09:00:00+08:00';
  for (const [literal, from] of [
    ['大前天', '2025-12-29'],
    ['前天', '2025-12-30'],
    ['后天', '2026-01-03'],
    ['大后天', '2026-01-04'],
  ]) {
    const window = analyzeQuery(`查${literal}的安排`, { now }).timeWindow;
    assert.equal(window?.literal, literal);
    assert.equal(window.from, from);
  }
});

test('query ranges include both endpoints and keep the matched text', () => {
  const now = '2026-11-11T09:00:00+08:00';
  for (const [query, literal, from, to] of [
    ['总结上周五到本周一的会议', '上周五到本周一', '2026-11-06', '2026-11-10'],
    ['查 2026-11-05 至 2026-11-07 的记录', '2026-11-05 至 2026-11-07', '2026-11-05', '2026-11-08'],
    ['11月6日～11月9日', '11月6日~11月9日', '2026-11-06', '2026-11-10'],
  ]) {
    assert.deepEqual(analyzeQuery(query, { now }).timeWindow, {
      ...range(from, to, 'range'),
      source: 'query',
      literal,
    });
  }
});

test('separate dates and invalid ranges keep the first query date', () => {
  const now = '2026-11-11T09:00:00+08:00';
  for (const query of [
    '昨天和今天',
    '昨天到前天',
    '昨天到2026-02-30',
    '昨天到11月31',
    '昨天到公司，今天回家',
  ]) {
    assert.deepEqual(analyzeQuery(query, { now }).timeWindow, {
      ...range('2026-11-10', '2026-11-11', 'day'),
      source: 'query',
      literal: '昨天',
    });
  }
});

test('abbreviated range ends inherit the calendar context of the start', () => {
  const now = '2026-01-07T09:00:00+08:00';
  for (const [literal, from, to] of [
    ['上周一到周五', '2025-12-29', '2026-01-03'],
    ['上个星期二至星期日', '2025-12-30', '2026-01-05'],
    ['12月1日到5日', '2026-12-01', '2026-12-06'],
    ['2024年2月27号 ~ 29号', '2024-02-27', '2024-03-01'],
    ['2025年12月1日到12月5日', '2025-12-01', '2025-12-06'],
    ['2025-12 到 2026-01', '2025-12-01', '2026-02-01'],
  ]) {
    const expected = range(from, to, 'range');
    assert.deepEqual(resolveTimeLiteral(literal, now.slice(0, 10)), expected, literal);
    assert.deepEqual(analyzeQuery(`查${literal}的记录`, { now }).timeWindow, {
      ...expected,
      source: 'query',
      literal,
    });
  }
});

test('explicit December dates roll into the following January independent of the request year', () => {
  const literal = '2025年12月29日到1月3日';
  const expected = range('2025-12-29', '2026-01-04', 'range');
  assert.deepEqual(resolveTimeLiteral(literal), expected);
  for (const now of ['2025-12-30', '2026-01-07', '2027-01-07']) {
    assert.deepEqual(resolveTimeLiteral(literal, now), expected);
    assert.deepEqual(analyzeQuery(`查${literal}的记录`, { now }).timeWindow, {
      ...expected,
      source: 'query',
      literal,
    });
  }
});

test('a backwards or invalid abbreviated date does not borrow the request year', () => {
  const now = '2028-03-01';
  assert.equal(resolveTimeLiteral('2025年12月5日到12月1日', now), undefined);
  assert.equal(resolveTimeLiteral('2025年12月29日到1月32日', now), undefined);
  assert.equal(resolveTimeLiteral('2025年2月27日到2月29日', now), undefined);
  assert.equal(resolveTimeLiteral('12月29日到1月3日', now), undefined);
});

test('whole weeks and ISO months retain their precision in queries', () => {
  const now = '2026-01-07T09:00:00+08:00';
  for (const [literal, from, to, precision] of [
    ['上个星期', '2025-12-29', '2026-01-05', 'week'],
    ['下个礼拜', '2026-01-12', '2026-01-19', 'week'],
    ['2025-12', '2025-12-01', '2026-01-01', 'month'],
  ]) {
    assert.deepEqual(analyzeQuery(`${literal}的账单`, { now }).timeWindow, {
      ...range(from, to, precision),
      source: 'query',
      literal,
    });
  }
});

test('invalid or reversed abbreviated ends do not roll forward', () => {
  const now = '2026-01-07';
  for (const [literal, start] of [
    ['上周五到周一', '上周五'],
    ['2月20日到29日', '2月20日'],
    ['12月5日到1日', '12月5日'],
    ['昨天到5号线', '昨天'],
  ]) {
    assert.equal(resolveTimeLiteral(literal, now), undefined);
    assert.equal(analyzeQuery(literal, { now }).timeWindow?.literal, start);
  }
});

test('chrono-node fallback resolves English relative weekdays, months and backward spans', () => {
  assert.deepEqual(
    analyzeQuery('I received a piece of jewelry last Saturday from whom?', {
      now: '2023-03-09T15:47:00Z',
    }).timeWindow,
    {
      from: '2023-03-04',
      to: '2023-03-05',
      precision: 'day',
      source: 'query',
      literal: 'last Saturday',
    },
  );
  assert.deepEqual(
    analyzeQuery('What trips did I take in the past three months?', {
      now: '2023-06-01T10:00:00Z',
    }).timeWindow,
    {
      from: '2023-03-01',
      to: '2023-06-02',
      precision: 'range',
      source: 'query',
      literal: 'past three months',
    },
  );
  assert.deepEqual(
    analyzeQuery('What sports events did I watch in January?', {
      now: '2023-01-30T10:00:00Z',
    }).timeWindow,
    {
      from: '2023-01-01',
      to: '2023-02-01',
      precision: 'month',
      source: 'query',
      literal: 'January',
    },
  );
  assert.deepEqual(
    analyzeQuery('Which event did I mention two weeks ago?', {
      now: '2023-07-01T10:00:00Z',
    }).timeWindow,
    {
      from: '2023-06-17',
      to: '2023-06-18',
      precision: 'day',
      source: 'query',
      literal: 'two weeks ago',
    },
  );
});

test('recallAgeWeight uses 14-day grace, 30-day half-life, and stays bounded within [0.85, 1]', () => {
  const now = Date.parse('2026-12-15T00:00:00Z');
  assert.equal(recallAgeWeight('2026-12-15T00:00:00Z', now), 1);
  assert.equal(recallAgeWeight('2026-12-01T00:00:00Z', now), 1, '14 days stays in grace period');
  const at44Days = recallAgeWeight('2026-11-01T00:00:00Z', now);
  assert.ok(Math.abs(at44Days - 0.925) < 1e-6, `expected ~0.925 at 44d, got ${at44Days}`);
  const at365Days = recallAgeWeight('2025-12-15T00:00:00Z', now);
  assert.ok(at365Days >= 0.85 && at365Days < 0.851, `expected floor near 0.85, got ${at365Days}`);
});
