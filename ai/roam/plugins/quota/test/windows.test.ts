import assert from "node:assert/strict";
import { test } from "node:test";

import {
  elapsedPercent,
  formatDuration,
  isExhausted,
  leftPercent,
  type QuotaWindow,
  summaryWindow,
  windowName,
} from "../windows.ts";

const HOUR = 3600;
const FIVE_HOURS = 5 * HOUR;
const WEEK = 7 * 24 * HOUR;
const NOW = 1_800_000_000_000;

/** A window `elapsedSeconds` into its `durationSeconds`. */
function windowAt(
  usedPercent: number,
  durationSeconds: number,
  elapsedSeconds: number,
): QuotaWindow {
  return {
    durationSeconds,
    resetsAt: NOW + (durationSeconds - elapsedSeconds) * 1000,
    usedPercent,
  };
}

test("elapsed share of a window", () => {
  assert.equal(Math.round(elapsedPercent(windowAt(64, FIVE_HOURS, 2 * HOUR), NOW) ?? -1), 40);
});

test("elapsed is unknown without bounds, before the start and once the reset is due", () => {
  assert.equal(
    elapsedPercent({ durationSeconds: null, resetsAt: NOW + 1000, usedPercent: 10 }, NOW),
    undefined,
  );
  assert.equal(
    elapsedPercent({ durationSeconds: FIVE_HOURS, resetsAt: null, usedPercent: 10 }, NOW),
    undefined,
  );
  assert.equal(
    elapsedPercent({ durationSeconds: HOUR, resetsAt: NOW - 1, usedPercent: 10 }, NOW),
    undefined,
  );
  assert.equal(
    elapsedPercent(
      { durationSeconds: HOUR, resetsAt: NOW + 2 * HOUR * 1000, usedPercent: 10 },
      NOW,
    ),
    undefined,
  );
});

test("summary keeps the short window unless another is used up", () => {
  const short = windowAt(30, FIVE_HOURS, 2 * HOUR);
  const hotWeek = windowAt(95, WEEK, WEEK / 2);
  assert.equal(summaryWindow([short, hotWeek], NOW), short);

  const spentWeek = windowAt(100, WEEK, WEEK / 2);
  assert.equal(summaryWindow([short, spentWeek], NOW), spentWeek);
  const none: readonly QuotaWindow[] = [];
  assert.equal(summaryWindow(none, NOW), undefined);
});

test("a used-up window stops counting once its reset is due", () => {
  assert.equal(
    isExhausted({ durationSeconds: HOUR, resetsAt: NOW + 1, usedPercent: 100 }, NOW),
    true,
  );
  assert.equal(
    isExhausted({ durationSeconds: HOUR, resetsAt: NOW - 1, usedPercent: 100 }, NOW),
    false,
  );
  assert.equal(
    isExhausted({ durationSeconds: HOUR, resetsAt: NOW + 1, usedPercent: 99 }, NOW),
    false,
  );
});

test("names and durations", () => {
  assert.equal(windowName(FIVE_HOURS), "5h");
  assert.equal(windowName(WEEK), "Week");
  assert.equal(windowName(30 * 24 * HOUR), "Month");
  assert.equal(windowName(null), "Limit");
  assert.equal(leftPercent({ durationSeconds: null, resetsAt: null, usedPercent: 64.4 }), 36);
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(4050), "1h 7m");
  assert.equal(formatDuration(2 * 24 * HOUR + 3 * HOUR + 60), "2d 3h");
  assert.equal(formatDuration(HOUR), "1h");
});
