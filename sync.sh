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

# `set -e` would kill the script here on a non-zero exit, before the FAILED
# banner below ever gets written — which is why 23 failed runs in logs/ look
# merely unterminated. `|| EXIT_CODE=$?` keeps the failure and the record.
EXIT_CODE=0

# A kill aimed at the whole run (Ctrl-C, `kill -- -PGID`, a closed terminal)
# used to take this script down with node, before either banner below — a
# failed run that left no record and mailed nothing. With a trap set, bash
# waits for node to exit and then carries on to report it. A non-empty handler
# matters: an empty one would make node ignore the signal too.
SIGNAL=""
for sig in TERM INT HUP; do
  trap "SIGNAL=SIG${sig}" "${sig}"
done

node index.js "$@" >> "${LOG_FILE}" 2>&1 || EXIT_CODE=$?

if [ -n "${SIGNAL}" ]; then
  echo "Interrupted by ${SIGNAL}." >> "${LOG_FILE}"
fi

if [ ${EXIT_CODE} -eq 0 ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Sync completed successfully" >> "${LOG_FILE}"
else
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Sync FAILED (exit ${EXIT_CODE})" >> "${LOG_FILE}"

  # cron mails whatever a job writes to stdout or stderr, and this script sends
  # every line to the log instead — so a failing scheduled run was completely
  # silent, which is the worst way for a backup-shaped job to break. On failure
  # only, put enough on stderr for that mail to be worth reading. A successful
  # run stays quiet so cron does not mail on every single sync.
  {
    echo "SyncPro FAILED (exit ${EXIT_CODE}) on $(hostname) at $(date '+%Y-%m-%d %H:%M:%S')"
    echo "Log: ${LOG_FILE}"
    echo
    # Logs written before the credential fix can still hold the token.
    tail -n 25 "${LOG_FILE}" | sed -E \
      -e 's/gh[pousr]_[A-Za-z0-9]{20,}/ghp_***REDACTED***/g' \
      -e 's/github_pat_[A-Za-z0-9_]{20,}/github_pat_***REDACTED***/g' \
      -e 's#(https://)[^@[:space:]/]+@#\1***REDACTED***@#g'
  } >&2
fi

exit ${EXIT_CODE}
