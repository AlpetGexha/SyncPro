const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

/**
 * sync.sh run from a scratch copy, so neither the real logs/ nor the real sync
 * is ever touched. The fake index.js prints a line and then hangs, like a run
 * part-way through its PR loop.
 */
function scratchSync() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncpro-sh-'));
  fs.copyFileSync(path.join(__dirname, '..', 'sync.sh'), path.join(dir, 'sync.sh'));
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    "console.log('Creating GitHub Pull Requests...'); setInterval(() => {}, 1000);"
  );
  return dir;
}

const waitFor = (check, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    execFileSync('sleep', ['0.05']);
  }
};

const logOf = (dir) => {
  const logs = path.join(dir, 'logs');
  if (!fs.existsSync(logs)) return '';
  return fs.readdirSync(logs).map((name) => fs.readFileSync(path.join(logs, name), 'utf8')).join('');
};

jest.setTimeout(15000);

/**
 * The regression: the 2026-12-15 16:35 run was killed with its whole process
 * group mid-PR. It left no end line and wrote nothing to stderr, so cron
 * mailed nothing and the console showed it "unfinished" — a failure no one
 * was ever told about.
 */
test.each(['SIGTERM', 'SIGINT', 'SIGHUP'])('a run killed with %s still records and reports the failure', async (signal) => {
  const dir = scratchSync();
  try {
    // detached: its own process group, as cron or a terminal would give it.
    const child = spawn('bash', ['sync.sh'], { cwd: dir, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)));

    waitFor(() => logOf(dir).includes('Creating GitHub Pull Requests'));
    process.kill(-child.pid, signal);
    const code = await exited;

    expect(logOf(dir)).toMatch(/Sync FAILED \(exit \d+\)/);
    expect(stderr).toMatch(/SyncPro FAILED/);
    expect(code).not.toBe(0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
