/**
 * Timezone helpers for event tools.
 */

export type TimezoneSource = 'argument' | 'env' | 'system' | 'all_day';

export class InvalidTimezoneError extends Error {
  constructor(public readonly timezone: string, public readonly source: TimezoneSource) {
    super(`Invalid timezone "${timezone}" (from ${source}). Use an IANA name such as "Asia/Seoul".`);
    this.name = 'InvalidTimezoneError';
  }
}

export function isValidTimezone(timezone: string): boolean {
  if (!timezone.trim()) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function getSystemTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/**
 * Resolve the timezone for a write call: explicit argument, then
 * TIMETREE_DEFAULT_TIMEZONE, then the system timezone.
 */
export function resolveTimezone(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): { timezone: string; source: TimezoneSource } {
  if (explicit !== undefined) {
    if (!isValidTimezone(explicit)) {
      throw new InvalidTimezoneError(explicit, 'argument');
    }
    return { timezone: explicit, source: 'argument' };
  }

  const fromEnv = env.TIMETREE_DEFAULT_TIMEZONE?.trim();
  if (fromEnv) {
    if (!isValidTimezone(fromEnv)) {
      throw new InvalidTimezoneError(fromEnv, 'env');
    }
    return { timezone: fromEnv, source: 'env' };
  }

  return { timezone: getSystemTimezone(), source: 'system' };
}

/**
 * Timezone for an event: all-day events keep UTC when no timezone is given,
 * because TimeTree stores all-day dates as UTC midnight and a local default
 * would shift the date.
 */
export function resolveEventTimezone(
  explicit: string | undefined,
  allDay: boolean,
  env: NodeJS.ProcessEnv = process.env
): { timezone: string; source: TimezoneSource } {
  if (allDay && explicit === undefined) {
    return { timezone: 'UTC', source: 'all_day' };
  }
  return resolveTimezone(explicit, env);
}

/** Format a millisecond timestamp as local wall-clock time (YYYY-MM-DDTHH:mm:ss) in a timezone. */
export function formatLocalTime(ms: number, timezone: string): string | null {
  if (!isValidTimezone(timezone)) {
    return null;
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`;
}
