const { filterCommits } = require('../src/filter');

test('returns commits matching author name (case-insensitive)', () => {
  const commits = [
    { authorName: 'Alice Smith', sha: 'aaa' },
    { authorName: 'Bob Jones',   sha: 'bbb' },
    { authorName: 'alice',       sha: 'ccc' },
  ];
  expect(filterCommits(commits, 'alice').map(c => c.sha)).toEqual(['aaa', 'ccc']);
});

test('returns empty array when no match', () => {
  const commits = [{ authorName: 'Bob', sha: 'bbb' }];
  expect(filterCommits(commits, 'Alice')).toEqual([]);
});

test('matches any name when given an array of aliases', () => {
  const commits = [
    { authorName: 'Alpet', sha: 'aaa' },
    { authorName: 'Claude (perf-fix)', sha: 'bbb' },
    { authorName: 'Bob Jones', sha: 'ccc' },
  ];
  expect(filterCommits(commits, ['Alpet', 'Claude (perf-fix)']).map(c => c.sha)).toEqual(['aaa', 'bbb']);
});
