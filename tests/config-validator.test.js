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
