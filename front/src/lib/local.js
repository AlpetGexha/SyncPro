import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ROOT } from './paths.js';
import { loadConfig } from './config.js';

// The tool's own readers, not a second copy of them. If the parsing rules for
// commits or Bitbucket merge messages change in src/, this console follows.
const require = createRequire(import.meta.url);
const { readLocalCommits, readLocalPRs } = require(`${ROOT}/src/git-local.js`);
const { filterCommits } = require(`${ROOT}/src/filter.js`);

/**
 * Reading PRs costs one `git log` per merge commit — ~260 spawns, several
 * seconds. Every page needs the same answer, so it is computed once per source
 * HEAD and reused until someone commits.
 */
let cache = { head: null, value: null };

function sourceHead(repoPath) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/** Distinct commit authors in the source repo, biggest first. */
function authorTally(commits, mine) {
  const mineSet = new Set(mine.map((commit) => commit.sha));
  const tally = new Map();
  for (const commit of commits) {
    const key = commit.authorName;
    const entry = tally.get(key) || { name: key, emails: new Set(), commits: 0, matched: false };
    entry.emails.add(commit.authorEmail);
    entry.commits += 1;
    if (mineSet.has(commit.sha)) entry.matched = true;
    tally.set(key, entry);
  }
  return [...tally.values()]
    .map((entry) => ({ ...entry, emails: [...entry.emails] }))
    .sort((a, b) => b.commits - a.commits);
}

export async function loadLocal() {
  const config = loadConfig();
  if (!config.sourcePath) {
    return { ok: false, error: 'config.json has no source.repoPath', commits: [], mine: [], prs: [], authors: [] };
  }

  const head = sourceHead(config.sourcePath);
  if (!head) {
    return { ok: false, error: `not a git repo: ${config.sourcePath}`, commits: [], mine: [], prs: [], authors: [] };
  }
  if (cache.head === head && cache.value) return cache.value;

  const commits = readLocalCommits(config.sourcePath);
  const mine = filterCommits(commits, config.authors);
  const prs = await readLocalPRs(config.sourcePath, config.authors);

  const value = {
    ok: true,
    error: null,
    head,
    commits,
    mine,
    prs,
    authors: authorTally(commits, mine),
  };
  cache = { head, value };
  return value;
}
