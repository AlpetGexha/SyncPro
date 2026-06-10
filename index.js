require('dotenv').config();

const { sync } = require('./src/sync');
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

sync(config, options).catch(err => {
  console.error('Sync failed:', err.message);
  process.exit(1);
});
