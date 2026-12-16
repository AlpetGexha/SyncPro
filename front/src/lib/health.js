import { execFileSync } from 'node:child_process';
import { ROOT, exists, SYNC_SCRIPT } from './paths.js';
import { envPresence } from './config.js';

/** Is a cron entry pointing at this sync.sh? */
export function cronInstalled() {
  try {
    return execFileSync('crontab', ['-l'], { encoding: 'utf8' })
      .split('\n')
      .some((line) => !line.trim().startsWith('#') && line.includes(SYNC_SCRIPT));
  } catch {
    return false;
  }
}

/**
 * Everything standing between the mirror and being current, as a list a person
 * can work down. Each check names the action that closes it, so the page can
 * render a button rather than a paragraph.
 *
 * Ordered by what blocks what: a stale lock makes every other item unfixable,
 * so it is always first.
 */
export function healthChecks({ status, drift, runs, config }) {
  const env = envPresence();
  const checks = [];

  if (status.lock?.stale) {
    checks.push({
      id: 'stale-lock',
      level: 'bad',
      title: 'Stale lock file',
      detail: `.sync.lock holds PID ${status.lock.pid}, which is not running. Until it is removed every run aborts immediately with "another sync is already running".`,
      action: { kind: 'unlock', label: 'Clear lock' },
    });
  }

  if (!env.GITHUB_TOKEN) {
    checks.push({
      id: 'no-token',
      level: 'bad',
      title: 'No GITHUB_TOKEN',
      detail: `No token in ${ROOT}/.env. Nothing can be pushed or opened on GitHub without it — add one with repo scope.`,
    });
  }

  if (!drift.records.cloned) {
    checks.push({
      id: 'no-clone',
      level: 'warn',
      title: 'Mirror not cloned yet',
      detail: 'target-repo/ has no records. The first run clones it; every count on this page reads zero until then.',
      action: { kind: 'run', mode: 'full', label: 'Run first sync' },
    });
  }

  const pending = drift.pendingCommits.length + drift.pendingPrs.length;
  if (pending) {
    checks.push({
      id: 'pending',
      level: 'warn',
      title: `${pending} item${pending === 1 ? '' : 's'} not mirrored`,
      detail: `${drift.pendingCommits.length} commit(s) and ${drift.pendingPrs.length} PR(s) exist in the source repo and nowhere on GitHub.`,
      action: { kind: 'run', mode: 'full', label: 'Sync now' },
    });
  }

  if (drift.missingThreads.length) {
    // Not "never opened" — the branch and the pull request both exist. What
    // failed is the merge, usually with "Base branch was modified" when two
    // merges race. The PR then sits open forever and its pr-threads/<n>.md
    // never lands on main, which is what makes it visible here.
    //
    // A `--without-commit` run cannot fix this: fetchExistingPRBranches skips
    // every PR that already has a branch, so the retry is a no-op on exactly
    // these. Merging them is the fix, which is what the button does.
    checks.push({
      id: 'stuck-prs',
      level: 'warn',
      title: `${drift.missingThreads.length} pull request${drift.missingThreads.length === 1 ? '' : 's'} opened but never merged`,
      detail: `Local PR${drift.missingThreads.length === 1 ? '' : 's'} #${drift.missingThreads.slice(0, 12).join(', #')}${drift.missingThreads.length > 12 ? '…' : ''} ${drift.missingThreads.length === 1 ? 'has' : 'have'} a sync/pr-<n> branch and an open pull request on GitHub whose merge failed, so the record never landed on main. Re-running the sync skips them; they have to be merged.`,
      action: { kind: 'merge', label: 'Merge stuck PRs' },
    });
  }

  if (drift.awaitingPrs?.length) {
    const n = drift.awaitingPrs.length;
    checks.push({
      id: 'awaiting-prs',
      level: 'warn',
      title: `${n} PR record${n === 1 ? '' : 's'} with no pull request yet`,
      detail: `Local PR${n === 1 ? '' : 's'} #${drift.awaitingPrs.slice(0, 12).join(', #')}${n > 12 ? '…' : ''} ${n === 1 ? 'is' : 'are'} recorded in the mirror but ${n === 1 ? 'has' : 'have'} no sync/pr-<n> branch on GitHub. A run that opens PRs creates ${n === 1 ? 'it' : 'them'}.`,
      action: { kind: 'run', mode: 'without-commit', label: 'Open PRs' },
    });
  }

  const leaks = runs.filter((run) => run.leakedToken);
  if (leaks.length) {
    checks.push({
      id: 'token-leak',
      level: 'bad',
      title: `GitHub token written in the clear in ${leaks.length} run log${leaks.length === 1 ? '' : 's'}`,
      detail:
        'A failing `git fetch` echoes the whole tokenised remote URL into logs/. This console redacts it on the way out, but the files on disk still hold it. Scrub them — and rotate the token if it was ever a live one.',
      action: { kind: 'scrub', label: 'Scrub logs' },
    });
  }

  const failed = runs.filter((run) => run.status === 'failed');
  if (failed.length && failed[0] === runs[0]) {
    checks.push({
      id: 'last-failed',
      level: 'bad',
      title: 'The most recent run failed',
      detail: failed[0].errors[0] || failed[0].note || 'It ended without completing.',
      action: { kind: 'run', mode: 'info', label: 'Dry run' },
    });
  }

  if (!cronInstalled()) {
    checks.push({
      id: 'no-cron',
      level: 'info',
      title: 'Not scheduled',
      detail: `No crontab entry runs ${SYNC_SCRIPT}. Every sync is manual. See cron.example for the schedules this tool expects.`,
    });
  }

  if (drift.orphanRecords.length) {
    checks.push({
      id: 'orphans',
      level: 'info',
      title: `${drift.orphanRecords.length} mirrored commits no longer match the filter`,
      detail: `The mirror holds records the current commitAuthorName filter ("${config.authors.join('", "')}") would not select today. Nothing is broken — this is why "synced" is larger than "mine".`,
    });
  }

  if (!exists(SYNC_SCRIPT)) {
    checks.push({
      id: 'no-script',
      level: 'bad',
      title: 'sync.sh is missing',
      detail: `Expected at ${SYNC_SCRIPT}. The Run buttons on this page have nothing to call.`,
    });
  }

  return checks;
}
