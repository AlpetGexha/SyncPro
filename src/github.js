const { Octokit } = require('@octokit/rest');

function createClient() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('GITHUB_TOKEN env var is required');
  }
  return new Octokit({ auth: token });
}

/**
 * Fetch all commits from the source repo (all pages).
 */
async function fetchCommits(octokit, owner, repo) {
  const commits = [];
  for await (const response of octokit.paginate.iterator(
    octokit.rest.repos.listCommits,
    { owner, repo, per_page: 100 }
  )) {
    for (const c of response.data) {
      commits.push({
        sha: c.sha,
        message: c.commit.message,
        authorName: c.commit.author.name,
        authorEmail: c.commit.author.email,
        date: c.commit.author.date,
      });
    }
  }
  return commits;
}

/**
 * Fetch all pull requests (open + closed) from the source repo.
 */
async function fetchPullRequests(octokit, owner, repo) {
  const prs = [];
  for await (const response of octokit.paginate.iterator(
    octokit.rest.pulls.list,
    { owner, repo, state: 'all', per_page: 100 }
  )) {
    for (const pr of response.data) {
      prs.push({
        number: pr.number,
        title: pr.title,
        body: pr.body || '',
        authorLogin: pr.user.login,
        state: pr.state,
        createdAt: pr.created_at,
        mergedAt: pr.merged_at || null,
        closedAt: pr.closed_at || null,
      });
    }
  }
  return prs;
}

/**
 * Read a file from the target repo. Returns null if it does not exist.
 */
async function readTargetFile(octokit, owner, repo, path) {
  try {
    const { data } = await octokit.rest.repos.getContent({ owner, repo, path });
    return {
      content: Buffer.from(data.content, 'base64').toString('utf8'),
      sha: data.sha,
    };
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/**
 * Write a file to the target repo (create or update).
 */
async function writeTargetFile(octokit, owner, repo, path, content, message, existingSha) {
  const params = {
    owner,
    repo,
    path,
    message,
    content: Buffer.from(content).toString('base64'),
  };
  if (existingSha) {
    params.sha = existingSha;
  }
  await octokit.rest.repos.createOrUpdateFileContents(params);
}

/**
 * Resolve the GitHub no-reply email for the authenticated token owner.
 * GitHub no-reply format: {userId}+{login}@users.noreply.github.com
 */
async function resolveGithubNoReplyEmail(octokit) {
  const { data: user } = await octokit.rest.users.getAuthenticated();
  return `${user.id}+${user.login}@users.noreply.github.com`;
}

module.exports = { createClient, fetchCommits, fetchPullRequests, readTargetFile, writeTargetFile, resolveGithubNoReplyEmail };
