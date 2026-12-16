# SyncPro

Syncs your commit and pull request metadata from a **local Bitbucket git repo** to a public **GitHub mirror repo** — preserving original dates and messages so everything shows up on your GitHub contribution graph.

No source code, diffs, or patches are ever copied. Only metadata.

---

## What it syncs

| Type | Fields synced |
|------|--------------|
| Commits | SHA, author name, author email, date, commit message |
| Pull Requests | PR number, title, description, merge date |

Each item becomes a real git commit in the target repo — authored and committed with your GitHub identity and the **original date** — so it registers as a contribution on your GitHub profile.

---

## How it works

1. Reads all commits from the local git repo (`git log`) and filters by author name.
2. Reads all PRs from merge commits (`git log --merges`) — no Bitbucket API needed. It identifies your PRs by checking that the branch commits are authored by you.
3. Clones (or updates) the target GitHub repo locally.
4. For each new commit or PR not already synced, writes a JSON record file and creates a git commit with the **original date and message**.
5. Force-pushes to `main` on the target repo.

Re-running is safe — already-synced items are skipped.

---

## Setup

### 1. Install dependencies

```bash
cd .claude/syncPro
npm install
```

### 2. Create `.env`

```bash
cp .env.example .env
```

Edit `.env` and add your GitHub personal access token:

```
GITHUB_TOKEN=ghp_your_token_here
```

The token needs `repo` scope (read/write) on the target GitHub repo.

### 3. Configure `config.json`

```json
{
  "source": {
    "type": "local-git",
    "repoPath": "/absolute/path/to/your/local/repo"
  },
  "target": {
    "owner": "YourGitHubUsername",
    "repo": "your-mirror-repo"
  },
  "filter": {
    "commitAuthorName": "YourName"
  },
  "githubIdentity": {
    "name": "Your Full Name",
    "email": "YOUR_GITHUB_ID+YourUsername@users.noreply.github.com"
  }
}
```

**Finding your GitHub no-reply email:**  
Go to `https://api.github.com/users/YourUsername` and note your `id`. Your no-reply email is:
```
<id>+<username>@users.noreply.github.com
```
Using this email ensures every commit is linked to your GitHub account and counts toward your contribution graph.

---

## Usage

```bash
cd .claude/syncPro
node index.js
```

Run it whenever you want to sync new work. It only processes items not already in the target repo.

### Example output

```
Cloning target repo...

Reading commits from local repo: /path/to/repo
  787 / 1414 commits by "Alpet" — 0 new

Reading PRs from local repo...
  151 PRs by "Alpet" — 3 new

  PR    #336  [2026-06-09] Implement onboarding compliance check reminder flow
  PR    #337  [2026-06-10] Fix attendance export filter
  PR    #338  [2026-06-10] Security patch

Pushing to GitHub...

Done. Synced 0 commit(s) and 3 PR(s).
```

---

## Console (web UI)

A small Astro app in `front/` that reads the same data the CLI does and can start
runs. Nothing is duplicated: it imports `src/git-local.js` and `src/filter.js`
directly, so the two can never disagree about what counts as your commit.

```bash
cd .claude/syncPro/front
npm install
npm run dev          # http://127.0.0.1:9997 (this machine only)
```

| Page | What it answers |
|------|-----------------|
| Overview | Is the mirror current, and what is blocking it — each finding with the button that fixes it |
| Pending | Exactly what the next run would push, and which PR records never became a GitHub pull request |
| Activity | The contribution graph as computed from the source repo, with unmirrored days ringed |
| Runs | Every run in `logs/`, its transcript, and the real success rate |
| Config | Source, target, identity, which credentials are set, and every author the filter ignores |

Actions: **Dry run** (`-i`), **Sync now**, **Records only** (`--without-pr`),
**PRs only** (`--without-commit`), plus **Clear lock** and **Scrub logs** where
the health checks find a reason for them.

The console listens on 127.0.0.1 only. `npm run dev:lan` opens it to the LAN
for reading — commit messages, PR titles and contributor emails included — while
the four write endpoints stay refused from any other machine unless you also set
`SYNCPRO_ALLOW_LAN=1`. There is no authentication — use `dev:lan` only on a
trusted network.

Tests: `cd front && npm test`.

---

## Project structure

```
syncPro/
├── index.js          # Entry point
├── config.json       # Source repo, target repo, author filter, GitHub identity
├── .env              # GITHUB_TOKEN (never committed)
├── .env.example      # Token template
├── .gitignore        # Excludes node_modules/, .env, target-repo/
├── src/
│   ├── sync.js       # Orchestration: clone → filter → commit → push
│   ├── git-local.js  # Read commits and PRs from local git history
│   ├── filter.js     # Author filtering
│   ├── github.js     # GitHub API client (Octokit)
│   └── github-prs.js # Opens the mirrored pull requests on GitHub
├── front/            # Astro console on :9997 (see above)
└── target-repo/      # Local clone of target repo (gitignored, auto-managed)
```

---

## Records layout in the target repo

```
records/
├── commits/
│   └── <sha>.json      # One file per commit
├── prs/
│   └── <number>.json   # One file per PR
└── index.json          # Summary index with lastSync timestamp
```

---

## Notes

- **Credentials never touch disk.** The remote URL is plain
  `https://github.com/<owner>/<repo>.git`; the token is supplied per-call through
  a `credential.helper` that reads `$GITHUB_TOKEN` from the environment. Earlier
  versions embedded the token in the remote URL, which git wrote into
  `target-repo/.git/config` and echoed in plain text whenever a fetch failed —
  that is how live tokens reached `logs/`. If you are upgrading, the first run
  rewrites the stored URL, but **scrub `logs/` and rotate the token**, because
  the old ones are still in the history.
- **The lock reclaims itself.** `.sync.lock` is honoured only while its PID is
  a live `node index.js` running from this folder — after a reboot the PID can
  belong to any other app; a lock left by a crashed or killed run is taken over with a note, and
  the process releases it on `SIGINT`/`SIGTERM`/exit. Previously any unclean
  death disabled every later run — cron included — permanently and silently.
- **Failures reach cron.** `sync.sh` sends everything to the log, which used to
  mean a scheduled run could fail forever without saying so — cron mails what a
  job writes to stderr, and nothing was ever written there. A failed run now
  puts a summary and the last 25 log lines on stderr; a successful one stays
  silent. That includes a run killed with `SIGTERM`/`SIGINT`/`SIGHUP` and a run
  in which any GitHub PR failed. A run the lock refused exits 0 and shows as
  *skipped* in the console; one killed outright (`SIGKILL`, OOM, reboot) shows
  as *interrupted* once a later run starts or its log has been silent 10 minutes.
  Set `MAILTO` in the crontab (see `cron.example`).
- **PRs are opened in batches.** Each run opens at most 100 GitHub PRs, 3 s
  apart, to stay under GitHub's write limits (about 80 a minute, 500 an hour).
  A rate-limit answer is waited out and retried (up to 2 minutes); a PR that
  fails before it is opened has its branch removed so the next run retries it.
  A larger backlog drains over several runs.
- **Force-push**: the script uses `--force` when pushing to `main`. This is intentional — it replays history in chronological order. Do not use the target repo for anything else.
- **PR detection**: PRs are extracted from Bitbucket-style merge commit messages (`Merged in <branch> (pull request #N)`). This works without any Bitbucket credentials.
- **Author filter**: `commitAuthorName` is matched case-insensitively as a substring, so `"Alpet"` matches `"Alpet Gexha"`. Blank names are rejected — `""` would match every author.
