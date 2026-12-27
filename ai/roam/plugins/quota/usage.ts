/**
 * OpenAI Codex usage endpoint boundary for the quota plugin.
 *
 * Fetches the ChatGPT usage report with a subscription sign-in's access token and normalizes its
 * rate-limit windows. Server only: the token never leaves this module's caller.
 */
import type { QuotaWindow } from "./windows.ts";

/** A normalized usage report. */
export interface UsageReport {
  /** The account's email, as the provider or the sign-in's token says; null when neither does. */
  readonly email: string | null;
  readonly plan: string | null;
  readonly limitReached: boolean;
  /** The short window first, then the long one, as the provider orders them. */
  readonly windows: readonly QuotaWindow[];
  readonly checkedAt: number;
}

/** The provider refused this sign-in: an earlier reading no longer applies. */
export class UsageAccessError extends Error {}

/** A fetch function, replaceable in tests. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const REQUEST_TIMEOUT_MS = 10_000;
const MS_PER_SECOND = 1000;
const FULL = 100;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const PROFILE_CLAIM = "https://api.openai.com/profile";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The email an access token's own claims name, read without checking the signature: it labels the
 * reading, nothing more. Null when the token is not a JWT or names none.
 */
export function emailOfToken(token: string): string | null {
  const [, body] = token.split(".");
  if (body === undefined) {
    return null;
  }
  try {
    const binary = atob(body.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(claims)) {
      return null;
    }
    const profile = claims[PROFILE_CLAIM];
    return (
      nonEmptyString(isRecord(profile) ? profile["email"] : undefined) ??
      nonEmptyString(claims["email"])
    );
  } catch {
    return null;
  }
}

function normalizeWindow(raw: unknown, now: number): QuotaWindow | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const used = finiteNumber(raw["used_percent"]);
  if (used === undefined) {
    return undefined;
  }
  const resetAt = finiteNumber(raw["reset_at"]);
  const resetAfter = finiteNumber(raw["reset_after_seconds"]);
  const duration = finiteNumber(raw["limit_window_seconds"]);
  let resetsAt: number | null = null;
  if (resetAt !== undefined && resetAt > 0) {
    resetsAt = resetAt * MS_PER_SECOND;
  } else if (resetAfter !== undefined) {
    resetsAt = now + resetAfter * MS_PER_SECOND;
  }
  return {
    durationSeconds: duration !== undefined && duration > 0 ? duration : null,
    resetsAt,
    usedPercent: Math.max(0, Math.min(FULL, used)),
  };
}

/** Normalizes the usage endpoint's payload; throws when it has no recognizable rate limit. */
export function normalizeUsagePayload(payload: unknown, now: number): UsageReport {
  if (!isRecord(payload)) {
    throw new Error("OpenAI returned an unrecognized usage response.");
  }
  const rateLimit = payload["rate_limit"];
  const limits = isRecord(rateLimit) ? rateLimit : {};
  const windows = [limits["primary_window"], limits["secondary_window"]]
    .map((raw) => normalizeWindow(raw, now))
    .filter((window) => window !== undefined);
  const plan = payload["plan_type"];
  if (windows.length === 0 && typeof plan !== "string") {
    throw new Error("OpenAI returned an unrecognized usage response.");
  }
  return {
    checkedAt: now,
    email: nonEmptyString(payload["email"]),
    limitReached: limits["limit_reached"] === true || limits["allowed"] === false,
    plan: nonEmptyString(plan),
    windows,
  };
}

/** Fetches and normalizes the usage report for one ChatGPT account. */
export async function fetchCodexUsage(
  credential: { readonly accessToken: string; readonly accountId: string | undefined },
  fetcher: Fetcher = fetch,
  now: () => number = Date.now,
): Promise<UsageReport> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${credential.accessToken}`,
  };
  if (credential.accountId !== undefined) {
    headers["ChatGPT-Account-Id"] = credential.accountId;
  }
  const response = await fetcher(USAGE_URL, {
    headers,
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === HTTP_UNAUTHORIZED || response.status === HTTP_FORBIDDEN) {
    throw new UsageAccessError("OpenAI refused the usage request. Sign in to OpenAI Codex again.");
  }
  if (!response.ok) {
    // The body is not quoted: it can echo request details.
    throw new Error(`OpenAI usage request failed (${response.status}).`);
  }
  const payload: unknown = await response.json();
  const report = normalizeUsagePayload(payload, now());
  return { ...report, email: report.email ?? emailOfToken(credential.accessToken) };
}
