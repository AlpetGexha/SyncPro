require('dotenv').config();

const path = require('path');
const { sync } = require('./src/sync');

const config = require('./config.json');

sync(config).catch(err => {
  console.error('Sync failed:', err.message);
  process.exit(1);
});
