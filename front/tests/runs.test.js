import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** `loadRuns` takes the directory so a fixture can stand in for logs/. */
const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'syncpro-runs-'));

const OK_RUN = `──────────────────────────────────────────
[2026-08-01 02:00:01] Starting sync
Updating target repo...
Done. Synced 3 commit(s), 1 PR record(s), 1 GitHub PR(s) created.
[2026-08-01 02:00:12] Sync completed successfully
`;

// A real failure: sync.sh used to die under `set -e` before writing its banner.
const SILENT_FAILURE = `──────────────────────────────────────────
[2026-08-02 02:00:01] Starting sync
Updating target repo...
Sync failed: git fetch failed:
fatal: could not read Password for 'https://ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@github.com'
`;

fs.writeFileSync(path.join(fixtures, 'sync-2026-08-01.log'), OK_RUN);
fs.writeFileSync(path.join(fixtures, 'sync-2026-08-02.log'), SILENT_FAILURE);

const { loadRuns: readRuns, runHealth } = await import('../src/lib/runs.js');
const loadRuns = () => readRuns(fixtures);

test('one row per Starting sync banner, newest first', () => {
  const runs = loadRuns();
  assert.equal(runs.length, 2);
  assert.equal(runs[0].startedAt, '2026-08-02 02:00:01');
});

test('a completed run keeps its counts and duration', () => {
  const run = loadRuns().find((item) => item.status === 'ok');
  assert.deepEqual(
    { commits: run.commits, prs: run.prs, githubPrs: run.githubPrs, duration: run.duration },
    { commits: 3, prs: 1, githubPrs: 1, duration: 11 }
  );
});

test('a run that errored and never ended counts as failed, not unfinished', () => {
  const run = loadRuns()[0];
  assert.equal(run.status, 'failed');
  assert.equal(run.unlogged, true);
  assert.equal(runHealth(loadRuns()).unfinished, 0);
  assert.equal(runHealth(loadRuns()).failed, 1);
});

test('tokens never survive into a parsed run', () => {
  const run = loadRuns()[0];
  const text = [...run.lines, ...run.errors].join('\n');
  assert.equal(run.leakedToken, true);
  assert.ok(!/ghp_[A-Za-z0-9]{20,}/.test(text), 'raw token leaked out of the parser');
  assert.match(text, /REDACTED/);
});

test('a run that skipped the push does not count toward delivered work', () => {
  const file = path.join(fixtures, 'sync-2026-08-03.log');
  fs.writeFileSync(
    file,
    `[2026-08-03 02:00:01] Starting sync
  1700 / 2300 commits by "Alpet" — 9 new
Skipping commit/push step (--without-commit).
Done. Synced 9 commit(s), 2 PR record(s), 1 GitHub PR(s) created.
[2026-08-03 02:00:20] Sync completed successfully
`
  );

  const run = loadRuns().find((item) => item.startedAt.startsWith('2026-08-03'));
  assert.equal(run.pushed, false, 'the push was skipped');
  assert.equal(run.commits, 9, 'the count is still what was found');
  assert.equal(run.mode, 'records-skipped');

  // 3 from the clean run; the 9 here were found but never written.
  assert.equal(runHealth(loadRuns()).syncedCommits, 3);
  fs.unlinkSync(file);
});
