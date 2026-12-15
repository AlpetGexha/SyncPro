import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** `.claude/syncPro` — the tool this console is a window onto. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const CONFIG_FILE = path.join(ROOT, 'config.json');
export const ENV_FILE = path.join(ROOT, '.env');
export const LOCK_FILE = path.join(ROOT, '.sync.lock');
export const LOGS_DIR = path.join(ROOT, 'logs');
export const TARGET_DIR = path.join(ROOT, 'target-repo');
export const COMMITS_DIR = path.join(TARGET_DIR, 'records', 'commits');
export const PRS_DIR = path.join(TARGET_DIR, 'records', 'prs');
export const INDEX_FILE = path.join(TARGET_DIR, 'records', 'index.json');
export const THREADS_DIR = path.join(TARGET_DIR, 'pr-threads');
export const SYNC_SCRIPT = path.join(ROOT, 'sync.sh');

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export const exists = (file) => fs.existsSync(file);
