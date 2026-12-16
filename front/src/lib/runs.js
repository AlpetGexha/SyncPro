import fs from 'node:fs';
import path from 'node:path';
import { LOGS_DIR, exists } from './paths.js';

const START = /^\[(.+?)\] Starting sync$/;
const END = /^\[(.+?)\] Sync (completed successfully|FAILED \(exit (\d+)\))$/;
const DONE = /^Done\. Synced (\d+) commit\(s\), (\d+) PR record\(s\), (\d+) GitHub PR\(s\) created\.$/;
const DONE_OLD = /^Done\. Synced (\d+) commit\(s\) and (\d+) PR\(s\)\.$/;
const INFO = /^Info mode/;
const SKIPPED = /^Skipping commit\/push step/;
const FAILURE = /^(Sync failed|Error|fatal:|remote: |\s*!\s)/;
const REFUSED = /^Another sync (is already running|keeps taking the lock)/;
const SIGNALLED = /^Interrupted by SIG[A-Z]+\.$/;

/** As long as status.js waits before calling a silent run stalled. */
const SILENT_MS = 10 * 60 * 1000;

/**
 * No end line ever comes from a run killed outright — SIGKILL, the OOM killer,
 * a reboot — so it would read "unfinished" forever and never count as failed.
 */
function markInterrupted(run, why) {
  run.status = 'failed';
  run.interrupted = true;
  run.note = `Interrupted: ${why}`;
}

/**
 * Tokens have been written into these logs in the clear — a failing `git fetch`
 * echoes the whole tokenised remote URL. They are read back over the LAN here,
 * so nothing leaves this module with a credential still in it.
 */
export const redact = (line) =>
  line
    .replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, 'ghp_***REDACTED***')
    .replace(/github_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_***REDACTED***')
    .replace(/(https:\/\/)[^@\s/]+(@)/g, '$1***REDACTED***$2');

/**
 * One log file per day, many runs appended to it.
 *
 * Split on the `Starting sync` banner rather than on the file, because the cron
 * examples run four times a day and a day-shaped record would average away the
 * one run that failed.
 */
function parseFile(file, name) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const runs = [];
  let current = null;
  // A run the lock refuses writes its banner and refusal into the middle of
  // the transcript of the run it was refused by. The open run waits here, and
  // takes its own remaining lines back once the refused run has ended.
  const suspended = [];

  const close = () => {
    if (!current) return;
    current.lines = current.lines.slice(0, 400);
    // `sync.sh` runs under `set -e`, so a non-zero exit from node kills the
    // script before it can append its own "Sync FAILED" banner. Every real
    // failure therefore looks like an unterminated run. Trust the transcript,
    // not the banner: a run that printed an error and never ended, failed.
    if (current.status === 'unfinished' && current.errors.length) {
      current.status = 'failed';
      current.unlogged = true;
    }
    runs.push(current);
    current = null;
  };

  for (const line of lines) {
    if (line.startsWith('──')) continue;

    const start = line.match(START);
    if (start) {
      if (current) suspended.push(current);
      current = {
        log: name,
        startedAt: start[1],
        endedAt: null,
        status: 'unfinished',
        exit: null,
        mode: 'full',
        pushed: true,
        commits: 0,
        prs: 0,
        githubPrs: 0,
        errors: [],
        lines: [],
      };
      continue;
    }
    if (!current) continue;

    current.lines.push(redact(line));
    if (INFO.test(line)) current.mode = 'info';
    // `Done. Synced N commit(s)` reports what was *found*, not what was
    // written — sync.js prints the same line whether or not it skipped the
    // push. Without this the all-time totals count dry runs as delivered work.
    if (SKIPPED.test(line)) {
      current.pushed = false;
      if (current.mode === 'full') current.mode = 'records-skipped';
    }

    const done = line.match(DONE) || line.match(DONE_OLD);
    if (done) {
      current.commits = Number(done[1]);
      current.prs = Number(done[2]);
      current.githubPrs = done[3] ? Number(done[3]) : 0;
    }
    if (FAILURE.test(line)) current.errors.push(redact(line).trim());
    if (REFUSED.test(line)) {
      current.refused = true;
      current.note = line.trim();
    }
    if (SIGNALLED.test(line)) current.note = line.trim();
    if (/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_/.test(line)) current.leakedToken = true;

    const end = line.match(END);
    if (end) {
      current.endedAt = end[1];
      // A refusal exits 0, so it "completes" — having done nothing at all.
      current.status = end[2].startsWith('completed') ? (current.refused ? 'skipped' : 'ok') : 'failed';
      current.exit = end[3] ? Number(end[3]) : 0;
      current.duration = (new Date(end[1]) - new Date(current.startedAt)) / 1000;
      const refused = current.refused;
      close();
      if (refused) {
        current = suspended.pop() ?? null;
      } else {
        // A run that was not refused held the lock, so no earlier run was live.
        while (suspended.length) {
          current = suspended.shift();
          close();
        }
      }
    }
  }
  close();
  while (suspended.length) {
    current = suspended.shift();
    close();
  }
  return runs;
}

/**
 * Parsing 60 log files twice per request — once for the shell's tally, once for
 * the page — is the same answer computed twice. Keyed on the directory mtime
 * *and* the newest file's, because a run appends to an existing log without
 * changing the directory at all.
 */
let cache = { key: null, value: null };

function signature(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort();
  const newest = files[files.length - 1];
  let stamp = 0;
  try {
    stamp = newest ? fs.statSync(path.join(dir, newest)).mtimeMs : 0;
  } catch {
    stamp = 0;
  }
  return `${files.length}:${newest ?? ''}:${stamp}`;
}

export function loadRuns(dir = LOGS_DIR) {
  if (!exists(dir)) return [];

  const key = `${dir}|${signature(dir)}`;
  if (cache.key !== key || !cache.value) {
    cache = { key, value: parseAll(dir) };
  }

  // Outside the cache: only time passes here, and the key does not see time.
  const newest = cache.value.find((run) => !run.refused);
  if (newest?.status === 'unfinished' && !newest.errors.length) {
    const silent = Date.now() - fs.statSync(path.join(dir, newest.log)).mtimeMs;
    if (silent > SILENT_MS) markInterrupted(newest, 'no end line, and its log has been silent for over 10 minutes.');
  }
  return cache.value;
}

function parseAll(dir) {
  const runs = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.log'))
    .sort()
    .flatMap((name) => parseFile(path.join(dir, name), name))
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));

  // A run with a later one after it, possibly in the next day's log, is
  // certainly not still going. A run the lock refused does not count: being
  // refused is evidence that an earlier run still held the lock.
  let laterRunStarted = false;
  for (const run of runs) {
    if (laterRunStarted && run.status === 'unfinished' && !run.errors.length) {
      markInterrupted(run, 'it never finished, and a later run has started since.');
    }
    if (!run.refused) laterRunStarted = true;
  }
  return runs;
}

/** Headline reliability numbers over the recorded history. */
export function runHealth(runs) {
  const skipped = runs.filter((run) => run.status === 'skipped').length;
  const finished = runs.filter((run) => run.status !== 'unfinished' && run.status !== 'skipped');
  const failed = finished.filter((run) => run.status === 'failed');
  const durations = finished.map((run) => run.duration).filter(Number.isFinite).sort((a, b) => a - b);
  return {
    total: runs.length,
    failed: failed.length,
    skipped,
    unfinished: runs.length - finished.length - skipped,
    successRate: finished.length ? (finished.length - failed.length) / finished.length : null,
    medianDuration: durations.length ? durations[Math.floor(durations.length / 2)] : null,
    lastFailure: failed[0] ?? null,
    lastRun: runs[0] ?? null,
    syncedCommits: runs.reduce((sum, run) => sum + (run.pushed ? run.commits : 0), 0),
    syncedPrs: runs.reduce((sum, run) => sum + (run.pushed ? run.prs : 0), 0),
  };
}
