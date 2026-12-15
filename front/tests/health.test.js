import { test } from 'node:test';
import assert from 'node:assert/strict';
import { healthChecks } from '../src/lib/health.js';

const base = {
  status: { lock: null },
  drift: {
    records: { cloned: true },
    pendingCommits: [],
    pendingPrs: [],
    missingThreads: [],
    orphanRecords: [],
  },
  runs: [],
  config: { authors: ['Alpet'] },
};

const build = (overrides = {}) => {
  const input = { ...base, ...overrides, drift: { ...base.drift, ...(overrides.drift || {}) } };
  return healthChecks(input);
};

const find = (checks, id) => checks.find((check) => check.id === id);

test('a stale lock is reported first, because it blocks every other fix', () => {
  const checks = build({ status: { lock: { pid: 42, stale: true } } });
  assert.equal(checks[0].id, 'stale-lock');
  assert.equal(checks[0].action.kind, 'unlock');
});

test('a live lock is not a finding', () => {
  assert.equal(find(build({ status: { lock: { pid: 42, stale: false } } }), 'stale-lock'), undefined);
});

test('pending work offers a run', () => {
  const checks = build({ drift: { pendingCommits: [{}, {}], pendingPrs: [{}] } });
  const check = find(checks, 'pending');
  assert.match(check.title, /3 items/);
  assert.deepEqual(check.action, { kind: 'run', mode: 'full', label: 'Sync now' });
});

/**
 * The regression that prompted this file: the stuck-PR check used to offer a
 * `--without-commit` run, which cannot fix it — fetchExistingPRBranches skips
 * every PR that already has a branch, and a stuck PR has one by definition.
 */
test('stuck pull requests offer a merge, never a re-run', () => {
  const check = find(build({ drift: { missingThreads: [348, 432] } }), 'stuck-prs');
  assert.equal(check.action.kind, 'merge');
  assert.notEqual(check.action.kind, 'run');
  assert.match(check.title, /opened but never merged/);
  assert.match(check.detail, /348, #432/);
});

test('a leaked token is a bad-level finding with a scrub', () => {
  const check = find(build({ runs: [{ leakedToken: true, status: 'ok', errors: [] }] }), 'token-leak');
  assert.equal(check.level, 'bad');
  assert.equal(check.action.kind, 'scrub');
});

test('a clean instance reports only advisories', () => {
  const checks = build();
  assert.ok(checks.every((check) => check.level === 'info'), 'nothing actionable should be raised');
});

test('PR records with no branch offer a PRs-only run', () => {
  const check = find(build({ drift: { awaitingPrs: [501] } }), 'awaiting-prs');
  assert.deepEqual(check.action, { kind: 'run', mode: 'without-commit', label: 'Open PRs' });
  assert.match(check.detail, /#501/);
});
