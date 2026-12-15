import fs from 'node:fs';
import { CONFIG_FILE, ENV_FILE, readJson, exists } from './paths.js';

/**
 * The tool's config, plus a health read of the pieces a run needs.
 *
 * `.env` is parsed only to answer "is a token present" — the value never
 * leaves this function, because this console is reachable across the LAN.
 */
export function loadConfig() {
  const config = readJson(CONFIG_FILE, {}) || {};
  const filter = config.filter || {};
  const authors = Array.isArray(filter.commitAuthorName)
    ? filter.commitAuthorName
    : [filter.commitAuthorName].filter(Boolean);

  return {
    sourcePath: config.source?.repoPath ?? null,
    bitbucket: config.source?.bitbucket ?? null,
    target: config.target ?? {},
    targetUrl:
      config.target?.owner && config.target?.repo
        ? `https://github.com/${config.target.owner}/${config.target.repo}`
        : null,
    authors,
    identity: config.githubIdentity ?? {},
  };
}

/** Which env keys are set, never what they are set to. */
export function envPresence() {
  const keys = ['GITHUB_TOKEN', 'GITHUB_NOREPLY_EMAIL', 'BITBUCKET_USER', 'BITBUCKET_APP_PASSWORD'];
  const present = new Set();
  if (exists(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
      const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)$/);
      if (match && match[2].trim()) present.add(match[1]);
    }
  }
  return Object.fromEntries(keys.map((key) => [key, present.has(key)]));
}
