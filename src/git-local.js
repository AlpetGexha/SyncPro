const { spawnSync, execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function readLocalCommits(repoPath) {
  const delimiter = '\x1f';
  const format = [
    '%H',
    '%an',
    '%ae',
    '%aI',
    '%s',
    '%b',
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

async function readLocalPRs(repoPath, branchAuthorName) {
  const delimiter = '\x1f';
  const format = ['%H', '%aI', '%s', '%b'].join(delimiter);

  const result = spawnSync(
    'git',
    ['log', '--merges', `--format=${format}\x1e`],
    { cwd: repoPath, maxBuffer: 50 * 1024 * 1024, encoding: 'utf8' }
  );

  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git log --merges failed: ${result.stderr}`);

  const authorNames = (Array.isArray(branchAuthorName) ? branchAuthorName : [branchAuthorName])
    .map(n => n.toLowerCase());

  const candidates = result.stdout
    .split('\x1e')
    .map(e => e.trim())
    .filter(Boolean)
    .flatMap(entry => {
      const [sha, date, subject, ...bodyParts] = entry.split(delimiter);
      const subjectClean = subject.trim();
      const prMatch = subjectClean.match(/pull request #(\d+)/i);
      if (!prMatch) return [];

      const number = parseInt(prMatch[1], 10);
      const body = bodyParts.join('\n').trim();
      const bodyLines = body.split('\n');
      const approvedIdx = bodyLines.findIndex(l => l.startsWith('Approved-by:'));
      const relevantLines = approvedIdx >= 0 ? bodyLines.slice(0, approvedIdx) : bodyLines;
      const title = relevantLines[0]?.trim() || subjectClean;
      const description = relevantLines.slice(1).join('\n').trim();

      return [{ number, title, description, date: date.trim(), sha: sha.trim() }];
    });

  const results = await Promise.all(
    candidates.map(async candidate => {
      const { stdout } = await execFileAsync(
        'git',
        ['log', `${candidate.sha}^1..${candidate.sha}^2`, '--format=%an'],
        { cwd: repoPath }
      );
      const stdoutLower = stdout.toLowerCase();
      return authorNames.some(name => stdoutLower.includes(name)) ? candidate : null;
    })
  );

  return results
    .filter(Boolean)
    .map(({ number, title, description, date, sha }) => ({
      number,
      title,
      description,
      date,
      mergeSha: sha,
      status: 'merged',
    }));
}

module.exports = { readLocalCommits, readLocalPRs };
