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
cd .gemini/syncPro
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
cd .gemini/syncPro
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
│   └── bitbucket.js  # Bitbucket API client (optional, for future use)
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

- **Force-push**: the script uses `--force` when pushing to `main`. This is intentional — it replays history in chronological order. Do not use the target repo for anything else.
- **PR detection**: PRs are extracted from Bitbucket-style merge commit messages (`Merged in <branch> (pull request #N)`). This works without any Bitbucket credentials.
- **Author filter**: `commitAuthorName` is matched case-insensitively as a substring, so `"Alpet"` matches `"Alpet Gexha"`.
