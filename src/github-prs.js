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

  let ghPR = null;
  try {
    ghPR = await openPullRequest(octokit, owner, repo, pr, branchName);
  } catch (err) {
    // pulls.create can open the pull request and still answer 5xx; its retry
    // then fails with 422 "already exists". Deleting the branch would close
    // that open pull request, so look before removing anything.
    let existing;
    try {
      existing = await findOpenPullRequest(octokit, owner, repo, branchName);
    } catch (lookupErr) {
      console.error(`  ! Kept ${branchName}: could not check it for an open pull request (${lookupErr.message}). Delete it on GitHub if it has none, or PR #${pr.number} is never opened.`);
      throw err;
    }
    if (!existing) {
      // A branch with no pull request is skipped by every later run, so that PR
      // would never be opened. Remove it, and the next run starts it cleanly.
      await withRetry(() => octokit.rest.git.deleteRef({ owner, repo, ref: `heads/${branchName}` })).catch(deleteErr => {
        console.error(`  ! Could not remove ${branchName}; delete it on GitHub or PR #${pr.number} is never opened: ${deleteErr.message}`);
      });
      throw err;
    }
    ghPR = existing;
  }

  // From here on the pull request exists: a failure leaves it open, with its
  // branch, for the console's "Merge stuck PRs" to finish.
  await settlePullRequest(octokit, owner, repo, pr, ghPR.number);
}

/** The open pull request whose head is this branch, or null. */
async function findOpenPullRequest(octokit, owner, repo, branchName) {
  const { data } = await withRetry(() => octokit.rest.pulls.list({
    owner,
    repo,
    head: `${owner}:${branchName}`,
    state: 'open',
  }));
  return data[0] ?? null;
}

/** Commit the thread file to the branch and open the pull request. */
async function openPullRequest(octokit, owner, repo, pr, branchName) {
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
  return ghPR;
}

/** Merge it, or close it, as the original was. */
async function settlePullRequest(octokit, owner, repo, pr, pullNumber) {
  if (pr.status === PR_STATUS.MERGED) {
    // "Base branch was modified" is GitHub still reconciling the merge that
    // landed a moment ago, not a real conflict — its own message asks you to try
    // again. It arrives as 405 ("merge cannot be performed"); 409 is kept for
    // the head-sha variant.
    await withRetry(
      () => octokit.rest.pulls.merge({
        owner,
        repo,
        pull_number: pullNumber,
        merge_method: MERGE_METHOD,
      }),
      { retryOn: [405, 409] }
    );
  } else {
    await withRetry(() => octokit.rest.pulls.update({
      owner,
      repo,
      pull_number: pullNumber,
      state: PR_STATUS.CLOSED,
    }));
  }
}

/**
 * Capped and paced to stay under GitHub's secondary rate limits (see
 * PR_BATCH). A PR that fails is reported in `failed`, and the caller fails the
 * run, so the failure reaches cron instead of vanishing into the log.
 *
 * @returns {Promise<{created: number, failed: number[]}>}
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
  const failed = [];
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
      failed.push(pr.number);
      console.error(`  ! Failed PR #${pr.number}: ${err.message}`);
    }
  }

  return { created, failed };
}

module.exports = { syncPRsToGithub };
