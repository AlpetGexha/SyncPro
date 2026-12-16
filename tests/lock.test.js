const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

// Never the real .sync.lock: a cron run may be holding it while the suite runs.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'syncpro-lock-'));
const LOCK_FILE = path.join(DIR, '.sync.lock');
const TOOL_DIR = path.join(__dirname, '..');
// Preloaded before the real index.js and blocks forever, so the process has a
// real sync's command line but never syncs anything.
const BLOCKER = path.join(DIR, 'block.js');
fs.writeFileSync(BLOCKER, 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);');
process.env.SYNCPRO_LOCK_FILE = LOCK_FILE;

const { acquireLock, releaseLock, isRunning, removeStaleLock } = require('../src/lock');

const childEnv = { ...process.env, SYNCPRO_LOCK_FILE: LOCK_FILE };
const readLock = () => fs.readFileSync(LOCK_FILE, 'utf8').trim();

/** A live process that looks like a sync run: `node index.js`, run from this tool, as sync.sh does. */
const startFakeSync = (cwd = TOOL_DIR, script = 'index.js') =>
  spawn(process.execPath, ['-r', BLOCKER, script], { cwd, stdio: 'ignore' });

afterEach(() => {
  try { fs.unlinkSync(LOCK_FILE); } catch {}
});

afterAll(() => {
  fs.rmSync(DIR, { recursive: true, force: true });
});

test('a live PID is recognised, a dead one is not', () => {
  expect(isRunning(process.pid)).toBe(true);
  expect(isRunning(2147483646)).toBe(false); // above pid_max, cannot exist
  expect(isRunning(NaN)).toBe(false);
});

test('acquiring writes this process id', () => {
  acquireLock();
  expect(readLock()).toBe(String(process.pid));
});

test('a lock held by a live sync run is refused', () => {
  const holder = startFakeSync();
  try {
    fs.writeFileSync(LOCK_FILE, String(holder.pid));
    let error;
    try { acquireLock(); } catch (err) { error = err; }
    expect(error.message).toMatch(/already running/);
    expect(error.code).toBe('ELOCKED');
    expect(readLock()).toBe(String(holder.pid));
  } finally {
    holder.kill();
  }
});

/**
 * The regression. A bare existence check meant one crashed run disabled every
 * later run — including every cron run — permanently and silently.
 */
test('a lock left by a dead process is reclaimed, not obeyed forever', () => {
  fs.writeFileSync(LOCK_FILE, '2147483646');
  expect(() => acquireLock()).not.toThrow();
  expect(readLock()).toBe(String(process.pid));
});

test('a lock whose PID now belongs to an unrelated process is reclaimed', () => {
  const stranger = spawn('sleep', ['10'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(LOCK_FILE, String(stranger.pid));
    expect(() => acquireLock()).not.toThrow();
    expect(readLock()).toBe(String(process.pid));
  } finally {
    stranger.kill();
  }
});

/**
 * After a reboot the lock's PID can belong to any app started as
 * `node index.js` — a very common shape. Honouring it refused every run, and a
 * refusal exits 0, so cron stayed silent for as long as that app lived.
 */
test('a lock held by some other app\'s `node index.js` is reclaimed', () => {
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'syncpro-otherapp-'));
  fs.writeFileSync(path.join(elsewhere, 'index.js'), 'setInterval(() => {}, 1000);');
  const stranger = spawn(process.execPath, ['index.js'], { cwd: elsewhere, stdio: 'ignore' });
  try {
    execFileSync('sleep', ['0.2']);
    fs.writeFileSync(LOCK_FILE, String(stranger.pid));
    expect(() => acquireLock()).not.toThrow();
    expect(readLock()).toBe(String(process.pid));
  } finally {
    stranger.kill();
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

/**
 * The lock file does not depend on where a run was started from. Requiring the
 * tool's own working directory took the lock from a live sync started
 * elsewhere, and two runs then force-pushed main at the same time.
 */
test('a lock held by a sync started from another directory is refused', () => {
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'syncpro-elsewhere-'));
  const holder = startFakeSync(elsewhere, path.join(TOOL_DIR, 'index.js'));
  try {
    execFileSync('sleep', ['0.2']);
    fs.writeFileSync(LOCK_FILE, String(holder.pid));
    expect(() => acquireLock()).toThrow(/already running/);

    // Its working directory can even be gone; the script it runs is not.
    fs.rmSync(elsewhere, { recursive: true, force: true });
    expect(() => acquireLock()).toThrow(/already running/);
    expect(readLock()).toBe(String(holder.pid));
  } finally {
    holder.kill();
  }
});

test('a garbage lock file does not wedge the tool', () => {
  fs.writeFileSync(LOCK_FILE, 'not-a-pid');
  expect(() => acquireLock()).not.toThrow();
});

test('reclaiming never deletes a lock a live run has just taken', () => {
  const holder = startFakeSync();
  try {
    fs.writeFileSync(LOCK_FILE, String(holder.pid));
    expect(removeStaleLock()).toBe(false);
    expect(readLock()).toBe(String(holder.pid));
  } finally {
    holder.kill();
  }
});

test('releasing never removes a lock belonging to another run', () => {
  fs.writeFileSync(LOCK_FILE, '2147483646');
  releaseLock();
  expect(fs.existsSync(LOCK_FILE)).toBe(true);
});

test('the lock is released when the process is interrupted', () => {
  // A real child, really signalled — process.on('SIGINT') cannot be faked.
  const script = `
    const { acquireLock } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'lock.js'))});
    acquireLock();
    process.send && process.send('locked');
    setTimeout(() => {}, 10000);
  `;
  const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore', env: childEnv });

  // Wait for the lock to appear, then interrupt.
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(LOCK_FILE) && Date.now() < deadline) {
    execFileSync('sleep', ['0.05']);
  }
  expect(fs.existsSync(LOCK_FILE)).toBe(true);

  child.kill('SIGINT');
  const gone = Date.now() + 5000;
  while (fs.existsSync(LOCK_FILE) && Date.now() < gone) {
    execFileSync('sleep', ['0.05']);
  }
  expect(fs.existsSync(LOCK_FILE)).toBe(false);
});
