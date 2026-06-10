#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_DIR="${SCRIPT_DIR}/logs"
LOG_FILE="${LOG_DIR}/sync-$(date +%Y-%m-%d).log"

mkdir -p "${LOG_DIR}"

# nvm node may not be on PATH in a non-interactive cron shell
export PATH="/home/dev03/.nvm/versions/node/v25.9.0/bin:${PATH}"

echo "──────────────────────────────────────────" >> "${LOG_FILE}"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting sync" >> "${LOG_FILE}"

cd "${SCRIPT_DIR}"

node index.js "$@" >> "${LOG_FILE}" 2>&1
EXIT_CODE=$?

if [ ${EXIT_CODE} -eq 0 ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Sync completed successfully" >> "${LOG_FILE}"
else
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Sync FAILED (exit ${EXIT_CODE})" >> "${LOG_FILE}"
fi

exit ${EXIT_CODE}
