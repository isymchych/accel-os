/**
 * Subscription allowance windows: what is left, how far through a window the clock is, and how
 * to name windows and durations. Pure functions shared by the server facet and the page.
 */

/** One allowance window as the provider reported it. */
export interface QuotaWindow {
  readonly usedPercent: number;
  /** Window length in seconds; null when the provider did not say. */
  readonly durationSeconds: number | null;
  /** Reset time in epoch milliseconds; null when the provider did not say. */
  readonly resetsAt: number | null;
}

const MS_PER_SECOND = 1000;
const FULL = 100;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86_400;
const DAY_WINDOW_MAX_HOURS = 24;
const WEEK_WINDOW_MAX_DAYS = 7.5;
const MONTH_WINDOW_MAX_DAYS = 31;

/** Percent of the allowance left, never negative. */
export function leftPercent(window: QuotaWindow): number {
  return Math.max(0, Math.round(FULL - window.usedPercent));
}

/**
 * Percent of `window`'s time that has passed at `now` (epoch ms). Undefined when the window's
 * bounds are unknown, it has not started, or its reset is already due.
 */
export function elapsedPercent(window: QuotaWindow, now: number): number | undefined {
  if (window.resetsAt === null || window.durationSeconds === null || window.durationSeconds <= 0) {
    return undefined;
  }
  const durationMs = window.durationSeconds * MS_PER_SECOND;
  const start = window.resetsAt - durationMs;
  if (now < start || now >= window.resetsAt) {
    return undefined;
  }
  return ((now - start) / durationMs) * FULL;
}

/** Whether `window` is used up and its reset is still ahead. */
export function isExhausted(window: QuotaWindow, now: number): boolean {
  return window.usedPercent >= FULL && (window.resetsAt === null || window.resetsAt > now);
}

/** The window worth showing at a glance: a used-up one, else the first. */
export function summaryWindow<W extends QuotaWindow>(
  windows: readonly W[],
  now: number,
): W | undefined {
  return windows.find((window) => isExhausted(window, now)) ?? windows[0];
}

/** Short name of a window by its length: "5h", "Week", "Month". */
export function windowName(durationSeconds: number | null): string {
  if (durationSeconds === null || durationSeconds <= 0) {
    return "Limit";
  }
  const hours = durationSeconds / SECONDS_PER_HOUR;
  const days = durationSeconds / SECONDS_PER_DAY;
  if (hours <= DAY_WINDOW_MAX_HOURS) {
    return `${Math.max(1, Math.round(hours))}h`;
  }
  if (days <= WEEK_WINDOW_MAX_DAYS) {
    return "Week";
  }
  if (days <= MONTH_WINDOW_MAX_DAYS) {
    return "Month";
  }
  return "Limit";
}

/** A duration as its two largest units: "45s", "12m", "1h 20m", "2d 3h". */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < SECONDS_PER_MINUTE) {
    return `${total}s`;
  }
  const days = Math.floor(total / SECONDS_PER_DAY);
  const hours = Math.floor((total % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
  const minutes = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
}
