import assert from "node:assert/strict";
import { test } from "node:test";

import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";

import type { QuotaReading } from "../contract.ts";
import { type CodexAccount, createQuotaService, type QuotaService } from "../service.ts";
import { emailOfToken, normalizeUsagePayload } from "../usage.ts";

const NOW = 1_800_000_000_000;
const PROVIDER = "provider-1" as ProviderId;
const ACCOUNT: CodexAccount = {
  accessToken: "secret-token",
  accountId: "acct-1",
  provider: PROVIDER,
};

interface Harness {
  readonly advance: (ms: number) => void;
  readonly read: (refresh?: boolean) => Promise<QuotaReading>;
  readonly requests: RequestInit[];
  readonly service: QuotaService;
}
const PAYLOAD = {
  plan_type: "pro",
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: { limit_window_seconds: 18_000, reset_at: NOW / 1000 + 3600, used_percent: 64 },
    secondary_window: {
      limit_window_seconds: 604_800,
      reset_after_seconds: 7200,
      used_percent: "27",
    },
  },
};

function harness(responses: (() => Response)[]): Harness {
  let clock = NOW;
  const requests: RequestInit[] = [];
  const service = createQuotaService({
    fetcher: async (_url, init): Promise<Response> => {
      requests.push(init);
      const next = responses.shift();
      assert.ok(next, "unexpected request");
      return next();
    },
    now: (): number => clock,
  });
  return {
    advance: (ms: number): void => {
      clock += ms;
    },
    read: async (refresh = false): Promise<QuotaReading> => service(refresh, async () => ACCOUNT),
    requests,
    service,
  };
}

const ok = (): Response => Response.json(PAYLOAD);

test("normalizes both windows", () => {
  const report = normalizeUsagePayload(PAYLOAD, NOW);
  assert.deepEqual(report, {
    checkedAt: NOW,
    email: null,
    limitReached: false,
    plan: "pro",
    windows: [
      { durationSeconds: 18_000, resetsAt: NOW + 3_600_000, usedPercent: 64 },
      { durationSeconds: 604_800, resetsAt: NOW + 7_200_000, usedPercent: 27 },
    ],
  });
  assert.throws(() => normalizeUsagePayload({ unrelated: true }, NOW));
  assert.equal(
    normalizeUsagePayload({ rate_limit: { allowed: false }, plan_type: "plus" }, NOW).limitReached,
    true,
  );
});

test("the account's email comes from the report, else from the token's claims", async () => {
  assert.equal(
    normalizeUsagePayload({ ...PAYLOAD, email: "a@example.com" }, NOW).email,
    "a@example.com",
  );
  const jwt = (claims: unknown): string =>
    `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
  assert.equal(
    emailOfToken(jwt({ "https://api.openai.com/profile": { email: "b@example.com" } })),
    "b@example.com",
  );
  assert.equal(emailOfToken(jwt({ email: "c@example.com" })), "c@example.com");
  assert.equal(emailOfToken("secret-token"), null);
  assert.equal(emailOfToken("x.not-json.y"), null);
  // The opaque test token names none, and neither does the payload.
  assert.equal((await harness([ok]).read()).email, null);
});

test("sends the token and account, and caches within the time-to-live", async () => {
  const h = harness([ok]);
  const first = await h.read();
  assert.equal(first.state, "ok");
  assert.equal(first.provider, ACCOUNT.provider);
  const headers = h.requests[0]?.headers as Record<string, string>;
  assert.equal(headers["Authorization"], "Bearer secret-token");
  assert.equal(headers["ChatGPT-Account-Id"], "acct-1");

  h.advance(30_000);
  assert.equal(await h.read(), first);
  assert.equal(h.requests.length, 1);
});

test("a refresh asks again, but not within seconds of the last check", async () => {
  const h = harness([ok, ok]);
  await h.read();
  h.advance(1000);
  await h.read(true);
  assert.equal(h.requests.length, 1);
  h.advance(10_000);
  await h.read(true);
  assert.equal(h.requests.length, 2);
});

test("a passing failure keeps the last numbers as stale", async () => {
  const h = harness([ok, (): Response => new Response("boom secret-token", { status: 502 })]);
  await h.read();
  h.advance(61_000);
  const stale = await h.read();
  assert.equal(stale.state, "stale");
  assert.equal(stale.windows.length, 2);
  assert.equal(stale.error, "OpenAI usage request failed (502).");
});

test("a refusal drops the last numbers", async () => {
  const h = harness([ok, (): Response => new Response("", { status: 401 })]);
  await h.read();
  h.advance(61_000);
  const refused = await h.read();
  assert.equal(refused.state, "unavailable");
  assert.deepEqual(refused.windows, []);
  assert.equal(refused.provider, ACCOUNT.provider);
});

test("no sign-in reads as signed out, without a request", async () => {
  const h = harness([]);
  const reading = await h.service(false, async () => null);
  assert.equal(reading.state, "signed-out");
  assert.equal(reading.provider, null);
});

test("concurrent reads share one request", async () => {
  const h = harness([ok]);
  const [a, b] = await Promise.all([h.read(), h.read()]);
  assert.equal(a, b);
  assert.equal(h.requests.length, 1);
});
