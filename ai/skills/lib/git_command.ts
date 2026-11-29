import type { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { runCommand } from "./process.ts";
import type { CommandError, CommandResult } from "./process.ts";

export function runGit(
  args: readonly string[],
  options: { stdin?: string } = {},
): Effect.Effect<CommandResult, CommandError, ChildProcessSpawner.ChildProcessSpawner> {
  return runCommand("git", ["--no-pager", ...args], {
    // Git hooks and SSH can open /dev/tty even when stdio is piped.
    detached: false,
    env: { LC_ALL: "C", GIT_PAGER: "cat" },
    ...options,
  });
}
