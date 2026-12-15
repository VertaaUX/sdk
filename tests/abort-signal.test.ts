/**
 * Abort signal + per-request timeout regression suite (PORT-01 + PORT-02).
 *
 * Covers:
 *   1. user-signal abort cancels in-flight request
 *   2. per-request timeoutMs overrides global default
 *   3. fresh budget per retry (D-05 contract)
 *   4. cleanup releases timer and listener (D-04 / Pitfall 1)
 *
 * Helpers (`mockResponse`, mock-fetch idiom) are duplicated inline from
 * `tests/client.test.ts` per testing.md "real implementations over mocks;
 * mock only at boundaries" rather than promoting them to a test-only export.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

import { ConnectionError } from '../src';
import { HttpClient } from '../src/http-client';

// ---------------------------------------------------------------------------
// Helpers (duplicated from tests/client.test.ts, intentional per testing.md)
// ---------------------------------------------------------------------------

function mockResponse(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
    clone: () => mockResponse(status, body),
  } as unknown as Response;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 1. user-signal abort cancels in-flight request
// ---------------------------------------------------------------------------

describe('CallOptions.signal', () => {
  it('user-signal abort cancels in-flight request', async () => {
    const controller = new AbortController();
    const mockFetch = vi.fn().mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = Object.assign(new Error('aborted'), {
              name: 'AbortError',
            });
            reject(err);
          });
        }),
    );
    const client = new HttpClient({
      apiKey: 'test_key_123',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 0,
    });

    const promise = client.request({
      method: 'GET',
      path: '/test',
      signal: controller.signal,
    });
    // Abort after a microtask so fetch has been entered.
    queueMicrotask(() => controller.abort());

    await expect(promise).rejects.toThrow(ConnectionError);
  });

  // -------------------------------------------------------------------------
  // 2. per-request timeoutMs overrides global default
  // -------------------------------------------------------------------------

  it('per-request timeoutMs overrides global default', async () => {
    const mockFetch = vi.fn().mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = Object.assign(new Error('aborted'), {
              name: 'AbortError',
            });
            reject(err);
          });
        }),
    );
    const client = new HttpClient({
      apiKey: 'test_key_123',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 0,
      timeout: 60_000, // global default = 60s
    });

    const start = Date.now();
    await expect(
      client.request({ method: 'GET', path: '/test', timeoutMs: 100 }),
    ).rejects.toThrow(ConnectionError);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(500); // aborted well before 60s
  });

  // -------------------------------------------------------------------------
  // 3. each retry attempt receives a fresh timeoutMs budget
  // -------------------------------------------------------------------------

  it('each retry attempt receives a fresh timeoutMs budget', async () => {
    let callCount = 0;
    const attemptEnteredAt: number[] = [];
    const mockFetch = vi.fn().mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const currentAttempt = callCount;
          callCount += 1;
          attemptEnteredAt.push(Date.now());
          // Attempt 0: fail with transient 500 after 60ms (well within 200ms budget)
          // Attempt 1: succeed with 200 after 60ms (proves fresh budget; if budgets
          // were shared across attempts, attempt 1 would inherit attempt 0's
          // partially-consumed 200ms timer and would race against the backoff).
          const status = currentAttempt === 0 ? 500 : 200;
          const body = currentAttempt === 0 ? { error: 'transient' } : { ok: true };
          const t = setTimeout(
            () => resolve(mockResponse(status, body)),
            60,
          );
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            const err = Object.assign(new Error('aborted'), {
              name: 'AbortError',
            });
            reject(err);
          });
        }),
    );
    const client = new HttpClient({
      apiKey: 'test_key_123',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 2,
      timeout: 200,
    });

    const result = await client.request({ method: 'GET', path: '/test' });

    expect(attemptEnteredAt).toHaveLength(2);
    expect(result).toEqual({ ok: true });
    expect(callCount).toBe(2);
  });

  // -------------------------------------------------------------------------
  // 5. abort during retry backoff is observed before next attempt (CR-01)
  // -------------------------------------------------------------------------

  it('abort during retry backoff is observed before next attempt', async () => {
    const controller = new AbortController();
    let callCount = 0;
    const mockFetch = vi.fn().mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          callCount += 1;
          // Attempt 0: respond with 500 quickly so we enter the backoff sleep.
          // Attempt 1, if entered, would also respond with 500.
          const t = setTimeout(
            () => resolve(mockResponse(500, { error: 'transient' })),
            10,
          );
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            const err = Object.assign(new Error('aborted'), {
              name: 'AbortError',
            });
            reject(err);
          });
        }),
    );
    const client = new HttpClient({
      apiKey: 'test_key_123',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 2,
      timeout: 5_000,
    });

    const promise = client.request({
      method: 'GET',
      path: '/test',
      signal: controller.signal,
    });
    // baseDelayMs = 300 + jitter, so abort at 50ms lands deep inside the
    // exponential-backoff sleep between attempt 0 and attempt 1.
    setTimeout(() => controller.abort(), 50);

    await expect(promise).rejects.toBeInstanceOf(ConnectionError);
    // Critical assertion: the second fetch attempt was never entered because
    // the abort short-circuited the backoff sleep.
    expect(callCount).toBe(1);
  });

  // -------------------------------------------------------------------------
  // 4. cleanup releases timer and listener (D-04 / Pitfall 1)
  // -------------------------------------------------------------------------

  it('cleanup releases timer and listener', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const mockFetch = vi
      .fn()
      .mockResolvedValue(mockResponse(200, { ok: true }));
    const client = new HttpClient({
      apiKey: 'test_key_123',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 0,
      timeout: 5_000,
    });

    await client.request({ method: 'GET', path: '/test' });

    // cleanup() ran on the success path; the timeout timer was cleared.
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });
});
