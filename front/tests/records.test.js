import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prsWithoutThread, prsAwaitingPullRequest } from '../src/lib/records.js';

const records = {
  prNumbers: new Set([1, 2, 3]),
  threadNumbers: new Set([1]),
  branchNumbers: new Set([1, 2]),
};

test('a PR with a branch but no thread on main is stuck', () => {
  assert.deepEqual(prsWithoutThread(records), [2]);
});

/**
 * The regression: a `--without-pr` record has no branch, so no pull request
 * exists to merge — it used to be reported as "opened but never merged".
 */
test('a PR with no branch is awaiting its pull request, not stuck', () => {
  assert.deepEqual(prsAwaitingPullRequest(records), [3]);
});
