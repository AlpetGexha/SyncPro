const fs = require('fs');
const path = require('path');

/** Overridable so the tests never touch the real lock of a run in progress. */
const LOCK_FILE = process.env.SYNCPRO_LOCK_FILE || path.join(__dirname, '..', '.sync.lock');

/** Does that PID still exist? Signal 0 tests without delivering anything. */
function isRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists but belongs to someone else — still running.
    return err.code === 'EPERM';
  }
}

const ENTRY = path.join(__dirname, '..', 'index.js');

/** The real path, or the path as given when it does not resolve. */
function realpathOr(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

/**
 * Is that PID a sync run, not merely a live process? After a reboot the PID in
 * a stale lock can belong to any daemon, and honouring it would wedge every run
 * exactly as before. `node index.js` alone is not enough — countless apps start
 * that way — so the script it runs must be this tool's index.js. The working
 * directory only resolves a relative script path: the lock file is the same
 * wherever a run was started from, so a run started from another directory
 * (or one since deleted) still holds it. Where /proc cannot say, any live
 * process counts.
 */
function isSyncProcess(pid) {
  if (pid === process.pid || !isRunning(pid)) return false;
  try {
    const argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    const entry = realpathOr(ENTRY);
    let cwd = null;
    return argv.slice(1).some(arg => {
      if (path.basename(arg) !== 'index.js') return false;
      if (!path.isAbsolute(arg)) cwd ??= fs.readlinkSync(`/proc/${pid}/cwd`);
      return realpathOr(path.resolve(cwd ?? '/', arg)) === entry;
    });
  } catch {
    return isRunning(pid);
  }
}

function readLock(file = LOCK_FILE) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Remove the lock only if it is stale at the moment of removal. Renaming it
 * away first makes the check and the removal one step, so a run that takes the
 * lock in between gets it put back instead of deleted.
 *
 * @returns {boolean} true when no lock is left behind
 */
function removeStaleLock() {
  const claimed = `${LOCK_FILE}.${process.pid}.reclaim`;
  try {
    fs.renameSync(LOCK_FILE, claimed);
  } catch (err) {
    if (err.code === 'ENOENT') return true;
    throw err;
  }
  if (!isSyncProcess(Number(readLock(claimed)))) {
    fs.unlinkSync(claimed);
    return true;
  }
  try {
    fs.linkSync(claimed, LOCK_FILE);
  } finally {
    fs.unlinkSync(claimed);
  }
  return false;
}

/**
 * Take the lock, reclaiming it from a process that no longer exists.
 *
 * A bare existence check was a one-way door: a run killed by a reboot, an OOM
 * or a Ctrl-C leaves the file behind, and every run after it — including every
 * cron run, forever — aborts with "another sync is already running". Nothing
 * reports that, so the sync just silently stops happening.
 *
 * A lock whose PID is a live sync is still honoured; only a dead one is
 * reclaimed. The file is created exclusively, so two runs started in the same
 * second cannot both believe they hold it.
 */
function acquireLock() {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' });
      installReleaseHandlers();
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }

    const holder = readLock();
    const pid = Number(holder);
    if (isSyncProcess(pid)) {
      throw Object.assign(new Error(`Another sync is already running (PID ${pid}).`), { code: 'ELOCKED' });
    }
    if (holder !== null) {
      console.log(`Reclaiming stale lock from PID ${pid || 'unknown'} — that process is gone.`);
    }
    removeStaleLock();
  }
  throw Object.assign(new Error('Another sync keeps taking the lock.'), { code: 'ELOCKED' });
}

/** Only remove a lock this process owns; never another run's. */
function releaseLock() {
  try {
    if (!fs.existsSync(LOCK_FILE)) return;
    if (Number(fs.readFileSync(LOCK_FILE, 'utf8').trim()) !== process.pid) return;
    fs.unlinkSync(LOCK_FILE);
  } catch {
    // Nothing useful to do while exiting.
  }
}

let handlersInstalled = false;

/**
 * Release on the ways this process can die without reaching its own catch:
 * Ctrl-C, `kill`, and an unhandled throw. Without these the tool creates
 * exactly the stale lock that acquireLock now has to clean up.
 */
function installReleaseHandlers() {
  if (handlersInstalled) return;
  handlersInstalled = true;

  process.on('exit', releaseLock);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      releaseLock();
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  }
}

module.exports = { acquireLock, releaseLock, isRunning, isSyncProcess, removeStaleLock };
