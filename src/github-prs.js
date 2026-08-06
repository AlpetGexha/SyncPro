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
    const { data: updatedRef } = await withRetry(() => octokit.rest.git.getRef({ owner, repo, ref: 'heads/main' }));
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

  const { data: mainRef } = await withRetry(() => octokit.rest.git.getRef({ owner, repo, ref: 'heads/main' }));
  const existingBranches = await withRetry(() => fetchExistingPRBranches(octokit, owner, repo));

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
