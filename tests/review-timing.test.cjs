'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../admin/index.html'), 'utf8');
const start = html.indexOf('function timingStamp(');
const end = html.indexOf('function renderTiming(', start);
assert.ok(start >= 0 && end > start);
const {timingModel, timingLabel, timingSpan} = vm.runInNewContext(
  html.slice(start, end) + '\n({timingModel, timingLabel, timingSpan})'
);

const at = (time, day = '07') => '2029-06-' + day + 'T' + time + '+08:00';
const morning = {
  plannedAt: at('06:00:00'), dueAt: at('06:00:00'), registeredAt: at('06:02:00'),
  startedAt: at('06:02:00'), reviewedAt: at('06:31:05'), checkedAt: at('06:40:11'),
  marketDate: '2029-06-06', failedAttempts: null, retrySeconds: null,
};
const afternoon = {
  plannedAt: at('16:00:00'), dueAt: at('17:00:00'), registeredAt: at('16:35:03'),
  startedAt: at('16:34:58.986421'), reviewedAt: at('17:00:00'), checkedAt: at('17:11:00'),
  marketDate: '2029-06-06', failedAttempts: 2, retrySeconds: 1245,
};
function sample() {
  const panel = {version: 1, rows: [{...morning}, {...afternoon}],
    nextPlannedAt: at('06:00:00', '08'), nextDueAt: at('07:00:00', '08')};
  const theme = {derisk: {control: {market_date: afternoon.marketDate, next_review_at: panel.nextDueAt}},
    research_review: {review_complete: true, asof: afternoon.reviewedAt, has_new_ledger_evidence: false}};
  return {panel, theme};
}

test('review uses the prior deadline, never the later online check or the next deadline', () => {
  const {panel, theme} = sample();
  const m = timingModel(panel, theme);
  const [pm, am] = m.rows;
  assert.equal(am.outcome, '晚 31 分 5 秒');
  assert.equal(am.delta, 1865);
  assert.equal(am.collision, true);
  assert.equal(pm.outcome, '按时');
  assert.equal(pm.delta, 0);
  assert.equal(pm.post, '11 分');
  assert.equal(m.nextPlan, '06/08 06:00');
  assert.equal(m.collision, false);
  panel.nextDueAt = theme.derisk.control.next_review_at = panel.nextPlannedAt;
  assert.equal(timingModel(panel, theme).collision, true);
});

test('same completed market day is labeled once, latest first, without changing input', () => {
  const {panel, theme} = sample();
  const before = JSON.stringify({panel, theme});
  const m = timingModel(panel, theme);
  assert.equal(m.rows[0].plan, '06/07 16:00');
  assert.equal(m.rows[0].same, true);
  assert.equal(m.rows[1].same, false);
  assert.equal(JSON.stringify({panel, theme}), before);
  panel.rows[0].marketDate = '2029-06-05';
  assert.equal(timingModel(panel, theme).rows[0].same, false);
});

test('registration wait, actual start and failed collection time remain separate', () => {
  const {panel, theme} = sample();
  const [pm, am] = timingModel(panel, theme).rows;
  assert.equal(pm.registered, '16:35:03');
  assert.equal(pm.start, '16:34:58');
  assert.equal(pm.lag, '晚 35 分 3 秒');
  assert.equal(pm.retries, '2 次 · 20 分 45 秒');
  assert.equal(am.retries, '未单列');
  assert.equal(timingSpan(3600).trim(), timingSpan(3600));
  assert.equal(timingSpan(60).trim(), timingSpan(60));
  assert.equal(timingSpan(0.125), '不足 1 秒');
});

test('cross-midnight events show their local day and retain elapsed time', () => {
  const {panel, theme} = sample();
  Object.assign(panel.rows[1], {dueAt: at('23:58:00'), reviewedAt: at('00:02:03', '08'),
    checkedAt: at('00:08:06', '08')});
  const [row] = timingModel(panel, theme).rows;
  assert.equal(row.deadline, '23:58:00');
  assert.equal(row.review, '06/08 00:02');
  assert.equal(row.online, '06/08 00:08');
  assert.equal(row.delta, 243);
  assert.equal(row.post, '6 分 3 秒');
});

test('missing, malformed and impossible dates cannot prove timely or same-session review', () => {
  for (const s of [null, '2029-02-29T07:00:00+08:00', '2029-06-07T07:00:00Z', at('24:00:00')]) {
    const {panel, theme} = sample();
    assert.equal(timingLabel(s), '待核');
    Object.assign(panel.rows[1], {dueAt: s, checkedAt: s, registeredAt: s, failedAttempts: -1});
    const [pm] = timingModel(panel, theme).rows;
    assert.equal(pm.delta, null);
    assert.equal(pm.outcome, '待核');
    assert.equal(pm.post, '待核');
    assert.equal(pm.lag, '待核');
    assert.equal(pm.retries, '未单列');
  }
  for (const d of [null, 'not-a-date', '2029-02-29']) {
    const {panel, theme} = sample();
    for (const row of panel.rows) row.marketDate = d;
    const [pm] = timingModel(panel, theme).rows;
    assert.equal(pm.same, false);
    assert.equal(pm.period, '待核');
  }
});

test('historical panel cannot pose as the current review or override the control deadline', () => {
  for (const change of [{asof: at('17:00:01')}, {review_complete: false}, {has_new_ledger_evidence: true}]) {
    const {panel, theme} = sample();
    Object.assign(theme.research_review, change);
    const m = timingModel(panel, theme);
    assert.equal(m.current, false);
    assert.equal(m.rows.length, 2);
    assert.equal(m.nextPlan, null);
  }
  const {panel, theme} = sample();
  theme.derisk.control.next_review_at = at('07:20:00', '08');
  const m = timingModel(panel, theme);
  assert.equal(m.next, '06/08 07:20');
  assert.equal(m.nextPlan, null);
  theme.derisk.control.market_date = '2029-06-07';
  assert.equal(timingModel(panel, theme).current, false);
});

test('bad version, missing plan, out-of-order and duplicated rows fail closed', () => {
  const {panel, theme} = sample();
  for (const data of [null, {...panel, version: 3}, {...panel, rows: []},
    {...panel, rows: [afternoon, morning]}, {...panel, rows: [morning, morning]},
    {...panel, rows: [{...morning, plannedAt: null}]},
    {...panel, rows: [{...morning, checkedAt: at('06:03:00')}]}]) {
    const m = timingModel(data, theme);
    assert.equal(m.current, false);
    assert.equal(m.rows.length, 0);
    assert.equal(m.next, '06/08 07:00');
  }
});

test('no timing read before unlocking, without a credential, or in another storage mode', async () => {
  const from = html.indexOf('async function loadTiming(');
  const to = html.indexOf('function renderHead(', from);
  assert.ok(from >= 0 && to > from);
  for (const [STORE, ghToken, locked] of [['github', 'fixture', true], ['github', '', false], ['claude', 'fixture', false]]) {
    const calls = [];
    const load = vm.runInNewContext(html.slice(from, to) + '\nloadTiming', {
      STORE, ghToken, $: () => ({classList: {contains: name => name === 'locked' && locked}}),
      ghFile: async (...args) => {calls.push(args); return {text: null};},
      renderTiming() {}, DATA: {themes: [{}]},
    });
    await load();
    assert.equal(calls.length, 0);
  }
});

test('a microsecond after the deadline is late and never aligns with an earlier receipt',()=>{
  const {panel,theme}=sample();
  panel.rows[1].reviewedAt=at('17:00:00.000001');
  const m=timingModel(panel,theme);
  assert.equal(m.rows[0].outcome,'晚 不足 1 秒');
  assert.equal(m.current,false);
  assert.match(m.recorded,/原期限 06\/08 07:00/);
});
