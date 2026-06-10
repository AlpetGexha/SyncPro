const { spawnSync } = require('child_process');

/**
 * Read all commits from a local git repo.
 * Returns an array of commit metadata objects — NO diffs, NO file contents.
 */
function readLocalCommits(repoPath) {
  const delimiter = '\x1f'; // unit separator (safe in git log)
  const format = [
    '%H',   // sha
    '%an',  // author name
    '%ae',  // author email
    '%aI',  // author date ISO 8601
    '%s',   // subject (first line)
    '%b',   // body (rest of message)
  ].join(delimiter);

  const result = spawnSync(
    'git',
    ['log', `--format=${format}\x1e`],
    { cwd: repoPath, maxBuffer: 50 * 1024 * 1024, encoding: 'utf8' }
  );

  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git log failed: ${result.stderr}`);

  const raw = result.stdout;

  return raw
    .split('\x1e')
    .map(entry => entry.trim())
    .filter(Boolean)
    .map(entry => {
      const [sha, authorName, authorEmail, date, subject, ...bodyParts] = entry.split(delimiter);
      return {
        sha: sha.trim(),
        authorName: authorName.trim(),
        authorEmail: authorEmail.trim(),
        date: date.trim(),
        message: [subject.trim(), ...bodyParts].join('\n').trim(),
      };
    });
}

/**
 * Parse PR metadata from merge commits in a local git repo.
 * Filters to PRs whose branch commits are authored by `branchAuthorName`.
 * Returns NO diffs or file contents — only title, description, number, date.
 */
function readLocalPRs(repoPath, branchAuthorName) {
  const delimiter = '\x1f';
  const format = ['%H', '%aI', '%s', '%b'].join(delimiter);

  const result = spawnSync(
    'git',
    ['log', '--merges', `--format=${format}\x1e`],
    { cwd: repoPath, maxBuffer: 50 * 1024 * 1024, encoding: 'utf8' }
  );

  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git log --merges failed: ${result.stderr}`);

  const prs = [];
  const authorLower = branchAuthorName.toLowerCase();

  for (const entry of result.stdout.split('\x1e').map(e => e.trim()).filter(Boolean)) {
    const [sha, date, subject, ...bodyParts] = entry.split(delimiter);
    const subjectClean = subject.trim();

    const prMatch = subjectClean.match(/pull request #(\d+)/i);
    if (!prMatch) continue;

    const number = parseInt(prMatch[1], 10);
    const body = bodyParts.join('\n').trim();

    // Extract title and description (strip "Approved-by:" lines)
    const bodyLines = body.split('\n');
    const approvedIdx = bodyLines.findIndex(l => l.startsWith('Approved-by:'));
    const relevantLines = approvedIdx >= 0 ? bodyLines.slice(0, approvedIdx) : bodyLines;
    const title = relevantLines[0]?.trim() || subjectClean;
    const description = relevantLines.slice(1).join('\n').trim();

    // Check if the PR branch has commits by our author
    const branchCommits = spawnSync(
      'git',
      ['log', `${sha}^1..${sha}^2`, '--format=%an'],
      { cwd: repoPath, encoding: 'utf8' }
    );
    const branchAuthors = (branchCommits.stdout || '').toLowerCase();
    if (!branchAuthors.includes(authorLower)) continue;

    prs.push({ number, title, description, date: date.trim(), mergeSha: sha.trim(), status: 'merged' });
  }

  return prs;
}

module.exports = { readLocalCommits, readLocalPRs };
