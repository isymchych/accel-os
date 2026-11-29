import assert from "node:assert/strict";
import test from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { runCommand } from "./process.ts";

test("runCommand drains both pipes and returns the nonzero exit status", async () => {
  const size = 1024 * 1024;
  const script = `
    const { writeFileSync } = require("node:fs");
    writeFileSync(1, "o".repeat(${size}) + "\\n");
    writeFileSync(2, "e".repeat(${size}) + "\\n");
    process.exitCode = 7;
  `;
  const result = await Effect.runPromise(
    runCommand(process.execPath, ["--eval", script]).pipe(
      Effect.timeout("10 seconds"),
      Effect.provide(NodeServices.layer),
    ),
  );

  assert.equal(result.stdout, "o".repeat(size));
  assert.equal(result.stderr, "e".repeat(size));
  assert.equal(result.code, 7);
  assert.equal(result.success, false);
});
