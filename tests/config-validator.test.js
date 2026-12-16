const { validateConfig } = require('../src/config-validator');

const validConfig = {
  source: { repoPath: '/some/path' },
  target: { owner: 'alice', repo: 'my-repo' },
  filter: { commitAuthorName: 'Alice' },
  githubIdentity: { name: 'Alice Smith', email: '' },
};

test('accepts a valid config', () => {
  expect(() => validateConfig(validConfig)).not.toThrow();
});

test('throws when source.repoPath is missing', () => {
  const cfg = { ...validConfig, source: {} };
  expect(() => validateConfig(cfg)).toThrow('source.repoPath');
});

test('throws when target.owner is missing', () => {
  const cfg = { ...validConfig, target: { repo: 'x' } };
  expect(() => validateConfig(cfg)).toThrow('target.owner');
});

test('throws when target.repo is missing', () => {
  const cfg = { ...validConfig, target: { owner: 'x' } };
  expect(() => validateConfig(cfg)).toThrow('target.repo');
});

test('throws when filter.commitAuthorName is missing', () => {
  const cfg = { ...validConfig, filter: {} };
  expect(() => validateConfig(cfg)).toThrow('filter.commitAuthorName');
});

test('throws when githubIdentity.name is missing', () => {
  const cfg = { ...validConfig, githubIdentity: { email: '' } };
  expect(() => validateConfig(cfg)).toThrow('githubIdentity.name');
});

/**
 * The filter matches as a substring, and every string contains "" — so one
 * blank entry claimed every commit in the source repo, teammates' included,
 * and the sync would publish them all under this identity.
 */
test.each([
  ['a blank entry in the list', ['Alice', '']],
  ['a whitespace-only entry', ['Alice', '   ']],
  ['a blank single name', '  '],
  ['a non-string entry', ['Alice', null]],
])('throws on %s in filter.commitAuthorName', (_label, commitAuthorName) => {
  const cfg = { ...validConfig, filter: { commitAuthorName } };
  expect(() => validateConfig(cfg)).toThrow('filter.commitAuthorName');
});
