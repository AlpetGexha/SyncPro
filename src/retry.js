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
