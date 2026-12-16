import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { loadRuns, runHealth } = await import('../src/lib/runs.js');

/** Its own logs/ per test: the parser caches per directory. */
function logsWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncpro-outcomes-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

const minutesAgo = (file, minutes) => {
  const when = new Date(Date.now() - minutes * 60 * 1000);
  fs.utimesSync(file, when, when);
};

/**
 * A run the lock refused did nothing, yet it ends with "completed successfully"
 * because a refusal exits 0. Scored as a success, it hid the day's cron run
 * being skipped.
 */
test('a run the lock refused is skipped, not a success', () => {
  const dir = logsWith({
    'sync-2026-12-15.log': `[2026-12-15 18:00:00] Starting sync
Another sync is already running (PID 4242).
[2026-12-15 18:00:00] Sync completed successfully
`,
  });
  const [run] = loadRuns(dir);
  assert.equal(run.status, 'skipped');
  assert.match(run.note, /Another sync is already running/);

  const health = runHealth(loadRuns(dir));
  assert.equal(health.skipped, 1);
  assert.equal(health.successRate, null, 'a skipped run is neither a success nor a failure');
});

/**
 * A run killed outright (SIGKILL, OOM, reboot) never writes an end line. Once
 * a later run has started, it is certainly not still going.
 */
test('an unfinished run followed by a later one was interrupted', () => {
  const dir = logsWith({
    'sync-2026-12-15.log': `[2026-12-15 16:35:01] Starting sync
Creating GitHub Pull Requests...
  + GitHub PR #877 [merged]: something
[2026-12-15 18:00:00] Starting sync
Done. Synced 0 commit(s), 0 PR record(s), 0 GitHub PR(s) created.
[2026-12-15 18:00:09] Sync completed successfully
`,
  });
  const killed = loadRuns(dir).find((run) => run.startedAt.startsWith('2026-12-15 16:35'));
  assert.equal(killed.status, 'failed');
  assert.equal(killed.interrupted, true);
  assert.equal(runHealth(loadRuns(dir)).failed, 1);
});

const LAST_RUN_KILLED = `[2026-12-15 16:35:01] Starting sync
Creating GitHub Pull Requests...
  + GitHub PR #877 [merged]: something
`;

test('the newest run with no end line and a log silent for 10+ minutes was interrupted', () => {
  const dir = logsWith({ 'sync-2026-12-15.log': LAST_RUN_KILLED });
  minutesAgo(path.join(dir, 'sync-2026-12-15.log'), 11);
  const [run] = loadRuns(dir);
  assert.equal(run.status, 'failed');
  assert.equal(run.interrupted, true);
});

test('the newest run whose log is still being written stays unfinished', () => {
  const dir = logsWith({ 'sync-2026-12-15.log': LAST_RUN_KILLED });
  const [run] = loadRuns(dir);
  assert.equal(run.status, 'unfinished');
});

test('a run already parsed turns interrupted once its log has gone quiet', () => {
  const dir = logsWith({ 'sync-2026-12-15.log': LAST_RUN_KILLED });
  assert.equal(loadRuns(dir)[0].status, 'unfinished');
  // Only time passes: the log is not touched again, so the cache key is unchanged.
  const file = path.join(dir, 'sync-2026-12-15.log');
  const { mtime } = fs.statSync(file);
  const realNow = Date.now;
  Date.now = () => mtime.getTime() + 11 * 60 * 1000;
  try {
    assert.equal(loadRuns(dir)[0].status, 'failed');
  } finally {
    Date.now = realNow;
  }
});

test('a run killed as the last of its day is interrupted once the next day has a run', () => {
  const dir = logsWith({
    'sync-2026-12-15.log': LAST_RUN_KILLED,
    'sync-2026-12-16.log': `[2026-12-16 18:00:00] Starting sync
Done. Synced 0 commit(s), 0 PR record(s), 0 GitHub PR(s) created.
[2026-12-16 18:00:09] Sync completed successfully
`,
  });
  const killed = loadRuns(dir).find((run) => run.log === 'sync-2026-12-15.log');
  assert.equal(killed.status, 'failed');
  assert.equal(killed.interrupted, true);
});

test('a run sync.sh saw interrupted says which signal stopped it', () => {
  const dir = logsWith({
    'sync-2026-12-16.log': `[2026-12-16 16:35:01] Starting sync
Creating GitHub Pull Requests...
Interrupted by SIGTERM.
[2026-12-16 16:36:32] Sync FAILED (exit 143)
`,
  });
  const [run] = loadRuns(dir);
  assert.equal(run.status, 'failed');
  assert.equal(run.note, 'Interrupted by SIGTERM.');
});

/**
 * A run the lock refuses writes its banner into the log of the run still going,
 * in the middle of that run's transcript. The live run was read as interrupted
 * and failed, and its own end line was taken by the refused run or dropped.
 */
test('a run refused mid-way through another does not interrupt it', () => {
  const dir = logsWith({
    'sync-2026-12-15.log': `[2026-12-15 18:00:00] Starting sync
Creating GitHub Pull Requests...
[2026-12-15 18:02:00] Starting sync
Another sync is already running (PID 4242).
[2026-12-15 18:02:00] Sync completed successfully
Done. Synced 3 commit(s), 1 PR record(s), 1 GitHub PR(s) created.
[2026-12-15 18:05:00] Sync completed successfully
`,
  });
  const runs = loadRuns(dir);
  const live = runs.find((run) => run.startedAt === '2026-12-15 18:00:00');
  const refused = runs.find((run) => run.startedAt === '2026-12-15 18:02:00');

  assert.equal(live.status, 'ok');
  assert.equal(live.interrupted, undefined);
  assert.equal(live.endedAt, '2026-12-15 18:05:00');
  assert.equal(live.commits, 3);
  assert.equal(refused.status, 'skipped');

  const health = runHealth(runs);
  assert.equal(health.failed, 0);
  assert.equal(health.successRate, 1);
});

test('a run refused in the next day\'s log does not interrupt the run still going', () => {
  const dir = logsWith({
    'sync-2026-12-15.log': `[2026-12-15 23:58:00] Starting sync
Creating GitHub Pull Requests...
`,
    'sync-2026-12-16.log': `[2026-12-16 00:00:01] Starting sync
Another sync is already running (PID 4242).
[2026-12-16 00:00:01] Sync completed successfully
`,
  });
  const live = loadRuns(dir).find((run) => run.startedAt === '2026-12-15 23:58:00');
  assert.equal(live.status, 'unfinished');
});
