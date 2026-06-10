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
