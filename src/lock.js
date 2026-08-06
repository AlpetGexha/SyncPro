const fs = require('fs');
const path = require('path');

const LOCK_FILE = path.join(__dirname, '..', '.sync.lock');

function acquireLock() {
  if (fs.existsSync(LOCK_FILE)) {
    const pid = fs.readFileSync(LOCK_FILE, 'utf8').trim();
    throw new Error(
      `Another sync is already running (PID ${pid}). If this is stale, delete .sync.lock and retry.`
    );
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
}

function releaseLock() {
  if (fs.existsSync(LOCK_FILE)) {
    fs.unlinkSync(LOCK_FILE);
  }
}

module.exports = { acquireLock, releaseLock };
