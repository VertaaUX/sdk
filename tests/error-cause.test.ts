/**
 * Error#cause chain regression tests (PORT-03 / D-12).
 *
 * Verifies that the ConnectionError wrap sites in src/http-client.ts thread
 * the original underlying error via the ES2022 `Error#cause` field, and
 * that the typed-error instanceof chain still resolves through the wrap.
 */

import { describe, it, expect, vi } from 'vitest';

import { APIError, AuthenticationError, ConnectionError, VertaaUXError } from '../src';
import { HttpClient } from '../src/http-client';

function mockResponse(status: number, body?: unknown, opts?: { jsonError?: unknown }): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => {
      if (opts?.jsonError) throw opts.jsonError;
      return body;
    },
    text: async () => JSON.stringify(body),
    clone: () => mockResponse(status, body, opts),
  } as unknown as Response;
}

describe('Error#cause chain', () => {
  it('ConnectionError from max-retries carries last network error via .cause', async () => {
    const networkError = new TypeError('fetch failed: ECONNREFUSED');
    const mockFetch = vi.fn().mockRejectedValue(networkError);
    const client = new HttpClient({
      apiKey: 'test',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 2,
    });

    let caught: unknown;
    try {
      await client.request({ method: 'GET', path: '/test' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(ConnectionError);
    expect(caught).toBeInstanceOf(VertaaUXError);
    expect((caught as Error).cause).toBeInstanceOf(TypeError);
  });

  it('ConnectionError from timeout carries original AbortError via .cause', async () => {
    const abortError = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const mockFetch = vi.fn().mockRejectedValueOnce(abortError);
    const client = new HttpClient({
      apiKey: 'test',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 0,
      timeout: 100,
    });

    let caught: unknown;
    try {
      await client.request({ method: 'GET', path: '/test' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(ConnectionError);
    expect((caught as Error).cause).toBe(abortError);
    expect(((caught as Error).cause as Error).name).toBe('AbortError');
  });

  it('instanceof chain: VertaaUXError + ConnectionError + cause TypeError', async () => {
    const networkError = new TypeError('fetch failed');
    const mockFetch = vi.fn().mockRejectedValue(networkError);
    const client = new HttpClient({
      apiKey: 'test',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 0,
    });

    let caught: unknown;
    try {
      await client.request({ method: 'GET', path: '/test' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(VertaaUXError);
    expect(caught).toBeInstanceOf(ConnectionError);
    expect((caught as Error).cause).toBeInstanceOf(TypeError);
  });

  it('typed errors carry body-parse error via .cause when response body fails to parse', async () => {
    const parseError = new SyntaxError('Unexpected token < in JSON at position 0');
    const mockFetch = vi
      .fn()
      .mockResolvedValue(mockResponse(502, undefined, { jsonError: parseError }));
    const client = new HttpClient({
      apiKey: 'test',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 0,
    });

    let caught: unknown;
    try {
      await client.request({ method: 'GET', path: '/test' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(APIError);
    expect((caught as APIError).statusCode).toBe(502);
    expect((caught as Error).cause).toBeInstanceOf(SyntaxError);
    expect(((caught as Error).cause as Error).message).toContain('Unexpected token');
  });

  it('typed errors from API response with clean body have undefined cause', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(mockResponse(401, { message: 'bad key' }));
    const client = new HttpClient({
      apiKey: 'test',
      fetch: mockFetch as unknown as typeof fetch,
      maxRetries: 0,
    });

    let caught: unknown;
    try {
      await client.request({ method: 'GET', path: '/test' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(AuthenticationError);
    expect((caught as Error).cause).toBeUndefined();
  });
});
