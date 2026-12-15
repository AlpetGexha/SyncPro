import { loadLocal } from './local.js';
import { loadRecords, prsWithoutThread, prsAwaitingPullRequest } from './records.js';

const byDate = (a, b) => new Date(a.date) - new Date(b.date);

/**
 * The gap between what the source repo holds and what the mirror has published.
 *
 * This is the number the whole tool exists to drive to zero, and it is three
 * numbers, not one: commits not yet recorded, PRs not yet recorded, and PRs
 * whose pull request was opened but never merged. A run closes the first two
 * and cannot touch the third — which is exactly the failure the mirror hides.
 */
export async function loadDrift() {
  const local = await loadLocal();
  const records = loadRecords();

  const pendingCommits = local.mine.filter((c) => !records.commitShas.has(c.sha)).sort(byDate);
  const pendingPrs = local.prs.filter((pr) => !records.prNumbers.has(pr.number)).sort(byDate);
  const missingThreads = prsWithoutThread(records);
  const awaitingPrs = prsAwaitingPullRequest(records);

  const syncedMine = local.mine.length - pendingCommits.length;
  // Records in the mirror that the current author filter no longer claims —
  // either the filter was narrowed, or someone's name changed. Harmless, but it
  // is why "synced" and "mine" never add up, and that is worth saying out loud.
  const mineShas = new Set(local.mine.map((c) => c.sha));
  const orphanRecords = [...records.commitShas].filter((sha) => !mineShas.has(sha));

  return {
    local,
    records,
    pendingCommits,
    pendingPrs,
    missingThreads,
    awaitingPrs,
    orphanRecords,
    totals: {
      repoCommits: local.commits.length,
      myCommits: local.mine.length,
      syncedCommits: records.commitShas.size,
      syncedMine,
      myPrs: local.prs.length,
      syncedPrs: records.prNumbers.size,
      threads: records.threadNumbers.size,
      share: local.commits.length ? local.mine.length / local.commits.length : 0,
      coverage: local.mine.length ? syncedMine / local.mine.length : 1,
    },
    inSync:
      pendingCommits.length === 0 &&
      pendingPrs.length === 0 &&
      missingThreads.length === 0 &&
      awaitingPrs.length === 0,
  };
}
