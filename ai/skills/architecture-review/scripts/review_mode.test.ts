import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { CliOutput, Command } from "effect/cli";

import { reviewCommand, type ReviewMode } from "./review_mode.ts";

function runReview(args: string[], handler: (mode: ReviewMode) => void): Promise<void> {
  const command = reviewCommand("review", (mode) =>
    Effect.sync(() => {
      handler(mode);
    }),
  );
  return Effect.runPromise(
    Command.runWith(command, { version: "test" })(args).pipe(
      Effect.provideService(CliOutput.Presenter, { present: () => Effect.void }),
      Effect.provide(NodeServices.layer),
    ),
  );
}

test("review CLI accepts each documented mode", async () => {
  const modes: ReviewMode[] = [];
  for (const args of [[], ["--staged"], ["--base", "origin/main"]]) {
    await runReview(args, (mode) => {
      modes.push(mode);
    });
  }
  assert.deepEqual(modes, [
    { kind: "workspace" },
    { kind: "staged" },
    { kind: "base", baseRef: "origin/main" },
  ]);
});

test("review CLI rejects mixed modes before calling the handler", async () => {
  const modes: ReviewMode[] = [];
  await assert.rejects(
    runReview(["--staged", "--base", "origin/main"], (mode) => {
      modes.push(mode);
    }),
  );
  assert.deepEqual(modes, []);
});

test("review CLI reports invalid invocations on stderr only", () => {
  const script = fileURLToPath(new URL("./collect-boundary-diff.ts", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--bogus"], { encoding: "utf8" });

  assert.equal(result.status, 64);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^ERR_USAGE\n.*--bogus/u);
});
