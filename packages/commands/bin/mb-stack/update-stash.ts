import { randomBytes } from "node:crypto";

import { Effect, Result } from "effect";

import { StackRejection } from "./errors.ts";
import { currentBranch, requireClean, requireIdle } from "./git.ts";
import type { GitClient } from "./git.ts";
import type { SubprocessEffect } from "./process.ts";
import type { UpdateProgress } from "./publication.ts";

export function hasStashableChanges(git: GitClient): SubprocessEffect<boolean> {
  return Effect.gen(function* () {
    const unstaged = !(yield* git.test(["diff", "--quiet", "--ignore-submodules=none", "--"]));
    const staged = !(yield* git.test([
      "diff",
      "--cached",
      "--quiet",
      "--ignore-submodules=none",
      "--",
    ]));
    if (staged && unstaged) {
      return yield* Effect.fail(
        new StackRejection({
          code: "DirtyWorkingTree",
          message: "Both staged and unstaged changes are present. Set one aside before updating.",
        }),
      );
    }
    return staged || unstaged;
  });
}

export function withUpdateStash<A>(
  git: GitClient,
  branch: string,
  progress: UpdateProgress,
  rewrite: SubprocessEffect<A>,
): SubprocessEffect<A> {
  return Effect.gen(function* () {
    yield* requireIdle(git);
    if (!(yield* hasStashableChanges(git))) return yield* rewrite;

    const label = `mb-stack update ${randomBytes(8).toString("hex")}`;
    yield* git.git(["stash", "push", "--message", label]).pipe(
      Effect.mapError(
        (cause) =>
          new StackRejection({
            code: "UpdateStashFailed",
            message: `Could not stash tracked changes: ${cause.message}\nCheck git stash list for '${label}' before retrying.`,
            cause,
          }),
      ),
    );
    const stashes = yield* git.git(["stash", "list", "--format=%gs%x09%H"]);
    const entry = stashes.split("\n").find((line) => line.split("\t")[0]?.endsWith(`: ${label}`));
    const stash = entry?.split("\t")[1];
    if (!stash) {
      return yield* Effect.fail(
        new StackRejection({
          code: "UpdateStashFailed",
          message: `Git did not create the expected stash '${label}'. Set aside the tracked changes before updating.`,
        }),
      );
    }
    yield* progress.record(`Stashed tracked changes (${stash})`);

    const rewritten = yield* requireClean(git).pipe(Effect.andThen(rewrite), Effect.result);
    const restore = yield* Effect.gen(function* () {
      yield* requireIdle(git);
      if ((yield* currentBranch(git)) !== branch) {
        return yield* Effect.fail(
          new StackRejection({
            code: "LocalHeadMoved",
            message: "The checked-out branch changed during the local rewrite.",
          }),
        );
      }
      return yield* git.git(["stash", "apply", "--index", stash]).pipe(Effect.asVoid);
    }).pipe(Effect.result);
    if (Result.isFailure(restore)) {
      const cause = Result.isFailure(rewritten) ? rewritten.failure : restore.failure;
      const original = Result.isFailure(rewritten) ? `${cause.message}\n` : "";
      return yield* Effect.fail(
        new StackRejection({
          code:
            Result.isFailure(rewritten) && cause instanceof StackRejection
              ? cause.code
              : "UpdateStashFailed",
          message:
            `${original}Could not restore tracked changes: ${restore.failure.message}\n` +
            `Stash kept (${stash}). Resolve any Git operation or restore conflicts before retrying. ` +
            `To reapply it on a clean working tree, run: git stash apply --index ${stash}`,
          cause,
        }),
      );
    }
    yield* progress.record(`Restored tracked changes (${stash})`);
    // The stash stack is shared with other worktrees. Don't drop a different top entry.
    if ((yield* git.readRef("refs/stash")) === stash) {
      yield* git.git(["stash", "drop", "stash@{0}"]).pipe(
        Effect.mapError(
          (cause) =>
            new StackRejection({
              code: "UpdateStashFailed",
              message: `Tracked changes were restored, but stash cleanup failed (${stash}): ${cause.message}`,
              cause,
            }),
        ),
      );
    }
    return yield* Effect.fromResult(rewritten);
  });
}
