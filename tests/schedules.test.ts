import { describe, expect, it, vi } from 'vitest';
import { VertaaUX, type Schedule } from '../src';

const saved: Schedule = {
  id: 'weekly',
  name: 'Weekly report',
  url: 'https://example.com',
  mode: 'basic',
  enabled: true,
  cron_expression: '0 9 * * 1',
  alert_on_fail: false,
  alert_on_score_drop: true,
  created_at: '2026-03-01T00:00:00Z',
};

const run = {
  id: 'first-run',
  audit_id: 'first-audit',
  status: 'completed',
  score: 0,
  started_at: '2026-03-02T09:00:00Z',
};

function setup(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(body));
  const client = new VertaaUX({ apiKey: 'fixture', fetch, maxRetries: 0 });
  return { client, fetch };
}

describe('schedule response compatibility', () => {
  it('reads a wrapped detail directly and preserves the original schedule and run IDs', async () => {
    const schedule = { ...saved, runs: [run] };
    const { client, fetch } = setup({ schedule });
    const result = await client.schedules.retrieve('week/one');

    expect(result.cron_expression).toBe(saved.cron_expression);
    expect(result.alert_on_fail).toBe(false);
    expect(result.recent_runs).toEqual([run]);
    expect(result).toHaveProperty('schedule', schedule);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0]).toMatch(/\/schedules\/week%2Fone$/);
  });

  it('returns the saved update without a second request or a fabricated run history', async () => {
    const schedule = { ...saved, enabled: false, updated_at: '2026-04-04T00:00:00Z' };
    const { client, fetch } = setup({ schedule });
    const result = await client.schedules.update('weekly', { enabled: false });

    expect(result.enabled).toBe(false);
    expect(result.created_at).toBe(saved.created_at);
    expect(result).toHaveProperty('updated_at', schedule.updated_at);
    expect(result).toHaveProperty('schedule', schedule);
    expect(result).not.toHaveProperty('recent_runs');
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ enabled: false }),
    });
  });

  it('keeps canonical recent_runs even when the legacy runs field is present', async () => {
    const { client } = setup({ schedule: { ...saved, recent_runs: [], runs: [run] } });
    expect((await client.schedules.retrieve('weekly')).recent_runs).toEqual([]);
  });

  it('accepts a bare schedule on both methods', async () => {
    const { client } = setup(saved);
    expect(await client.schedules.retrieve('weekly')).toEqual(saved);
    expect(await client.schedules.update('weekly', { enabled: true })).toEqual(saved);
  });

  it('leaves create and list envelopes unchanged', async () => {
    const { client } = setup({ schedule: saved });
    const created = await client.schedules.create({
      url: saved.url, name: saved.name, cron_expression: saved.cron_expression,
    });
    expect(created).toEqual({ schedule: saved });
    const list = setup({ schedules: [saved] });
    expect(await list.client.schedules.list()).toEqual({ schedules: [saved] });
  });
});
