/**
 * Filter commits by author name (git commit author, not GitHub login).
 */
function filterCommits(commits, authorName) {
  const lower = authorName.toLowerCase();
  return commits.filter(c => c.authorName.toLowerCase().includes(lower));
}

/**
 * Filter PRs by GitHub login (pr.user.login).
 */
function filterPullRequests(prs, authorLogin) {
  const lower = authorLogin.toLowerCase();
  return prs.filter(pr => pr.authorLogin.toLowerCase() === lower);
}

module.exports = { filterCommits, filterPullRequests };
