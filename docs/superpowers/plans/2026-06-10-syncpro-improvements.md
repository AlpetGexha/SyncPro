# SyncPro — Scalability, Reliability & Clean Code Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove dead code, harden the script against crashes/concurrency/API failures, fix the N+1 performance bug, and make `sync.js` a readable orchestrator with focused sub-functions.

**Architecture:** Each concern gets its own file — constants, config validation, retry, lock. `sync.js` becomes a thin orchestrator that calls named sub-functions. A single Octokit instance is created once and passed down. `readLocalPRs` becomes async to allow parallel branch-author checks.

**Tech Stack:** Node.js 18+, `@octokit/rest`, Jest (new dev dependency for unit tests)

---

## File Map

| Action | File | Responsibility |
|--------|------|----------------|
| DELETE | `src/bitbucket.js` | Dead — never imported |
| CREATE | `src/constants.js` | All magic strings as named exports |
| CREATE | `src/config-validator.js` | Validate config shape at startup |
| CREATE | `src/retry.js` | Exponential backoff wrapper for async fns |
| CREATE | `src/lock.js` | File-based concurrency lock |
| CREATE | `tests/config-validator.test.js` | Unit tests |
| CREATE | `tests/retry.test.js` | Unit tests |
| CREATE | `tests/filter.test.js` | Unit tests |
| MODIFY | `src/filter.js` | Remove dead `filterPullRequests` export |
| MODIFY | `src/github.js` | Remove 4 dead exports |
| MODIFY | `src/github-prs.js` | Accept `octokit` param; use constants; retry wrapper; fix PR body wording |
| MODIFY | `src/git-local.js` | Make `readLocalPRs` async; parallel branch-author checks |
| MODIFY | `src/sync.js` | Single octokit; constants; `--force-with-lease`; split into `syncCommitRecords` / `syncPrRecords` sub-fns; call validator + lock |
| MODIFY | `package.json` | Add `jest` dev dependency; add `test` script |

---

## Task 1: Delete dead code + setup Jest

**Files:**
- Delete: `src/bitbucket.js`
- Modify: `src/filter.js`
- Modify: `src/github.js`
- Modify: `package.json`

- [ ] **Step 1: Delete `bitbucket.js`**

```bash
rm /opt/lampp/htdocs/enginepro/.claude/syncPro/src/bitbucket.js
```

- [ ] **Step 2: Remove dead export from `filter.js`**

Replace the entire file with:

```js
function filterCommits(commits, authorName) {
  const lower = authorName.toLowerCase();
  return commits.filter(c => c.authorName.toLowerCase().includes(lower));
}

module.exports = { filterCommits };
```

- [ ] **Step 3: Remove dead exports from `github.js`**

Replace the entire file with:

```js
const { Octokit } = require('@octokit/rest');

function createClient() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN env var is required');
  return new Octokit({ auth: token });
}

async function resolveGithubNoReplyEmail(octokit) {
  const { data: user } = await octokit.rest.users.getAuthenticated();
  return `${user.id}+${user.login}@users.noreply.github.com`;
}

module.exports = { createClient, resolveGithubNoReplyEmail };
```

- [ ] **Step 4: Add Jest to package.json**

Replace `package.json` with:

```json
{
  "name": "enginepro-commits-sync",
  "version": "1.0.0",
  "description": "Sync commit/PR metadata from source repo to target repo",
  "main": "index.js",
  "scripts": {
    "start": "node index.js",
    "test": "jest"
  },
  "dependencies": {
    "@octokit/rest": "^20.0.0",
    "dotenv": "^16.0.0"
  },
  "devDependencies": {
    "jest": "^29.0.0"
  }
}
```

- [ ] **Step 5: Install deps**

```bash
cd /opt/lampp/htdocs/enginepro/.claude/syncPro && npm install
```

Expected: `jest` appears under `node_modules/.bin/jest`.

- [ ] **Step 6: Commit**

```bash
git add src/filter.js src/github.js package.json package-lock.json
git rm src/bitbucket.js
git commit -m "chore: remove dead code and add Jest"
```

---

## Task 2: Constants file

**Files:**
- Create: `src/constants.js`

- [ ] **Step 1: Create `src/constants.js`**

```js
const PR_STATUS = {
  MERGED: 'merged',
  CLOSED: 'closed',
};

const MERGE_METHOD = 'squash';

const RECORDS = {
  COMMITS_DIR: 'records/commits',
  PRS_DIR: 'records/prs',
  INDEX_FILE: 'records/index.json',
};

const BRANCH_PREFIX = 'sync/pr-';

const PR_THREADS_DIR = 'pr-threads';

module.exports = { PR_STATUS, MERGE_METHOD, RECORDS, BRANCH_PREFIX, PR_THREADS_DIR };
```

- [ ] **Step 2: Commit**

```bash
git add src/constants.js
git commit -m "chore: extract magic strings to constants"
```

---

## Task 3: Config validator

**Files:**
- Create: `src/config-validator.js`
- Create: `tests/config-validator.test.js`

- [ ] **Step 1: Write failing tests**

Create `tests/config-validator.test.js`:

```js
const { validateConfig } = require('../src/config-validator');

const validConfig = {
  source: { repoPath: '/some/path' },
  target: { owner: 'alice', repo: 'my-repo' },
  filter: { commitAuthorName: 'Alice' },
  githubIdentity: { name: 'Alice Smith', email: '' },
};

test('accepts a valid config', () => {
  expect(() => validateConfig(validConfig)).not.toThrow();
});

test('throws when source.repoPath is missing', () => {
  const cfg = { ...validConfig, source: {} };
  expect(() => validateConfig(cfg)).toThrow('source.repoPath');
});

test('throws when target.owner is missing', () => {
  const cfg = { ...validConfig, target: { repo: 'x' } };
  expect(() => validateConfig(cfg)).toThrow('target.owner');
});

test('throws when target.repo is missing', () => {
  const cfg = { ...validConfig, target: { owner: 'x' } };
  expect(() => validateConfig(cfg)).toThrow('target.repo');
});

test('throws when filter.commitAuthorName is missing', () => {
  const cfg = { ...validConfig, filter: {} };
  expect(() => validateConfig(cfg)).toThrow('filter.commitAuthorName');
});

test('throws when githubIdentity.name is missing', () => {
  const cfg = { ...validConfig, githubIdentity: { email: '' } };
  expect(() => validateConfig(cfg)).toThrow('githubIdentity.name');
});
```

- [ ] **Step 2: Run tests — expect FAIL**

```bash
cd /opt/lampp/htdocs/enginepro/.claude/syncPro && npx jest tests/config-validator.test.js
```

Expected: `Cannot find module '../src/config-validator'`

- [ ] **Step 3: Create `src/config-validator.js`**

```js
function validateConfig(config) {
  const required = [
    ['source.repoPath',           config?.source?.repoPath],
    ['target.owner',              config?.target?.owner],
    ['target.repo',               config?.target?.repo],
    ['filter.commitAuthorName',   config?.filter?.commitAuthorName],
    ['githubIdentity.name',       config?.githubIdentity?.name],
  ];

  for (const [key, value] of required) {
    if (!value) throw new Error(`config.json is missing required field: ${key}`);
  }
}

module.exports = { validateConfig };
```

- [ ] **Step 4: Run tests — expect PASS**

```bash
npx jest tests/config-validator.test.js
```

Expected: 6 tests pass.

- [ ] **Step 5: Wire into `sync.js`**

Add at the top of `sync.js` imports:

```js
const { validateConfig } = require('./config-validator');
```

Add as the **first line** inside `async function sync(config, options = {})`:

```js
validateConfig(config);
```

- [ ] **Step 6: Commit**

```bash
git add src/config-validator.js tests/config-validator.test.js src/sync.js
git commit -m "feat: validate config at startup"
```

---

## Task 4: Retry wrapper

**Files:**
- Create: `src/retry.js`
- Create: `tests/retry.test.js`

- [ ] **Step 1: Write failing tests**

Create `tests/retry.test.js`:

```js
const { withRetry } = require('../src/retry');

test('resolves immediately on first success', async () => {
  const fn = jest.fn().mockResolvedValue('ok');
  const result = await withRetry(fn);
  expect(result).toBe('ok');
  expect(fn).toHaveBeenCalledTimes(1);
});

test('retries on failure and resolves on second attempt', async () => {
  const fn = jest.fn()
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValue('ok');
  const result = await withRetry(fn, { retries: 2, baseDelayMs: 0 });
  expect(result).toBe('ok');
  expect(fn).toHaveBeenCalledTimes(2);
});

test('throws after exhausting all retries', async () => {
  const fn = jest.fn().mockRejectedValue(new Error('permanent'));
  await expect(withRetry(fn, { retries: 2, baseDelayMs: 0 })).rejects.toThrow('permanent');
  expect(fn).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
});

test('does not retry on 4xx errors', async () => {
  const err = Object.assign(new Error('bad request'), { status: 422 });
  const fn = jest.fn().mockRejectedValue(err);
  await expect(withRetry(fn, { retries: 3, baseDelayMs: 0 })).rejects.toThrow('bad request');
  expect(fn).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run tests — expect FAIL**

```bash
npx jest tests/retry.test.js
```

Expected: `Cannot find module '../src/retry'`

- [ ] **Step 3: Create `src/retry.js`**

```js
async function withRetry(fn, { retries = 3, baseDelayMs = 500 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      // Do not retry client errors (4xx) — they won't resolve by retrying
      if (err.status && err.status >= 400 && err.status < 500) throw err;
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, baseDelayMs * 2 ** attempt));
      }
    }
  }
  throw lastError;
}

module.exports = { withRetry };
```

- [ ] **Step 4: Run tests — expect PASS**

```bash
npx jest tests/retry.test.js
```

Expected: 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/retry.js tests/retry.test.js
git commit -m "feat: add exponential backoff retry wrapper"
```

---

## Task 5: Concurrency lock

**Files:**
- Create: `src/lock.js`

- [ ] **Step 1: Create `src/lock.js`**

```js
const fs = require('fs');
const path = require('path');

const LOCK_FILE = path.join(__dirname, '..', '.sync.lock');

function acquireLock() {
  if (fs.existsSync(LOCK_FILE)) {
    const pid = fs.readFileSync(LOCK_FILE, 'utf8').trim();
    throw new Error(
      `Another sync is already running (PID ${pid}). If this is stale, delete .sync.lock and retry.`
    );
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
}

function releaseLock() {
  if (fs.existsSync(LOCK_FILE)) {
    fs.unlinkSync(LOCK_FILE);
  }
}

module.exports = { acquireLock, releaseLock };
```

- [ ] **Step 2: Wire into `index.js`**

Replace `index.js` with:

```js
require('dotenv').config();

const { sync } = require('./src/sync');
const { acquireLock, releaseLock } = require('./src/lock');
const config = require('./config.json');

const args = process.argv.slice(2);
const infoMode = args.includes('-i');
const options = {
  withoutCommit: infoMode || args.includes('--without-commit'),
  withoutPr: infoMode || args.includes('--without-pr'),
};

if (infoMode) {
  console.log('Info mode (-i): scanning only — no commits will be pushed and no PRs will be created.\n');
}

acquireLock();

sync(config, options)
  .then(() => releaseLock())
  .catch(err => {
    releaseLock();
    console.error('Sync failed:', err.message);
    process.exit(1);
  });
```

- [ ] **Step 3: Add `.sync.lock` to `.gitignore`**

Append to `.gitignore`:

```
.sync.lock
```

- [ ] **Step 4: Commit**

```bash
git add src/lock.js index.js .gitignore
git commit -m "feat: add concurrency lockfile to prevent overlapping runs"
```

---

## Task 6: Fix N+1 in `readLocalPRs`

**Files:**
- Modify: `src/git-local.js`

The current code calls `spawnSync` once per merge commit to check branch authors. Fix: collect all merge commit candidates first, then check all branch authors in parallel using `execFile` (async).

- [ ] **Step 1: Write failing test**

Create `tests/filter.test.js`:

```js
const { filterCommits } = require('../src/filter');

test('returns commits matching author name (case-insensitive)', () => {
  const commits = [
    { authorName: 'Alice Smith', sha: 'aaa' },
    { authorName: 'Bob Jones',   sha: 'bbb' },
    { authorName: 'alice',       sha: 'ccc' },
  ];
  expect(filterCommits(commits, 'alice').map(c => c.sha)).toEqual(['aaa', 'ccc']);
});

test('returns empty array when no match', () => {
  const commits = [{ authorName: 'Bob', sha: 'bbb' }];
  expect(filterCommits(commits, 'Alice')).toEqual([]);
});
```

- [ ] **Step 2: Run tests — expect PASS (they test existing code)**

```bash
npx jest tests/filter.test.js
```

Expected: 2 tests pass.

- [ ] **Step 3: Rewrite `readLocalPRs` as async with parallel author checks**

Replace `readLocalPRs` in `src/git-local.js` with:

```js
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

async function readLocalPRs(repoPath, branchAuthorName) {
  const delimiter = '\x1f';
  const format = ['%H', '%aI', '%s', '%b'].join(delimiter);

  const result = spawnSync(
    'git',
    ['log', '--merges', `--format=${format}\x1e`],
    { cwd: repoPath, maxBuffer: 50 * 1024 * 1024, encoding: 'utf8' }
  );

  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git log --merges failed: ${result.stderr}`);

  const authorLower = branchAuthorName.toLowerCase();

  const candidates = result.stdout
    .split('\x1e')
    .map(e => e.trim())
    .filter(Boolean)
    .flatMap(entry => {
      const [sha, date, subject, ...bodyParts] = entry.split(delimiter);
      const subjectClean = subject.trim();
      const prMatch = subjectClean.match(/pull request #(\d+)/i);
      if (!prMatch) return [];

      const number = parseInt(prMatch[1], 10);
      const body = bodyParts.join('\n').trim();
      const bodyLines = body.split('\n');
      const approvedIdx = bodyLines.findIndex(l => l.startsWith('Approved-by:'));
      const relevantLines = approvedIdx >= 0 ? bodyLines.slice(0, approvedIdx) : bodyLines;
      const title = relevantLines[0]?.trim() || subjectClean;
      const description = relevantLines.slice(1).join('\n').trim();

      return [{ number, title, description, date: date.trim(), sha: sha.trim() }];
    });

  // Check all branch authors in parallel instead of one spawnSync per PR
  const results = await Promise.all(
    candidates.map(async candidate => {
      const { stdout } = await execFileAsync(
        'git',
        ['log', `${candidate.sha}^1..${candidate.sha}^2`, '--format=%an'],
        { cwd: repoPath }
      );
      return stdout.toLowerCase().includes(authorLower) ? candidate : null;
    })
  );

  return results
    .filter(Boolean)
    .map(({ number, title, description, date, sha }) => ({
      number, title, description,
      date, mergeSha: sha, status: 'merged',
    }));
}
```

Note: `spawnSync` and `execFile`/`promisify` must both be imported at the top of the file. The full import block at the top of `git-local.js` should be:

```js
const { spawnSync, execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
```

- [ ] **Step 4: Update caller in `sync.js`**

`readLocalPRs` is now async. Find this line in `sync.js`:

```js
const myPRs = readLocalPRs(source.repoPath, filter.commitAuthorName);
```

Replace with:

```js
const myPRs = await readLocalPRs(source.repoPath, filter.commitAuthorName);
```

- [ ] **Step 5: Commit**

```bash
git add src/git-local.js src/sync.js tests/filter.test.js
git commit -m "perf: parallelize branch-author checks in readLocalPRs (fixes N+1)"
```

---

## Task 7: Single Octokit instance + PR body wording fix

**Files:**
- Modify: `src/github-prs.js`
- Modify: `src/sync.js`

Currently `createClient()` is called twice (once in `sync.js` for email resolution, once inside `syncPRsToGithub`). Fix: create it once in `sync()` and pass it through.

- [ ] **Step 1: Update `syncPRsToGithub` to accept `octokit` as first parameter**

In `src/github-prs.js`, change the signature and remove the internal `createClient()` call:

```js
const { withRetry } = require('./retry');
const { PR_STATUS, MERGE_METHOD, BRANCH_PREFIX, PR_THREADS_DIR } = require('./constants');

async function fetchExistingPRBranches(octokit, owner, repo) {
  const existing = new Set();
  for await (const res of octokit.paginate.iterator(
    octokit.rest.git.listMatchingRefs,
    { owner, repo, ref: `heads/${BRANCH_PREFIX}` }
  )) {
    for (const ref of res.data) {
      existing.add(ref.ref);
    }
  }
  return existing;
}

async function createGithubPR(octokit, owner, repo, pr, mainSha) {
  const branchName = `${BRANCH_PREFIX}${pr.number}`;
  const branchRef  = `refs/heads/${branchName}`;

  await withRetry(() => octokit.rest.git.createRef({ owner, repo, ref: branchRef, sha: mainSha }));

  const fileBody = [`# ${pr.title}`, '', pr.description || ''].join('\n').trim();

  await withRetry(() => octokit.rest.repos.createOrUpdateFileContents({
    owner,
    repo,
    path: `${PR_THREADS_DIR}/${pr.number}.md`,
    message: `PR #${pr.number}: ${pr.title}`,
    content: Buffer.from(fileBody).toString('base64'),
    branch: branchName,
  }));

  const statusNote = pr.status === PR_STATUS.MERGED
    ? `originally merged ${pr.date.slice(0, 10)}`
    : `originally closed ${pr.date.slice(0, 10)}`;

  const { data: ghPR } = await withRetry(() => octokit.rest.pulls.create({
    owner,
    repo,
    title: `PR #${pr.number}: ${pr.title}`,
    body: pr.description
      ? `${pr.description}\n\n---\n*Synced from internal repository — ${statusNote}*`
      : `*Synced from internal repository — ${statusNote}*`,
    head: branchName,
    base: 'main',
  }));

  if (pr.status === PR_STATUS.MERGED) {
    await withRetry(() => octokit.rest.pulls.merge({
      owner,
      repo,
      pull_number: ghPR.number,
      merge_method: MERGE_METHOD,
    }));
    const { data: updatedRef } = await octokit.rest.git.getRef({ owner, repo, ref: 'heads/main' });
    return updatedRef.object.sha;
  } else {
    await withRetry(() => octokit.rest.pulls.update({
      owner,
      repo,
      pull_number: ghPR.number,
      state: PR_STATUS.CLOSED,
    }));
    return mainSha;
  }
}

async function syncPRsToGithub(octokit, config, prs) {
  const { owner, repo } = config.target;

  const { data: mainRef } = await octokit.rest.git.getRef({ owner, repo, ref: 'heads/main' });
  const existingBranches = await fetchExistingPRBranches(octokit, owner, repo);

  const pending = prs.filter(pr => !existingBranches.has(`refs/heads/${BRANCH_PREFIX}${pr.number}`));
  console.log(`  ${prs.length} PRs total — ${pending.length} need GitHub PRs created`);

  let created = 0;
  let currentMainSha = mainRef.object.sha;
  for (const pr of pending) {
    try {
      currentMainSha = await createGithubPR(octokit, owner, repo, pr, currentMainSha);
      created++;
      const statusLabel = pr.status === PR_STATUS.MERGED ? 'merged' : 'closed';
      console.log(`  + GitHub PR #${pr.number} [${statusLabel}]: ${pr.title.slice(0, 70)}`);
    } catch (err) {
      console.error(`  ! Failed PR #${pr.number}: ${err.message}`);
    }
  }

  return created;
}

module.exports = { syncPRsToGithub };
```

- [ ] **Step 2: Update the `syncPRsToGithub` call in `sync.js`**

Find:

```js
ghPRsCreated = await syncPRsToGithub(config, myPRs);
```

Replace with:

```js
ghPRsCreated = await syncPRsToGithub(octokit, config, myPRs);
```

The `octokit` variable already exists in `sync()` from the email-resolution step (see Task 8 below — the refactor ensures it's always created once at the top of `sync()`).

- [ ] **Step 3: Commit**

```bash
git add src/github-prs.js src/sync.js
git commit -m "refactor: single octokit instance, retry on API calls, fix PR body wording"
```

---

## Task 8: Split `sync()` + `--force-with-lease` + wire constants

**Files:**
- Modify: `src/sync.js`

This is the final step. Replace the body of `sync.js` so `sync()` becomes a thin orchestrator. Extract `syncCommitRecords()` and `syncPrRecords()` as named top-level functions. Wire `RECORDS` constants. Fix `--force` → `--force-with-lease`.

- [ ] **Step 1: Replace `src/sync.js` with the refactored version**

```js
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { filterCommits } = require('./filter');
const { readLocalCommits, readLocalPRs } = require('./git-local');
const { syncPRsToGithub } = require('./github-prs');
const { createClient, resolveGithubNoReplyEmail } = require('./github');
const { validateConfig } = require('./config-validator');
const { RECORDS } = require('./constants');

const TARGET_CLONE_DIR = path.join(__dirname, '..', 'target-repo');

function git(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd || TARGET_CLONE_DIR,
    encoding: 'utf8',
    env: { ...process.env, ...options.env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args[0]} failed:\n${result.stderr}`);
  return result.stdout.trim();
}

function cloneOrUpdate(targetUrl) {
  if (fs.existsSync(path.join(TARGET_CLONE_DIR, '.git'))) {
    console.log('Updating target repo...');
    const branches = spawnSync('git', ['branch', '-r'], { cwd: TARGET_CLONE_DIR, encoding: 'utf8' });
    if ((branches.stdout || '').includes('origin/main')) {
      git(['fetch', 'origin']);
      git(['checkout', 'main']);
      git(['reset', '--hard', 'origin/main']);
    }
  } else {
    console.log('Cloning target repo...');
    const result = spawnSync('git', ['clone', '--branch', 'main', targetUrl, TARGET_CLONE_DIR], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const fallback = spawnSync('git', ['clone', targetUrl, TARGET_CLONE_DIR], { encoding: 'utf8' });
      if (fallback.error) throw fallback.error;
      if (fallback.status !== 0) throw new Error(`git clone failed:\n${fallback.stderr}`);
    }
  }
}

function existingShas() {
  const dir = path.join(TARGET_CLONE_DIR, RECORDS.COMMITS_DIR);
  if (!fs.existsSync(dir)) return new Set();
  return new Set(fs.readdirSync(dir).map(f => f.replace('.json', '')));
}

function existingPRNumbers() {
  const dir = path.join(TARGET_CLONE_DIR, RECORDS.PRS_DIR);
  if (!fs.existsSync(dir)) return new Set();
  return new Set(fs.readdirSync(dir).map(f => parseInt(f.replace('.json', ''), 10)));
}

function writeRecord(subdir, filename, data) {
  const dir = path.join(TARGET_CLONE_DIR, 'records', subdir.split('/').pop());
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(data, null, 2));
}

function updateIndex(newCommits, newPRs) {
  const indexPath = path.join(TARGET_CLONE_DIR, RECORDS.INDEX_FILE);
  let index = { commits: [], prs: [], lastSync: null };
  if (fs.existsSync(indexPath)) {
    index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  }

  const existingShaSet = new Set(index.commits.map(c => c.sha));
  for (const c of newCommits) {
    if (!existingShaSet.has(c.sha)) {
      index.commits.push({ sha: c.sha, date: c.date, message: c.message.split('\n')[0] });
    }
  }

  index.prs = index.prs || [];
  const existingPRSet = new Set(index.prs.map(p => p.number));
  for (const pr of newPRs) {
    if (!existingPRSet.has(pr.number)) {
      index.prs.push({ number: pr.number, title: pr.title, date: pr.date });
    }
  }

  index.lastSync = new Date().toISOString();
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
}

function gitCommit(message, date, ghName, ghEmail) {
  git(['commit', '--message', message, '--date', date, '--author', `${ghName} <${ghEmail}>`], {
    env: {
      GIT_COMMITTER_DATE:  date,
      GIT_COMMITTER_NAME:  ghName,
      GIT_COMMITTER_EMAIL: ghEmail,
    },
  });
}

function syncCommitRecords(newCommits, newPRs, ghName, ghEmail) {
  const allItems = [
    ...newCommits.map(c  => ({ type: 'commit', date: c.date,  data: c })),
    ...newPRs.map(pr     => ({ type: 'pr',     date: pr.date, data: pr })),
  ].sort((a, b) => new Date(a.date) - new Date(b.date));

  for (const item of allItems) {
    if (item.type === 'commit') {
      const c = item.data;
      writeRecord(RECORDS.COMMITS_DIR, `${c.sha}.json`, c);
      git(['add', `${RECORDS.COMMITS_DIR}/${c.sha}.json`]);
      gitCommit(c.message, c.date, ghName, ghEmail);
      console.log(`  commit ${c.sha.slice(0, 7)} [${c.date.slice(0, 10)}] ${c.message.split('\n')[0].slice(0, 70)}`);
    } else {
      const pr = item.data;
      writeRecord(RECORDS.PRS_DIR, `${pr.number}.json`, pr);
      git(['add', `${RECORDS.PRS_DIR}/${pr.number}.json`]);
      gitCommit(`PR #${pr.number}: ${pr.title}`, pr.date, ghName, ghEmail);
      console.log(`  PR    #${pr.number}        [${pr.date.slice(0, 10)}] ${pr.title.slice(0, 70)}`);
    }
  }

  updateIndex(newCommits, newPRs);
  git(['add', RECORDS.INDEX_FILE]);
  gitCommit(
    `sync: update index (+${newCommits.length} commits, +${newPRs.length} PRs)`,
    new Date().toISOString(),
    ghName,
    ghEmail
  );

  console.log('\nPushing to GitHub...');
  git(['push', '--force-with-lease', 'origin', 'HEAD:main']);
}

async function syncPrRecords(octokit, config, myPRs) {
  console.log('\nCreating GitHub Pull Requests...');
  return syncPRsToGithub(octokit, config, myPRs);
}

async function sync(config, options = {}) {
  validateConfig(config);

  const { withoutCommit = false, withoutPr = false } = options;
  const { source, target, filter, githubIdentity } = config;

  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN env var is required');

  const octokit = createClient();
  const ghName  = githubIdentity.name;

  let ghEmail = githubIdentity.email || process.env.GITHUB_NOREPLY_EMAIL;
  if (!ghEmail) {
    console.log('Resolving GitHub no-reply email from API...');
    ghEmail = await resolveGithubNoReplyEmail(octokit);
    console.log(`  Resolved: ${ghEmail}`);
    const configPath = path.join(__dirname, '..', 'config.json');
    const updatedConfig = { ...config, githubIdentity: { ...githubIdentity, email: ghEmail } };
    fs.writeFileSync(configPath, JSON.stringify(updatedConfig, null, 2) + '\n');
    console.log('  Saved to config.json — will not fetch again.\n');
  }

  cloneOrUpdate(`https://${process.env.GITHUB_TOKEN}@github.com/${target.owner}/${target.repo}.git`);

  console.log(`\nReading commits from local repo: ${source.repoPath}`);
  const allCommits  = readLocalCommits(source.repoPath);
  const myCommits   = filterCommits(allCommits, filter.commitAuthorName);
  const newCommits  = myCommits
    .filter(c => !existingShas().has(c.sha))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  console.log(`  ${myCommits.length} / ${allCommits.length} commits by "${filter.commitAuthorName}" — ${newCommits.length} new`);

  console.log('\nReading PRs from local repo...');
  const myPRs  = await readLocalPRs(source.repoPath, filter.commitAuthorName);
  const newPRs = myPRs
    .filter(pr => !existingPRNumbers().has(pr.number))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  console.log(`  ${myPRs.length} PRs by "${filter.commitAuthorName}" — ${newPRs.length} new`);

  console.log('');

  if (withoutCommit) {
    console.log('Skipping commit/push step (--without-commit).');
  } else if (newCommits.length > 0 || newPRs.length > 0) {
    syncCommitRecords(newCommits, newPRs, ghName, ghEmail);
  } else {
    console.log('No new git records to commit.');
  }

  let ghPRsCreated = 0;
  if (withoutPr) {
    console.log('\nSkipping GitHub PR creation (--without-pr).');
  } else {
    ghPRsCreated = await syncPrRecords(octokit, config, myPRs);
  }

  console.log(`\nDone. Synced ${newCommits.length} commit(s), ${newPRs.length} PR record(s), ${ghPRsCreated} GitHub PR(s) created.`);
}

module.exports = { sync };
```

- [ ] **Step 2: Run the full test suite to confirm nothing broke**

```bash
cd /opt/lampp/htdocs/enginepro/.claude/syncPro && npx jest
```

Expected: all tests pass (config-validator, retry, filter).

- [ ] **Step 3: Commit**

```bash
git add src/sync.js
git commit -m "refactor: split sync() into sub-functions, --force-with-lease, wire constants"
```

- [ ] **Step 4: Push**

```bash
git push origin master
```

---

## Self-Review

| Requirement | Covered by |
|---|---|
| Delete dead code (bitbucket.js, dead exports, filterPullRequests) | Task 1 |
| `--force` → `--force-with-lease` | Task 8 |
| Fix N+1 in readLocalPRs | Task 6 |
| Single octokit instance | Task 7 |
| Config validation at startup | Task 3 |
| Concurrency lockfile | Task 5 |
| API retry wrapper | Task 4 (created) + Task 7 (applied) |
| Split sync() into sub-functions | Task 8 |
| Extract magic string constants | Task 2 (created) + Task 7/8 (applied) |
| Fix PR body wording (merged vs closed) | Task 7 |
| Unit tests for new pure modules | Tasks 3, 4, 6 |
