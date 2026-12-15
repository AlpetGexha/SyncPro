const { withRetry } = require('./retry');
const { PR_STATUS, MERGE_METHOD, BRANCH_PREFIX, PR_THREADS_DIR, PR_BATCH } = require('./constants');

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

/** main's tip, read fresh. Never cache this across pull requests — see below. */
async function readMainSha(octokit, owner, repo) {
  const { data } = await withRetry(() => octokit.rest.git.getRef({ owner, repo, ref: 'heads/main' }));
  return data.object.sha;
}

/**
 * Branch from main, commit the thread file, open the pull request, merge it.
 *
 * The caller reads the base sha fresh for each pull request. It used to be
 * carried across the whole loop in one `currentMainSha`
 * variable that was only updated when a PR merged cleanly — so the first
 * failure froze it, and every later PR was branched from a main that no longer
 * existed. GitHub then answered 409 on the merge, which failed the next one the
 * same way: one stuck PR reliably stuck all of its successors.
 */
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
    // "Base branch was modified" is GitHub still reconciling the merge that
    // landed a moment ago, not a real conflict — its own message asks you to try
    // again. It arrives as 405 ("merge cannot be performed"); 409 is kept for
    // the head-sha variant.
    await withRetry(
      () => octokit.rest.pulls.merge({
        owner,
        repo,
        pull_number: ghPR.number,
        merge_method: MERGE_METHOD,
      }),
      { retryOn: [405, 409] }
    );
  } else {
    await withRetry(() => octokit.rest.pulls.update({
      owner,
      repo,
      pull_number: ghPR.number,
      state: PR_STATUS.CLOSED,
    }));
  }
}

/**
 * Capped and paced to stay under GitHub's secondary rate limits (see
 * PR_BATCH): a PR cut off mid-way leaves a branch with no pull request, which
 * later runs skip, so it is never safe to run into the limit.
 */
async function syncPRsToGithub(
  octokit,
  config,
  prs,
  { maxPerRun = PR_BATCH.MAX_PER_RUN, pauseMs = PR_BATCH.PAUSE_MS } = {}
) {
  const { owner, repo } = config.target;

  const existingBranches = await withRetry(() => fetchExistingPRBranches(octokit, owner, repo));

  const pending = prs.filter(pr => !existingBranches.has(`refs/heads/${BRANCH_PREFIX}${pr.number}`));
  const batch = pending.slice(0, maxPerRun);
  console.log(`  ${prs.length} PRs total — ${pending.length} need GitHub PRs created`);
  if (batch.length < pending.length) {
    console.log(`  Creating ${batch.length} this run; ${pending.length - batch.length} wait for the next run.`);
  }

  let created = 0;
  for (const [i, pr] of batch.entries()) {
    if (i > 0 && pauseMs > 0) await new Promise(r => setTimeout(r, pauseMs));
    // Outside the per-PR catch: when main cannot be read no PR can be created,
    // and the run must fail instead of logging one failure per PR and exiting 0.
    const mainSha = await readMainSha(octokit, owner, repo);
    try {
      await createGithubPR(octokit, owner, repo, pr, mainSha);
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
