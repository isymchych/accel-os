/**
 * Wire contract of the quota plugin: what the page reads from the server. Data only.
 */
import {
  arr,
  bool,
  method,
  nul,
  num,
  obj,
  oneOf,
  opt,
  Server,
  type Static,
  str,
  union,
} from "@earendil-works/pi-roam/v1";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";

import { quotaPlugin } from "./plugin.ts";

export const QuotaWindowSchema = obj({
  durationSeconds: union([num(), nul()]),
  resetsAt: union([num(), nul()]),
  usedPercent: num(),
});

/**
 * One reading of the Codex allowance.
 *
 * - `ok`: fresh numbers.
 * - `stale`: the last check failed for a passing reason; the numbers are the last good ones.
 * - `unavailable`: the provider refused the sign-in, or nothing was ever read; no numbers.
 * - `signed-out`: this Pi has no OpenAI Codex subscription sign-in.
 */
export const QuotaReadingSchema = obj({
  checkedAt: union([num(), nul()]),
  email: union([str(), nul()]),
  error: union([str(), nul()]),
  limitReached: bool(),
  plan: union([str(), nul()]),
  provider: union([ProviderId, nul()]),
  state: oneOf("ok", "stale", "unavailable", "signed-out"),
  windows: arr(QuotaWindowSchema),
});

export type QuotaReading = Static<typeof QuotaReadingSchema>;

/** Owner-only: reads the cached Codex allowance; `refresh` asks the provider again. */
export const Quota = quotaPlugin.remote("quota", {
  admission: obj({}),
  hostAddress: () => Server(),
  methods: {
    read: method(obj({ refresh: opt(bool()) }), QuotaReadingSchema),
  },
  params: {},
  state: {},
  version: 1,
});
