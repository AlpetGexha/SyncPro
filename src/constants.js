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

module.exports = { PR_STATUS, MERGE_METHOD, RECORDS, BRANCH_PREFIX, PR_THREADS_DIR };
