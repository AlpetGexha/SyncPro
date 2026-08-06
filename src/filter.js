function filterCommits(commits, authorName) {
  const names = (Array.isArray(authorName) ? authorName : [authorName]).map(n => n.toLowerCase());
  return commits.filter(c => {
    const lower = c.authorName.toLowerCase();
    return names.some(name => lower.includes(name));
  });
}

module.exports = { filterCommits };
