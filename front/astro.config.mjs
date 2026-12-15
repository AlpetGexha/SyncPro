// @ts-check
import { defineConfig } from 'astro/config';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const syncRoot = path.resolve(root, '..');

/** 127.0.0.1, ::1, and the IPv4-mapped form Node reports on a dual-stack socket. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Every address this machine answers on. The server binds 0.0.0.0 so the
 * console can be read from a phone or another desk, but "this machine" then has
 * to be judged by host rather than by interface — a browser on this very box
 * arrives from the LAN address, not from loopback.
 */
function localAddresses() {
  const addresses = new Set(LOOPBACK);
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      addresses.add(entry.address);
      if (entry.family === 'IPv4') addresses.add(`::ffff:${entry.address}`);
    }
  }
  return addresses;
}

const normaliseAddress = (value) => `${value || ''}`.split('%')[0];

/**
 * Does the Host header name localhost or an IP literal — a host a DNS-rebinding
 * page cannot claim? It is the rule Vite applies to pages, repeated here because
 * these API middlewares run before Vite's own host check.
 */
function trustedHost(req) {
  try {
    const hostname = new URL(`http://${req.headers.host || ''}`).hostname.replace(/^\[|\]$/g, '');
    return hostname === 'localhost' || hostname.endsWith('.localhost') || net.isIP(hostname) !== 0;
  } catch {
    return false;
  }
}

const json = (res, code, body) => {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/**
 * Reading is open across the LAN; writing is not.
 *
 * The three write endpoints below start a process that pushes to GitHub, delete
 * a lock, and rewrite files on disk. Nothing here authenticates, so they are
 * refused from any address that is not this machine unless the operator opts in
 * with `SYNCPRO_ALLOW_LAN=1`.
 *
 * The address alone is not enough: a page from any other site, open in a
 * browser on this machine, also arrives from here. So a write must also name a
 * trusted host and come from the console's own origin as JSON, which a
 * cross-site form or `no-cors` fetch cannot send.
 */
function guard(req, res, what) {
  const origin = req.headers.origin;
  const isJson = `${req.headers['content-type'] || ''}`.startsWith('application/json');
  if (!trustedHost(req) || (origin && origin !== `http://${req.headers.host}`) || !isJson) {
    json(res, 403, {
      error: 'cross-site request refused',
      detail: `${what} can only be triggered from this console's own page.`,
    });
    return false;
  }
  if (process.env.SYNCPRO_ALLOW_LAN === '1') return true;
  const from = normaliseAddress(req.socket.remoteAddress);
  if (localAddresses().has(from)) return true;
  json(res, 403, {
    error: 'read-only from this address',
    detail: `${what} can only be triggered from the machine running the console; this request came from ${from}. Restart with SYNCPRO_ALLOW_LAN=1 to allow it — but note the console has no authentication.`,
  });
  return false;
}

/** `GET /api/status` — polled by the rail. Cheap: three stats and a log tail. */
function statusApi() {
  return {
    name: 'syncpro-status',
    configureServer(server) {
      server.middlewares.use('/api/status', async (req, res) => {
        if (!trustedHost(req)) return json(res, 403, { error: 'unknown host' });
        try {
          const { syncStatus, logTail } = await import('./src/lib/status.js');
          const status = syncStatus();
          const url = new URL(req.url || '/', 'http://localhost');
          if (url.searchParams.get('tail')) status.tail = logTail(Number(url.searchParams.get('tail')) || 40);
          json(res, 200, status);
        } catch (error) {
          json(res, 500, { error: `${error.message}` });
        }
      });
    },
  };
}

/**
 * `POST /api/run` — fire one sync now.
 *
 * Spawns `sync.sh` detached so the run outlives this dev server, and returns as
 * soon as it has a pid: a full sync takes tens of seconds and opens pull
 * requests on GitHub, so the button reports "started", not "finished". The
 * transcript then arrives through /api/status?tail.
 */
function runApi() {
  const MODES = {
    full: [],
    info: ['-i'],
    'without-pr': ['--without-pr'],
    'without-commit': ['--without-commit'],
  };

  return {
    name: 'syncpro-run',
    configureServer(server) {
      server.middlewares.use('/api/run', async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        if (!guard(req, res, 'A sync')) return;

        try {
          const body = await readBody(req);
          const mode = body.mode || 'info';
          if (!(mode in MODES)) return json(res, 400, { error: `unknown mode ${mode}` });

          const [{ spawn }, { syncStatus }, fsMod] = await Promise.all([
            import('node:child_process'),
            import('./src/lib/status.js'),
            import('node:fs'),
          ]);
          const fs = fsMod.default;

          const script = path.join(syncRoot, 'sync.sh');
          if (!fs.existsSync(script)) return json(res, 500, { error: `missing ${script}` });

          // Ask the process table as well as the lock: a run started from a
          // terminal holds no interest in this console's opinion, and starting a
          // second one force-pushes the same branch from two places.
          const status = syncStatus();
          if (status.running) {
            return json(res, 409, {
              error: 'already running',
              detail: `A sync is in flight as PID ${status.pids.join(', ')}; let it finish.`,
            });
          }
          if (status.lock && !status.lock.stale) {
            return json(res, 409, { error: 'locked', detail: `.sync.lock holds PID ${status.lock.pid}.` });
          }

          const child = spawn('bash', [script, ...MODES[mode]], {
            cwd: syncRoot,
            detached: true,
            stdio: 'ignore',
            env: process.env,
          });
          child.unref();

          json(res, 202, {
            ok: true,
            mode,
            pid: child.pid,
            detail:
              mode === 'info'
                ? 'Dry run started — it scans and writes nothing.'
                : 'Sync started — the transcript appears once it writes its first line.',
          });
        } catch (error) {
          json(res, 500, { error: `${error.message}` });
        }
      });
    },
  };
}

/**
 * `POST /api/unlock` — remove a lock whose process is gone.
 *
 * Refuses to touch a live lock, because the only thing worse than a sync that
 * will not start is two syncs force-pushing the same branch.
 */
function unlockApi() {
  return {
    name: 'syncpro-unlock',
    configureServer(server) {
      server.middlewares.use('/api/unlock', async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        if (!guard(req, res, 'Clearing the lock')) return;

        try {
          const [{ syncStatus }, { createRequire }] = await Promise.all([
            import('./src/lib/status.js'),
            import('node:module'),
          ]);
          const status = syncStatus();

          if (!status.lock) return json(res, 200, { ok: true, detail: 'No lock file.' });
          if (!status.lock.stale) {
            return json(res, 409, {
              error: 'lock is live',
              detail: `PID ${status.lock.pid} is still running. Stop it before clearing the lock.`,
            });
          }
          // A run may have reclaimed the lock since the reading above; this
          // removes it only if it is still stale at the moment of removal.
          const { removeStaleLock } = createRequire(path.join(syncRoot, 'index.js'))('./src/lock.js');
          if (!removeStaleLock()) {
            return json(res, 409, {
              error: 'lock is live',
              detail: 'A sync took the lock a moment ago, so it was left in place.',
            });
          }
          json(res, 200, { ok: true, detail: `Cleared stale lock (PID ${status.lock.pid}).` });
        } catch (error) {
          json(res, 500, { error: `${error.message}` });
        }
      });
    },
  };
}

/**
 * `POST /api/scrub` — rewrite logs/ with credentials removed.
 *
 * A failing `git fetch` prints the whole tokenised remote URL, so the history in
 * logs/ contains live-looking tokens in plain text. The console redacts them on
 * render; this makes the files on disk match.
 */
function scrubApi() {
  return {
    name: 'syncpro-scrub',
    configureServer(server) {
      server.middlewares.use('/api/scrub', async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        if (!guard(req, res, 'Scrubbing the logs')) return;

        try {
          const fs = (await import('node:fs')).default;
          const dir = path.join(syncRoot, 'logs');
          if (!fs.existsSync(dir)) return json(res, 200, { ok: true, scrubbed: 0, detail: 'No logs directory.' });

          const patterns = [
            [/gh[pousr]_[A-Za-z0-9]{20,}/g, 'ghp_***REDACTED***'],
            [/github_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_***REDACTED***'],
            [/(https:\/\/)[^@\s/]+(@)/g, '$1***REDACTED***$2'],
          ];

          let scrubbed = 0;
          for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.log'))) {
            const file = path.join(dir, name);
            const before = fs.readFileSync(file, 'utf8');
            let after = before;
            for (const [pattern, replacement] of patterns) after = after.replace(pattern, replacement);
            if (after !== before) {
              fs.writeFileSync(file, after);
              scrubbed += 1;
            }
          }
          json(res, 200, {
            ok: true,
            scrubbed,
            detail: scrubbed
              ? `Redacted credentials in ${scrubbed} log file${scrubbed === 1 ? '' : 's'}. Rotate the token if it was ever live.`
              : 'Nothing to redact.',
          });
        } catch (error) {
          json(res, 500, { error: `${error.message}` });
        }
      });
    },
  };
}

/**
 * `POST /api/merge` — merge the sync pull requests that are stuck open.
 *
 * `createGithubPR` opens the PR and then merges it; when that second step fails
 * (usually "Base branch was modified" when two merges race) the PR stays open
 * forever and its `pr-threads/<n>.md` never reaches main. Re-running the sync
 * does not help — `fetchExistingPRBranches` skips any PR that already has a
 * branch — so this is the only path that closes them.
 *
 * Merges one at a time, re-reading nothing and tolerating individual failures:
 * the same race that created the backlog can bite again mid-loop, and one bad
 * merge should not strand the rest.
 */
function mergeApi() {
  return {
    name: 'syncpro-merge',
    configureServer(server) {
      server.middlewares.use('/api/merge', async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        if (!guard(req, res, 'Merging pull requests')) return;

        try {
          const fs = (await import('node:fs')).default;

          // The dev server never loads .env; the token is read here and only here.
          const envFile = path.join(syncRoot, '.env');
          const token = fs.existsSync(envFile)
            ? (fs.readFileSync(envFile, 'utf8').match(/^\s*GITHUB_TOKEN\s*=\s*(.+)$/m) || [])[1]?.trim()
            : null;
          if (!token) return json(res, 400, { error: 'no GITHUB_TOKEN in .env' });

          const config = JSON.parse(fs.readFileSync(path.join(syncRoot, 'config.json'), 'utf8'));
          const { owner, repo } = config.target;

          const { createRequire } = await import('node:module');
          const require = createRequire(path.join(syncRoot, 'index.js'));
          const { Octokit } = require('@octokit/rest');
          const octokit = new Octokit({ auth: token });

          const open = await octokit.paginate(octokit.rest.pulls.list, {
            owner,
            repo,
            state: 'open',
            per_page: 100,
          });
          const stuck = open.filter((pr) => pr.head.ref.startsWith('sync/pr-'));
          if (!stuck.length) return json(res, 200, { ok: true, merged: 0, detail: 'No stuck pull requests.' });

          const merged = [];
          const failed = [];
          for (const pr of stuck) {
            try {
              await octokit.rest.pulls.merge({
                owner,
                repo,
                pull_number: pr.number,
                merge_method: 'squash',
              });
              merged.push(pr.number);
            } catch (error) {
              failed.push(`#${pr.number}: ${error.message.split('\n')[0]}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 1200));
          }

          return json(res, 200, {
            ok: true,
            merged: merged.length,
            failed,
            detail: `Merged ${merged.length} of ${stuck.length} stuck pull request(s).${failed.length ? ` Failed — ${failed.join('; ')}` : ''} Refresh the mirror with any run to pick up the records.`,
          });
        } catch (error) {
          return json(res, 500, { error: `${error.message}` });
        }
      });
    },
  };
}

/** New log lines and new records should refresh the page without a restart. */
function watchSyncData() {
  return {
    name: 'syncpro-watch',
    configureServer(server) {
      for (const dir of ['logs', 'target-repo/records', 'config.json']) {
        server.watcher.add(path.join(syncRoot, dir));
      }
      const reload = (file) => {
        if (!file.startsWith(syncRoot) || file.startsWith(root)) return;
        server.moduleGraph.invalidateAll();
        server.ws.send({ type: 'full-reload', path: '*' });
      };
      server.watcher.on('add', reload);
      server.watcher.on('change', reload);
      server.watcher.on('unlink', reload);
    },
  };
}

export default defineConfig({
  server: { host: '0.0.0.0', port: 9997 },
  devToolbar: { enabled: false },
  vite: {
    plugins: [watchSyncData(), statusApi(), runApi(), unlockApi(), scrubApi(), mergeApi()],
    server: {
      // Only the Astro project. `syncRoot` must never be listed here — Vite's
      // /@fs/ endpoint would then serve .env and the tokenised logs to the LAN.
      fs: { allow: [root] },
      watch: { ignored: ['**/node_modules/**', '**/.git/**', '**/target-repo/.git/**'] },
    },
  },
});
