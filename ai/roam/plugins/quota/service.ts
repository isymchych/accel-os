/**
 * Caching around the Codex usage fetch: one request in flight, a short time-to-live, and the
 * difference between a passing failure (keep the last numbers, marked stale) and a refusal
 * (drop them).
 */
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";

import type { QuotaReading } from "./contract.ts";
import { type Fetcher, fetchCodexUsage, UsageAccessError, type UsageReport } from "./usage.ts";

/** The Codex sign-in to ask with. */
export interface CodexAccount {
  readonly provider: ProviderId;
  readonly accessToken: string;
  readonly accountId: string | undefined;
}

export interface QuotaServiceOptions {
  readonly fetcher?: Fetcher;
  readonly now?: () => number;
}

/** Reads the allowance; `resolve` finds the sign-in (null: none). */
export type QuotaService = (
  refresh: boolean,
  resolve: () => Promise<CodexAccount | null>,
) => Promise<QuotaReading>;

const TTL_MS = 60_000;
/** A manual refresh is answered from the cache when the last check is this recent. */
const REFRESH_FLOOR_MS = 5000;

const SIGNED_OUT: QuotaReading = {
  checkedAt: null,
  email: null,
  error: null,
  limitReached: false,
  plan: null,
  provider: null,
  state: "signed-out",
  windows: [],
};

function readingOf(
  provider: ProviderId,
  report: UsageReport,
  state: "ok" | "stale",
  error: string | null,
): QuotaReading {
  return {
    checkedAt: report.checkedAt,
    email: report.email,
    error,
    limitReached: report.limitReached,
    plan: report.plan,
    provider,
    state,
    windows: [...report.windows],
  };
}

export function createQuotaService(options: QuotaServiceOptions = {}): QuotaService {
  const now = options.now ?? Date.now;
  let last: { readonly provider: ProviderId; readonly report: UsageReport } | undefined;
  let attemptedAt = 0;
  let lastReading: QuotaReading | undefined;
  let inflight: Promise<QuotaReading> | undefined;

  const load = async (resolve: () => Promise<CodexAccount | null>): Promise<QuotaReading> => {
    const account = await resolve();
    attemptedAt = now();
    if (account === null) {
      last = undefined;
      return SIGNED_OUT;
    }
    if (last !== undefined && last.provider !== account.provider) {
      last = undefined;
    }
    try {
      const report = await fetchCodexUsage(account, options.fetcher, now);
      last = { provider: account.provider, report };
      return readingOf(account.provider, report, "ok", null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not check the allowance.";
      if (error instanceof UsageAccessError || last === undefined) {
        last = undefined;
        return { ...SIGNED_OUT, error: message, provider: account.provider, state: "unavailable" };
      }
      return readingOf(last.provider, last.report, "stale", message);
    }
  };

  return async (refresh, resolve) => {
    const age = now() - attemptedAt;
    if (lastReading !== undefined && age < (refresh ? REFRESH_FLOOR_MS : TTL_MS)) {
      return lastReading;
    }
    inflight ??= load(resolve)
      .then((reading) => {
        lastReading = reading;
        return reading;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
}
