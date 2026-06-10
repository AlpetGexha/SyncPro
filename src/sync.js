const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { filterCommits } = require('./filter');
const { readLocalCommits, readLocalPRs } = require('./git-local');
const { syncPRsToGithub } = require('./github-prs');
const { createClient, resolveGithubNoReplyEmail } = require('./github');
const { validateConfig } = require('./config-validator');

const TARGET_CLONE_DIR = path.join(__dirname, '..', 'target-repo');

function git(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd || TARGET_CLONE_DIR,
    encoding: 'utf8',
    env: { ...process.env, ...options.env },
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
    // Ensure we are on main and up to date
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
      // main may not exist yet — clone default branch
      const fallback = spawnSync('git', ['clone', targetUrl, TARGET_CLONE_DIR], { encoding: 'utf8' });
      if (fallback.error) throw fallback.error;
      if (fallback.status !== 0) throw new Error(`git clone failed:\n${fallback.stderr}`);
    }
  }
}

function existingShas() {
  const dir = path.join(TARGET_CLONE_DIR, 'records', 'commits');
  if (!fs.existsSync(dir)) return new Set();
  return new Set(fs.readdirSync(dir).map(f => f.replace('.json', '')));
}

function existingPRNumbers() {
  const dir = path.join(TARGET_CLONE_DIR, 'records', 'prs');
  if (!fs.existsSync(dir)) return new Set();
  return new Set(fs.readdirSync(dir).map(f => parseInt(f.replace('.json', ''), 10)));
}

function writeRecord(subdir, filename, data) {
  const dir = path.join(TARGET_CLONE_DIR, 'records', subdir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(data, null, 2));
}

function updateIndex(newCommits, newPRs) {
  const indexPath = path.join(TARGET_CLONE_DIR, 'records', 'index.json');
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

  cloneOrUpdate(`https://${token}@github.com/${target.owner}/${target.repo}.git`);

  // ── Commits ──────────────────────────────────────────────────────────────
  console.log(`\nReading commits from local repo: ${source.repoPath}`);
  const allCommits = readLocalCommits(source.repoPath);
  const myCommits = filterCommits(allCommits, filter.commitAuthorName);
  const alreadySyncedShas = existingShas();
  const newCommits = myCommits
    .filter(c => !alreadySyncedShas.has(c.sha))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  console.log(`  ${myCommits.length} / ${allCommits.length} commits by "${filter.commitAuthorName}" — ${newCommits.length} new`);

  // ── PRs ───────────────────────────────────────────────────────────────────
  console.log(`\nReading PRs from local repo...`);
  const myPRs = await readLocalPRs(source.repoPath, filter.commitAuthorName);
  const alreadySyncedPRs = existingPRNumbers();
  const newPRs = myPRs
    .filter(pr => !alreadySyncedPRs.has(pr.number))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  console.log(`  ${myPRs.length} PRs by "${filter.commitAuthorName}" — ${newPRs.length} new`);

  const hasGitWork = newCommits.length > 0 || newPRs.length > 0;

  // ── Interleave commits + PRs in chronological order ───────────────────────
  if (withoutCommit) {
    console.log('Skipping commit/push step (--without-commit).');
  } else {
    if (!hasGitWork) {
      console.log('No new git records to commit.');
    }

    const allItems = [
      ...newCommits.map(c => ({ type: 'commit', date: c.date, data: c })),
      ...newPRs.map(pr => ({ type: 'pr', date: pr.date, data: pr })),
    ].sort((a, b) => new Date(a.date) - new Date(b.date));

    console.log('');
    for (const item of allItems) {
      if (item.type === 'commit') {
        const c = item.data;
        writeRecord('commits', `${c.sha}.json`, c);
        git(['add', `records/commits/${c.sha}.json`]);
        gitCommit(c.message, c.date, ghName, ghEmail);
        console.log(`  commit ${c.sha.slice(0, 7)} [${c.date.slice(0, 10)}] ${c.message.split('\n')[0].slice(0, 70)}`);
      } else {
        const pr = item.data;
        writeRecord('prs', `${pr.number}.json`, pr);
        git(['add', `records/prs/${pr.number}.json`]);
        gitCommit(`PR #${pr.number}: ${pr.title}`, pr.date, ghName, ghEmail);
        console.log(`  PR    #${pr.number}        [${pr.date.slice(0, 10)}] ${pr.title.slice(0, 70)}`);
      }
    }

    if (hasGitWork) {
      // ── Update index ──────────────────────────────────────────────────────
      updateIndex(newCommits, newPRs);
      git(['add', 'records/index.json']);
      gitCommit(
        `sync: update index (+${newCommits.length} commits, +${newPRs.length} PRs)`,
        new Date().toISOString(),
        ghName,
        ghEmail
      );

      // ── Push main ────────────────────────────────────────────────────────
      console.log('\nPushing to GitHub...');
      git(['push', '--force', 'origin', 'HEAD:main']);
    }
  }

  // ── Create real GitHub Pull Requests ──────────────────────────────────────
  let ghPRsCreated = 0;
  if (withoutPr) {
    console.log('\nSkipping GitHub PR creation (--without-pr).');
  } else {
    console.log('\nCreating GitHub Pull Requests...');
    ghPRsCreated = await syncPRsToGithub(octokit, config, myPRs);
  }

  console.log(`\nDone. Synced ${newCommits.length} commit(s), ${newPRs.length} PR record(s), ${ghPRsCreated} GitHub PR(s) created.`);
}

module.exports = { sync };
