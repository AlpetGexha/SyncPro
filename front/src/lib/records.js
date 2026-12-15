import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TARGET_DIR, COMMITS_DIR, PRS_DIR, INDEX_FILE, THREADS_DIR, readJson, exists } from './paths.js';

const names = (dir) => (exists(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : []);

const mtime = (target) => {
  try {
    return fs.statSync(target).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * Every page renders the shell *and* its own body, and both read this — so the
 * 2,300-entry directory listing below was walked twice per request for an
 * answer that only changes when a sync writes.
 *
 * Keyed on the directory mtimes, which is what adding or removing a record
 * moves. Cheap enough to check on every call, and correct across the dev
 * server's lifetime without a manual invalidation step.
 */
let cache = { key: null, value: null };

/**
 * PR numbers with a `sync/pr-<n>` branch, as of the clone's last fetch. Read
 * from the local remote-tracking refs, so it needs no token and no network.
 */
function branchNumbers() {
  try {
    return new Set(
      execFileSync('git', ['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/sync/'], {
        cwd: TARGET_DIR,
        encoding: 'utf8',
      })
        .split('\n')
        .map((name) => parseInt(name.replace('sync/pr-', ''), 10))
        .filter(Number.isFinite)
    );
  } catch {
    return new Set();
  }
}

/**
 * What the mirror repo already holds.
 *
 * Three separate things live here and they can disagree, which is the whole
 * point of reading all three: a commit record on disk, a PR record on disk, and
 * a `pr-threads/<n>.md` file — the last of which only exists once a real GitHub
 * pull request was opened for that PR. A PR record with no thread is a PR that
 * was written to the mirror but never surfaced on GitHub.
 */
export function loadRecords() {
  const fetched = ['FETCH_HEAD', 'packed-refs'].map((name) => path.join(TARGET_DIR, '.git', name));
  const key = [COMMITS_DIR, PRS_DIR, THREADS_DIR, INDEX_FILE, ...fetched].map(mtime).join(':');
  if (cache.key === key && cache.value) return cache.value;

  const commitShas = new Set(names(COMMITS_DIR).map((f) => f.replace('.json', '')));
  const prNumbers = new Set(names(PRS_DIR).map((f) => parseInt(f, 10)).filter(Number.isFinite));
  const threadNumbers = new Set(
    (exists(THREADS_DIR) ? fs.readdirSync(THREADS_DIR) : [])
      .filter((f) => f.endsWith('.md'))
      .map((f) => parseInt(f, 10))
      .filter(Number.isFinite)
  );

  const index = readJson(INDEX_FILE, { commits: [], prs: [], lastSync: null }) || {};

  const value = {
    cloned: exists(COMMITS_DIR) || exists(PRS_DIR),
    commitShas,
    prNumbers,
    threadNumbers,
    branchNumbers: branchNumbers(),
    lastSync: index.lastSync ?? null,
    indexCommits: index.commits ?? [],
    indexPrs: index.prs ?? [],
  };

  cache = { key, value };
  return value;
}

/**
 * PR records whose `pr-threads/<n>.md` never reached main, though their
 * `sync/pr-<n>` branch exists: a pull request that was opened on GitHub and
 * then failed to merge.
 *
 * `createGithubPR` writes that file on the PR's own branch, so it only appears
 * on main once the merge lands. Detectable here without a token or a network
 * call, as of the clone's last fetch, which every run ends with.
 */
export function prsWithoutThread(records) {
  return [...records.prNumbers]
    .filter((n) => !records.threadNumbers.has(n) && records.branchNumbers.has(n))
    .sort((a, b) => a - b);
}

/**
 * PR records with no branch at all: written by a `--without-pr` run, or before
 * the PR step reached them. The next run that opens PRs creates them.
 */
export function prsAwaitingPullRequest(records) {
  return [...records.prNumbers]
    .filter((n) => !records.threadNumbers.has(n) && !records.branchNumbers.has(n))
    .sort((a, b) => a - b);
}
