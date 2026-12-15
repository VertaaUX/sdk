/**
 * Schedules API resource.
 *
 * @module resources/schedules
 */

import type { HttpClient } from '../http-client';
import type {
  Schedule,
  ScheduleCreateParams,
  ScheduleUpdateParams,
  ScheduleListParams,
  ScheduleListResponse,
  ScheduleCreateResponse,
} from '../types';
import type { CallOptions } from '../types/config';

type ScheduleDetail = Schedule & { runs?: Schedule['recent_runs'] };
type ScheduleResponse = ScheduleDetail | { schedule: ScheduleDetail };

/** Expose the declared Schedule fields without discarding legacy .schedule access. */
function readSchedule(response: ScheduleResponse): Schedule {
  const detail = 'schedule' in response ? response.schedule : response;
  const { runs, ...fields } = detail;
  const recentRuns = fields.recent_runs ?? runs;
  return {
    ...response,
    ...fields,
    ...(recentRuns === undefined ? {} : { recent_runs: recentRuns }),
  };
}

/**
 * Schedules API - Create and manage scheduled audits.
 *
 * @example
 * ```typescript
 * const { schedule } = await client.schedules.create({
 *   url: 'https://example.com',
 *   name: 'Weekly Audit',
 *   cron_expression: '0 9 * * 1',
 * });
 * ```
 */
export class SchedulesAPI {
  constructor(private readonly http: HttpClient) {}

  async create(
    params: ScheduleCreateParams,
    options?: CallOptions
  ): Promise<ScheduleCreateResponse> {
    return this.http.request<ScheduleCreateResponse>({
      method: 'POST',
      path: '/schedules',
      body: params,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    });
  }

  async retrieve(scheduleId: string, options?: CallOptions): Promise<Schedule> {
    const response = await this.http.request<ScheduleResponse>({
      method: 'GET',
      path: `/schedules/${encodeURIComponent(scheduleId)}`,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    });
    return readSchedule(response);
  }

  async list(
    params?: ScheduleListParams,
    options?: CallOptions
  ): Promise<ScheduleListResponse> {
    return this.http.request<ScheduleListResponse>({
      method: 'GET',
      path: '/schedules',
      query: params as Record<string, string | boolean | undefined>,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    });
  }

  async update(
    scheduleId: string,
    params: ScheduleUpdateParams,
    options?: CallOptions
  ): Promise<Schedule> {
    const response = await this.http.request<ScheduleResponse>({
      method: 'PATCH',
      path: `/schedules/${encodeURIComponent(scheduleId)}`,
      body: params,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    });
    return readSchedule(response);
  }

  async delete(scheduleId: string, options?: CallOptions): Promise<void> {
    await this.http.request<void>({
      method: 'DELETE',
      path: `/schedules/${encodeURIComponent(scheduleId)}`,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    });
  }
}
