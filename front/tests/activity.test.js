import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCalendar, streaks, byMonth } from '../src/lib/activity.js';

const commit = (sha, date) => ({ sha, date: `${date}T10:00:00+02:00` });

test('a calendar cell separates mirrored from pending commits', () => {
  const today = new Date().toISOString().slice(0, 10);
  const mine = [commit('a', today), commit('b', today)];
  const { counts } = buildCalendar(mine, new Set(['a']));
  assert.deepEqual(counts.get(today), { total: 2, synced: 1 });
});

test('the grid is 53 columns of 7 days', () => {
  const { columns } = buildCalendar([], new Set());
  assert.equal(columns.length, 53);
  assert.ok(columns.every((column) => column.length === 7));
});

test('a gap of one day breaks the streak', () => {
  const mine = [
    commit('a', '2026-03-01'),
    commit('b', '2026-03-02'),
    commit('c', '2026-03-03'),
    commit('d', '2026-03-05'),
  ];
  const result = streaks(mine);
  assert.equal(result.longest, 3);
  assert.equal(result.activeDays, 4);
  assert.equal(result.current, 0, 'nothing recent, so no live streak');
});

test('the busiest day is the one with the most commits', () => {
  const mine = [commit('a', '2026-03-01'), commit('b', '2026-03-02'), commit('c', '2026-03-02')];
  assert.deepEqual(streaks(mine).busiest, { date: '2026-03-02', commits: 2 });
});

test('empty input does not throw', () => {
  assert.deepEqual(streaks([]), { longest: 0, current: 0, activeDays: 0, busiest: null });
});

test('months carry commits, PRs and what is still pending', () => {
  const mine = [commit('a', '2026-03-01'), commit('b', '2026-03-04'), commit('c', '2026-02-11')];
  const prs = [{ date: '2026-03-04T10:00:00Z' }];
  const months = byMonth(mine, prs, new Set(['a']));
  assert.deepEqual(months[0], { month: '2026-03', commits: 2, pending: 1, prs: 1 });
  assert.equal(months[1].month, '2026-02', 'newest month first');
});
