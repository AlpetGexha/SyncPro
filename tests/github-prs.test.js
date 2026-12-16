const { syncPRsToGithub } = require('../src/github-prs');

const httpError = (status, message) => Object.assign(new Error(message), { status });

/**
 * A fake repo that behaves like GitHub in the one way that matters here: main
 * moves on every merge, and merging a pull request whose branch was cut from a
 * stale main is rejected with 405, as GitHub answers it.
 */
function fakeGithub({ failMergeOnce = null, mainMissing = false } = {}) {
  const state = { mainSha: 'main-0', merges: 0, branches: new Map(), prs: new Map(), nextPr: 100 };
  const calls = { getRef: 0, merge: 0 };

  const octokit = {
    paginate: Object.assign(
      async () => [],
      { iterator: async function* () { yield { data: [] }; } }
    ),
    rest: {
      git: {
        listMatchingRefs: 'listMatchingRefs',
        getRef: async ({ ref }) => {
          calls.getRef += 1;
          if (mainMissing || ref !== 'heads/main') throw httpError(404, 'Not Found');
          return { data: { object: { sha: state.mainSha } } };
        },
        createRef: async ({ ref, sha }) => {
          state.branches.set(ref, sha);
          return { data: {} };
        },
        deleteRef: async ({ ref }) => {
          state.branches.delete(`refs/${ref}`);
          // As on GitHub: deleting a pull request's head branch closes it.
          for (const pr of state.prs.values()) {
            if (`heads/${pr.head}` === ref) pr.closed = true;
          }
          return { data: {} };
        },
      },
      repos: { createOrUpdateFileContents: async () => ({ data: {} }) },
      pulls: {
        create: async ({ head }) => {
          const number = state.nextPr++;
          state.prs.set(number, { head, base: state.branches.get(`refs/heads/${head}`) });
          return { data: { number } };
        },
        merge: async ({ pull_number }) => {
          calls.merge += 1;
          if (failMergeOnce && calls.merge === failMergeOnce) {
            throw httpError(405, 'Base branch was modified. Review and try the merge again.');
          }
          const pr = state.prs.get(pull_number);
          // The real failure: a branch cut from a main that has since moved.
          if (pr.base !== state.mainSha) {
            throw httpError(405, 'Base branch was modified. Review and try the merge again.');
          }
          state.merges += 1;
          state.mainSha = `main-${state.merges}`;
          return { data: { sha: state.mainSha } };
        },
        update: async () => ({ data: {} }),
        list: async ({ head, state: prState }) => ({
          data: [...state.prs]
            .filter(([, pr]) => `o:${pr.head}` === head && prState === 'open' && !pr.closed)
            .map(([number]) => ({ number })),
        }),
      },
    },
  };

  return { octokit, state, calls };
}

const config = { target: { owner: 'o', repo: 'r' } };
const merged = (number) => ({ number, title: `PR ${number}`, description: '', date: '2026-01-01T00:00:00Z', status: 'merged' });

jest.setTimeout(20000);

const fast = { pauseMs: 0 };

test('every pull request in a batch is created and merged', async () => {
  const { octokit, state } = fakeGithub();
  const { created } = await syncPRsToGithub(octokit, config, [merged(1), merged(2), merged(3)], fast);
  expect(created).toBe(3);
  expect(state.merges).toBe(3);
});

test('each pull request re-reads main instead of reusing a cached sha', async () => {
  const { octokit, calls } = fakeGithub();
  await syncPRsToGithub(octokit, config, [merged(1), merged(2), merged(3)], fast);
  // One read per PR. The old code read main once up front and threaded it.
  expect(calls.getRef).toBe(3);
});

/**
 * The regression. A PR that fails to merge used to freeze `currentMainSha`, so
 * every later PR was branched from a dead sha and failed the same way. One
 * stuck PR took the whole rest of the batch down with it.
 */
test('a pull request that cannot merge does not poison the ones after it', async () => {
  // Fail every merge attempt for the first PR, exhausting its retries.
  const { octokit, state } = fakeGithub({ failMergeOnce: null });
  const original = octokit.rest.pulls.merge;
  let seenFirst = 0;
  octokit.rest.pulls.merge = async (args) => {
    if (args.pull_number === 100) {
      seenFirst += 1;
      throw httpError(405, 'Base branch was modified. Review and try the merge again.');
    }
    return original(args);
  };

  const { created } = await syncPRsToGithub(octokit, config, [merged(1), merged(2), merged(3)], fast);

  expect(seenFirst).toBeGreaterThan(1); // 405 was retried, not given up on
  expect(created).toBe(2); // the two healthy ones still went through
  expect(state.merges).toBe(2);
});

test('a transient 405 on merge is retried rather than failing the pull request', async () => {
  const { octokit, state } = fakeGithub({ failMergeOnce: 1 });
  const { created } = await syncPRsToGithub(octokit, config, [merged(1)], fast);
  expect(created).toBe(1);
  expect(state.merges).toBe(1);
});

test('a main that cannot be read fails the run instead of every pull request quietly', async () => {
  const { octokit, state } = fakeGithub({ mainMissing: true });
  await expect(syncPRsToGithub(octokit, config, [merged(1), merged(2)], fast)).rejects.toThrow('Not Found');
  expect(state.merges).toBe(0);
});

test('a run creates at most maxPerRun pull requests and leaves the rest for the next', async () => {
  const { octokit, state } = fakeGithub();
  const { created } = await syncPRsToGithub(octokit, config, [merged(1), merged(2), merged(3)], { ...fast, maxPerRun: 2 });
  expect(created).toBe(2);
  expect(state.branches.size).toBe(2);
});

/**
 * A branch whose pull request was never opened used to stay on GitHub, and
 * every later run skips a PR that already has a branch — so that PR was never
 * opened at all, and the console's merge button had nothing to merge.
 */
test('a pull request that fails before it is opened leaves no branch behind', async () => {
  const { octokit, state } = fakeGithub();
  octokit.rest.pulls.create = async () => { throw httpError(422, 'Validation Failed'); };

  const result = await syncPRsToGithub(octokit, config, [merged(1)], fast);

  expect(result.created).toBe(0);
  expect(state.branches.has('refs/heads/sync/pr-1')).toBe(false);
});

test('a pull request that opened but would not merge keeps its branch for the merge button', async () => {
  const { octokit, state } = fakeGithub();
  octokit.rest.pulls.merge = async () => { throw httpError(405, 'Base branch was modified.'); };

  await syncPRsToGithub(octokit, config, [merged(1)], fast);

  // Deleting it would close the open pull request; it only needs merging.
  expect(state.branches.has('refs/heads/sync/pr-1')).toBe(true);
});

test('the PRs that failed are reported by number', async () => {
  const { octokit } = fakeGithub();
  const create = octokit.rest.pulls.create;
  octokit.rest.pulls.create = async (args) => {
    if (args.head === 'sync/pr-2') throw httpError(422, 'Validation Failed');
    return create(args);
  };

  const result = await syncPRsToGithub(octokit, config, [merged(1), merged(2), merged(3)], fast);

  expect(result).toEqual({ created: 2, failed: [2] });
});

/**
 * pulls.create can open the pull request on GitHub and still answer 502. The
 * retry then gets 422 "A pull request already exists". Treating that as a
 * failure deleted the branch, which closed the real pull request, and the next
 * run opened a duplicate.
 */
test('a pull request opened behind a lost response is settled, not closed', async () => {
  const { octokit, state } = fakeGithub();
  const create = octokit.rest.pulls.create;
  let attempts = 0;
  octokit.rest.pulls.create = async (args) => {
    attempts += 1;
    if (attempts === 1) {
      await create(args);
      throw httpError(502, 'Bad Gateway');
    }
    throw httpError(422, 'Validation Failed: A pull request already exists for o:sync/pr-1.');
  };

  const result = await syncPRsToGithub(octokit, config, [merged(1)], fast);

  expect(result).toEqual({ created: 1, failed: [] });
  expect(state.branches.has('refs/heads/sync/pr-1')).toBe(true);
  expect(state.prs.get(100).closed).toBeUndefined();
  expect(state.merges).toBe(1);
  expect(state.prs.size).toBe(1);
});

test('a branch is kept when GitHub cannot say whether its pull request exists', async () => {
  const { octokit, state } = fakeGithub();
  octokit.rest.pulls.create = async () => { throw httpError(422, 'Validation Failed'); };
  octokit.rest.pulls.list = async () => { throw httpError(500, 'Server Error'); };

  const result = await syncPRsToGithub(octokit, config, [merged(1)], fast);

  expect(result.failed).toEqual([1]);
  expect(state.branches.has('refs/heads/sync/pr-1')).toBe(true);
});
