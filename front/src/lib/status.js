import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { LOCK_FILE, LOGS_DIR, ROOT, exists } from './paths.js';
import { loadRecords } from './records.js';
import { redact } from './runs.js';

// The tool's own rule for a live lock, so the console and the CLI never
// disagree about whether a lock is stale.
const require = createRequire(import.meta.url);
const { isSyncProcess } = require(`${ROOT}/src/lock.js`);

/** The pid in `.sync.lock`, or null when there is no lock. */
function lockHolder() {
  try {
    return Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * The syncs actually running right now.
 *
 * Read straight out of /proc rather than through `pgrep -f`: that pattern
 * matches any process whose *command line* merely contains the text, so the
 * shell that runs the check matches itself, and the console then reports a
 * phantom sync and refuses to start a real one. Here a process counts only if
 * its argv is literally `node index.js …` and its working directory is this
 * tool — neither of which a bystander can accidentally satisfy.
 */
function runningPids() {
  let entries;
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return [];
  }

  let root;
  try {
    root = fs.realpathSync(ROOT);
  } catch {
    return [];
  }

  const pids = [];
  for (const entry of entries) {
    const pid = Number(entry);
    if (!Number.isInteger(pid)) continue;
    try {
      const argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
      if (argv.length < 2) continue;
      if (!/(^|\/)node$/.test(argv[0])) continue;
      if (path.basename(argv[1]) !== 'index.js') continue;
      if (fs.realpathSync(`/proc/${pid}/cwd`) !== root) continue;
      pids.push(pid);
    } catch {
      // exited mid-scan, or another user's process
    }
  }
  return pids;
}

function todayLog() {
  if (!exists(LOGS_DIR)) return null;
  const files = fs.readdirSync(LOGS_DIR).filter((f) => f.endsWith('.log')).sort();
  const name = files[files.length - 1];
  if (!name) return null;
  const file = path.join(LOGS_DIR, name);
  return { name, file, mtime: fs.statSync(file).mtimeMs };
}

/**
 * The one reading every page polls: is a sync happening right now, and if not,
 * why is it stopped.
 *
 * The lock file alone is not the answer — a crashed run leaves it behind and the
 * next run then refuses forever with "another sync is already running". So the
 * process table is the authority and the lock is reported as *stale* when the
 * two disagree, with a button to clear it.
 */
export function syncStatus() {
  const pids = runningPids();
  const lockPid = lockHolder();
  const locked = lockPid !== null;
  const stale = locked && !isSyncProcess(lockPid);
  const running = pids.length > 0;

  const log = todayLog();
  const silentMs = log ? Date.now() - log.mtime : null;
  const records = loadRecords();

  let phase = 'idle';
  let headline = 'Idle';
  let tone = 'off';
  if (running) {
    phase = silentMs !== null && silentMs > 10 * 60 * 1000 ? 'stalled' : 'syncing';
    headline = phase === 'stalled' ? 'Stalled' : 'Syncing';
    tone = phase === 'stalled' ? 'warn' : 'live';
  } else if (stale) {
    phase = 'stale-lock';
    headline = 'Stale lock';
    tone = 'bad';
  }

  return {
    phase,
    headline,
    tone,
    running,
    pids,
    lock: locked ? { pid: lockPid, stale } : null,
    log: log ? { name: log.name, mtime: log.mtime } : null,
    silentMs,
    lastSync: records.lastSync,
    detail: stale
      ? `.sync.lock holds PID ${lockPid}, which is not running. Every run will refuse until it is cleared.`
      : running
        ? `sync running as PID ${pids.join(', ')}`
        : records.lastSync
          ? `last mirror write ${records.lastSync}`
          : 'no sync recorded yet',
  };
}

/**
 * Tail of the newest log, for the live transcript panel. Served to the whole
 * LAN, so it is redacted like every other log read and bounded in length.
 */
export function logTail(count = 40) {
  const log = todayLog();
  if (!log) return [];
  const lines = fs.readFileSync(log.file, 'utf8').split('\n').filter(Boolean);
  return lines.slice(-Math.min(Math.max(count, 1), 400)).map(redact);
}
