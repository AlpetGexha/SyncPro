const { createClient } = require('./github');

/**
 * Returns the set of PR branch names already on the remote
 * (e.g. "sync/pr-37" → already created).
 */
async function fetchExistingPRBranches(octokit, owner, repo) {
  const existing = new Set();
  for await (const res of octokit.paginate.iterator(
    octokit.rest.git.listMatchingRefs,
    { owner, repo, ref: 'heads/sync/pr-' }
  )) {
    for (const ref of res.data) {
      existing.add(ref.ref); // e.g. "refs/heads/sync/pr-37"
    }
  }
  return existing;
}

/**
 * Create a real GitHub Pull Request for a single PR record.
 *  - Creates branch  sync/pr-{number}  off main
 *  - Adds a markdown description file on that branch
 *  - Opens the PR with the original title + body
 *  - Closes it immediately (it was already merged in the source)
 */
async function createGithubPR(octokit, owner, repo, pr, mainSha) {
  const branchName = `sync/pr-${pr.number}`;
  const branchRef  = `refs/heads/${branchName}`;

  // 1. Create branch off current main
  await octokit.rest.git.createRef({ owner, repo, ref: branchRef, sha: mainSha });

  // 2. Add a file on the branch so the PR has a diff
  const body = [
    `# ${pr.title}`,
    '',
    pr.description || '',
  ].join('\n').trim();

  await octokit.rest.repos.createOrUpdateFileContents({
    owner,
    repo,
    path: `pr-threads/${pr.number}.md`,
    message: `PR #${pr.number}: ${pr.title}`,
    content: Buffer.from(body).toString('base64'),
    branch: branchName,
  });

  // 3. Open the GitHub PR
  const { data: ghPR } = await octokit.rest.pulls.create({
    owner,
    repo,
    title: `PR #${pr.number}: ${pr.title}`,
    body: pr.description
      ? `${pr.description}\n\n---\n*Synced from internal repository — originally merged ${pr.date.slice(0, 10)}*`
      : `*Synced from internal repository — originally merged ${pr.date.slice(0, 10)}*`,
    head: branchName,
    base: 'main',
  });

  // 4. Close it (was already merged in source)
  await octokit.rest.pulls.update({
    owner,
    repo,
    pull_number: ghPR.number,
    state: 'closed',
  });
}

async function syncPRsToGithub(config, prs) {
  const octokit = createClient();
  const { owner, repo } = config.target;

  // Get current main SHA once
  const { data: mainRef } = await octokit.rest.git.getRef({ owner, repo, ref: 'heads/main' });
  const mainSha = mainRef.object.sha;

  // Find already-created PR branches
  const existingBranches = await fetchExistingPRBranches(octokit, owner, repo);

  const pending = prs.filter(pr => !existingBranches.has(`refs/heads/sync/pr-${pr.number}`));
  console.log(`  ${prs.length} PRs total — ${pending.length} need GitHub PRs created`);

  let created = 0;
  for (const pr of pending) {
    try {
      await createGithubPR(octokit, owner, repo, pr, mainSha);
      created++;
      console.log(`  + GitHub PR #${pr.number}: ${pr.title.slice(0, 70)}`);
    } catch (err) {
      console.error(`  ! Failed PR #${pr.number}: ${err.message}`);
    }
  }

  return created;
}

module.exports = { syncPRsToGithub };
