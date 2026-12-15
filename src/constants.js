const PR_STATUS = {
  MERGED: 'merged',
  CLOSED: 'closed',
};

const MERGE_METHOD = 'squash';

const RECORDS = {
  COMMITS_DIR: 'records/commits',
  PRS_DIR: 'records/prs',
  INDEX_FILE: 'records/index.json',
};

const BRANCH_PREFIX = 'sync/pr-';

const PR_THREADS_DIR = 'pr-threads';

/**
 * GitHub's secondary rate limits allow about 80 write calls a minute and 500
 * an hour, and each pull request costs four (branch, file, PR, merge). A
 * 3-second pause keeps a run under the first; 100 PRs a run (400 writes) under
 * the second. The rest wait for the next run.
 */
const PR_BATCH = {
  MAX_PER_RUN: 100,
  PAUSE_MS: 3000,
};

module.exports = { PR_STATUS, MERGE_METHOD, RECORDS, BRANCH_PREFIX, PR_THREADS_DIR, PR_BATCH };
