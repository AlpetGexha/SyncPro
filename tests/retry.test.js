const { withRetry } = require('../src/retry');

test('resolves immediately on first success', async () => {
  const fn = jest.fn().mockResolvedValue('ok');
  const result = await withRetry(fn);
  expect(result).toBe('ok');
  expect(fn).toHaveBeenCalledTimes(1);
});

test('retries on failure and resolves on second attempt', async () => {
  const fn = jest.fn()
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValue('ok');
  const result = await withRetry(fn, { retries: 2, baseDelayMs: 0 });
  expect(result).toBe('ok');
  expect(fn).toHaveBeenCalledTimes(2);
});

test('throws after exhausting all retries', async () => {
  const fn = jest.fn().mockRejectedValue(new Error('permanent'));
  await expect(withRetry(fn, { retries: 2, baseDelayMs: 0 })).rejects.toThrow('permanent');
  expect(fn).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
});

test('does not retry on 4xx errors', async () => {
  const err = Object.assign(new Error('bad request'), { status: 422 });
  const fn = jest.fn().mockRejectedValue(err);
  await expect(withRetry(fn, { retries: 3, baseDelayMs: 0 })).rejects.toThrow('bad request');
  expect(fn).toHaveBeenCalledTimes(1);
});

/**
 * GitHub answers its secondary rate limit with 403 or 429 and a Retry-After.
 * Treated as permanent, it failed the PR mid-way, which is the one thing the
 * paced batches exist to prevent.
 */
const rateLimited = (status, headers) => Object.assign(new Error('rate limited'), { status, response: { headers } });

test.each([
  ['429 with retry-after', 429, { 'retry-after': '0' }],
  ['403 with retry-after', 403, { 'retry-after': '0' }],
  ['403 with the primary limit spent', 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '0' }],
])('waits and retries a rate-limit answer: %s', async (_label, status, headers) => {
  const fn = jest.fn()
    .mockRejectedValueOnce(rateLimited(status, headers))
    .mockResolvedValue('ok');
  await expect(withRetry(fn, { baseDelayMs: 0 })).resolves.toBe('ok');
  expect(fn).toHaveBeenCalledTimes(2);
});

test('a plain 403 (no permission) is still not retried', async () => {
  const fn = jest.fn().mockRejectedValue(rateLimited(403, {}));
  await expect(withRetry(fn, { baseDelayMs: 0 })).rejects.toThrow('rate limited');
  expect(fn).toHaveBeenCalledTimes(1);
});

test('a rate limit that asks for too long a wait fails instead of hanging the run', async () => {
  const fn = jest.fn().mockRejectedValue(rateLimited(429, { 'retry-after': '3600' }));
  await expect(withRetry(fn, { baseDelayMs: 0 })).rejects.toThrow('rate limited');
  expect(fn).toHaveBeenCalledTimes(1);
});
