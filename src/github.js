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
