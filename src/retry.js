/** Longer than this and a run would rather fail and say so than sit waiting. */
const MAX_RATE_LIMIT_WAIT_MS = 2 * 60 * 1000;

/**
 * How long GitHub asks us to wait, or null when this is not a rate limit.
 *
 * Its secondary limit answers 403 or 429 with a Retry-After; its primary limit
 * answers 403 with x-ratelimit-remaining: 0 and the reset time. A 403 with
 * neither is a real permission error and stays terminal. A 429 without a
 * Retry-After means, per GitHub's docs, wait at least a minute.
 */
function rateLimitWaitMs(err) {
  if (err.status !== 403 && err.status !== 429) return null;
  const headers = err.response?.headers || {};
  let waitMs = null;
  if (headers['retry-after'] !== undefined) {
    waitMs = Number(headers['retry-after']) * 1000;
  } else if (headers['x-ratelimit-remaining'] === '0') {
    waitMs = Math.max(0, Number(headers['x-ratelimit-reset']) * 1000 - Date.now());
  } else if (err.status === 429) {
    waitMs = 60 * 1000;
  }
  return Number.isFinite(waitMs) ? waitMs : null;
}

/**
 * @param {object} [options]
 * @param {number[]} [options.retryOn] 4xx statuses to treat as transient.
 *   A 4xx normally means "this will fail the same way forever", so it is not
 *   retried. GitHub's merge endpoint breaks that rule: it answers 405 "Base
 *   branch was modified. Review and try the merge again." while it is still
 *   catching up with a merge that just landed, and the same call succeeds a
 *   moment later. Opt in per call site — never widen the default.
 */
async function withRetry(fn, { retries = 3, baseDelayMs = 500, retryOn = [] } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const waitMs = rateLimitWaitMs(err);
      if (waitMs !== null) {
        if (waitMs > MAX_RATE_LIMIT_WAIT_MS || attempt === retries) throw err;
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }
      const terminal = err.status >= 400 && err.status < 500 && !retryOn.includes(err.status);
      if (err.status && terminal) throw err;
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, baseDelayMs * 2 ** attempt));
      }
    }
  }
  throw lastError;
}

module.exports = { withRetry };
