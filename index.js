require('dotenv').config();

const { sync } = require('./src/sync');
const { acquireLock, releaseLock } = require('./src/lock');
const config = require('./config.json');

const args = process.argv.slice(2);
const infoMode = args.includes('-i');
const options = {
  withoutCommit: infoMode || args.includes('--without-commit'),
  withoutPr: infoMode || args.includes('--without-pr'),
};

if (infoMode) {
  console.log('Info mode (-i): scanning only — no commits will be pushed and no PRs will be created.\n');
}

// A refused lock is a normal outcome, not a crash — it happens whenever a run
// overlaps a slower one. Reported as a line, not as an uncaught stack trace,
// so the log stays readable and the console can show the reason. It exits 0,
// so sync.sh does not report it, and cron does not mail it, as a failure.
try {
  acquireLock();
} catch (err) {
  console.error(err.message);
  process.exit(err.code === 'ELOCKED' ? 0 : 1);
}

sync(config, options)
  .then(() => releaseLock())
  .catch(err => {
    releaseLock();
    console.error('Sync failed:', err.message);
    process.exit(1);
  });
