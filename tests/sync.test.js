// Nothing here may reach the real clone or GitHub: git, the source reads and
// the PR step are all stand-ins.
jest.mock('child_process', () => ({ spawnSync: jest.fn(() => ({ status: 0, stdout: '', stderr: '' })) }));
jest.mock('../src/git-local', () => ({
  readLocalCommits: jest.fn(() => []),
  readLocalPRs: jest.fn(async () => []),
}));
jest.mock('../src/github', () => ({ createClient: jest.fn(() => ({})), resolveGithubNoReplyEmail: jest.fn() }));
jest.mock('../src/github-prs', () => ({ syncPRsToGithub: jest.fn() }));

const { syncPRsToGithub } = require('../src/github-prs');
const { sync } = require('../src/sync');

const config = {
  source: { repoPath: '/source' },
  target: { owner: 'o', repo: 'r' },
  filter: { commitAuthorName: ['Alice'] },
  githubIdentity: { name: 'Alice', email: 'alice@example.com' },
};
const prsOnly = { withoutCommit: true };

beforeAll(() => {
  process.env.GITHUB_TOKEN = 'test-token';
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

/**
 * A run whose PRs failed used to exit 0: sync.sh logged it as a success and
 * cron mailed nothing, so a failing PR step could repeat every day unseen.
 */
test('a run with a failed pull request fails, naming it', async () => {
  syncPRsToGithub.mockResolvedValue({ created: 2, failed: [7, 9] });
  await expect(sync(config, prsOnly)).rejects.toThrow(/#7, #9/);
});

test('a run whose pull requests all went through succeeds', async () => {
  syncPRsToGithub.mockResolvedValue({ created: 2, failed: [] });
  await expect(sync(config, prsOnly)).resolves.toBeUndefined();
});

test('the result line still reports what was created before the failure', async () => {
  syncPRsToGithub.mockResolvedValue({ created: 2, failed: [7] });
  await sync(config, prsOnly).catch(() => {});
  const lines = console.log.mock.calls.map(([line]) => String(line).trim());
  expect(lines).toContain('Done. Synced 0 commit(s), 0 PR record(s), 2 GitHub PR(s) created.');
});
