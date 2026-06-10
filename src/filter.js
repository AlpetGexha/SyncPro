function filterCommits(commits, authorName) {
  const lower = authorName.toLowerCase();
  return commits.filter(c => c.authorName.toLowerCase().includes(lower));
}

module.exports = { filterCommits };
