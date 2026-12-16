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

/**
 * Authentication for every network git call, without the token ever touching
 * disk or a command line.
 *
 * The remote URL used to carry the token (`https://<token>@github.com/...`),
 * which git then wrote into target-repo/.git/config and echoed back in plain
 * text on any fetch failure — which is how live tokens ended up in logs/.
 *
 * The empty helper first resets any system or global helper so nothing else
 * answers. The second is expanded by the shell git spawns, so the process
 * table shows the literal string `$GITHUB_TOKEN`, never its value.
 */
const CREDENTIAL_ARGS = [
  '-c', 'credential.helper=',
  '-c', 'credential.helper=!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f',
];

function git(args, options = {}) {
  const result = spawnSync('git', [...CREDENTIAL_ARGS, ...args], {
    cwd: options.cwd || TARGET_CLONE_DIR,
    encoding: 'utf8',
    // Fail fast on a bad token instead of blocking on an invisible prompt.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function cloneOrUpdate(targetUrl) {
  if (fs.existsSync(path.join(TARGET_CLONE_DIR, '.git'))) {
    console.log('Updating target repo...');
    // Rewrites any tokenised URL an older version of this tool left behind.
    git(['remote', 'set-url', 'origin', targetUrl]);
    // Ensure we are on main and up to date
    const branches = spawnSync('git', ['branch', '-r'], { cwd: TARGET_CLONE_DIR, encoding: 'utf8' });
    if ((branches.stdout || '').includes('origin/main')) {
      git(['fetch', 'origin']);
      git(['checkout', 'main']);
      git(['reset', '--hard', 'origin/main']);
    }
  } else {
    console.log('Cloning target repo...');
    const cloneEnv = { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } };
    const result = spawnSync('git', [...CREDENTIAL_ARGS, 'clone', '--branch', 'main', targetUrl, TARGET_CLONE_DIR], cloneEnv);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      // main may not exist yet — clone default branch
      const fallback = spawnSync('git', [...CREDENTIAL_ARGS, 'clone', targetUrl, TARGET_CLONE_DIR], cloneEnv);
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
  const dir = path.join(TARGET_CLONE_DIR, subdir);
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

  console.log('');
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

/**
 * Bring target-repo/ up to what GitHub now holds.
 *
 * The PR step writes pr-threads/<n>.md files and sync/pr-<n> branches on GitHub
 * only, so they stay invisible here until the next run fetches. The console
 * reads this clone, so without this every PR just merged looks stuck. A failure
 * here is only a warning: the run's work has already reached GitHub.
 */
function refreshMirror() {
  try {
    git(['fetch', 'origin']);
    git(['reset', '--hard', 'origin/main']);
  } catch (err) {
    console.warn(`  ! Could not refresh target-repo after the PR step: ${err.message.split('\n')[0]}`);
  }
}

async function syncPrRecords(octokit, config, myPRs) {
  console.log('\nCreating GitHub Pull Requests...');
  return syncPRsToGithub(octokit, config, myPRs);
}

async function sync(config, options = {}) {
  validateConfig(config);
  const { withoutCommit = false, withoutPr = false } = options;
  const { source, target, filter, githubIdentity } = config;
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN env var is required');

  const ghName = githubIdentity.name;
  const octokit = createClient();

  // Resolve no-reply email: config.json → GITHUB_NOREPLY_EMAIL env → API (then save to config.json)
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

  cloneOrUpdate(`https://github.com/${target.owner}/${target.repo}.git`);

  const authorLabel = Array.isArray(filter.commitAuthorName)
    ? filter.commitAuthorName.join('", "')
    : filter.commitAuthorName;

  console.log(`\nReading commits from local repo: ${source.repoPath}`);
  const allCommits = readLocalCommits(source.repoPath);
  const myCommits = filterCommits(allCommits, filter.commitAuthorName);
  const alreadySyncedShas = existingShas();
  const newCommits = myCommits
    .filter(c => !alreadySyncedShas.has(c.sha))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  console.log(`  ${myCommits.length} / ${allCommits.length} commits by "${authorLabel}" — ${newCommits.length} new`);

  console.log(`\nReading PRs from local repo...`);
  const myPRs = await readLocalPRs(source.repoPath, filter.commitAuthorName);
  const alreadySyncedPRs = existingPRNumbers();
  const newPRs = myPRs
    .filter(pr => !alreadySyncedPRs.has(pr.number))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  console.log(`  ${myPRs.length} PRs by "${authorLabel}" — ${newPRs.length} new`);

  if (withoutCommit) {
    console.log('Skipping commit/push step (--without-commit).');
  } else if (newCommits.length > 0 || newPRs.length > 0) {
    syncCommitRecords(newCommits, newPRs, ghName, ghEmail);
  } else {
    console.log('No new git records to commit.');
  }

  let ghPRs = { created: 0, failed: [] };
  if (withoutPr) {
    console.log('\nSkipping GitHub PR creation (--without-pr).');
  } else {
    ghPRs = await syncPrRecords(octokit, config, myPRs);
    refreshMirror();
  }

  console.log(`\nDone. Synced ${newCommits.length} commit(s), ${newPRs.length} PR record(s), ${ghPRs.created} GitHub PR(s) created.`);

  // Exit non-zero so sync.sh logs a failure and cron mails it; the PRs that
  // did go through are already on GitHub.
  if (ghPRs.failed.length) {
    throw new Error(`${ghPRs.failed.length} GitHub PR(s) failed: #${ghPRs.failed.join(', #')}`);
  }
}

module.exports = { sync };
