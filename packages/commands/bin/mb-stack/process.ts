import { Cause, Context, Effect, Exit, Stdio, Stream } from "effect";
import type { PlatformError } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { logEvent } from "../../lib/execution-log.ts";
import { SubprocessFailed } from "./errors.ts";

export const StreamSubprocessStderr = Context.Reference<boolean>(
  "mb-stack/StreamSubprocessStderr",
  {
    defaultValue: () => true,
  },
);

export type SubprocessEnvironment = ChildProcessSpawner.ChildProcessSpawner | Stdio.Stdio;
export type SubprocessEffect<A, E = Error | PlatformError.PlatformError> = Effect.Effect<
  A,
  E,
  SubprocessEnvironment
>;

export function readCommand(
  executable: "git" | "gh",
  args: readonly string[],
  cwd: string,
  missingExit?: number,
  options?: { readonly env?: Record<string, string>; readonly input?: string },
): SubprocessEffect<string | null> {
  return commandResult(executable, args, cwd, options, missingExit).pipe(
    Effect.flatMap((result) => {
      if (result.code === 0) return Effect.succeed(result.stdout);
      if (result.code === missingExit) return Effect.succeed(null);
      return Effect.fail(subprocessFailure(executable, args, result));
    }),
  );
}

interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
  readonly streamed: boolean;
}

export function subprocessFailure(
  executable: "git" | "gh",
  args: readonly string[],
  result: CommandResult,
  cause?: unknown,
): SubprocessFailed {
  const summary = `${executable} ${args[0]} failed (${result.code})`;
  const stderr = result.stderr.trim();
  return new SubprocessFailed({
    message: stderr ? `${summary}: ${stderr}` : summary,
    summary,
    executable,
    args,
    exitCode: result.code,
    stderr,
    streamed: result.streamed,
    cause,
  });
}

export function commandResult(
  executable: "git" | "gh",
  args: readonly string[],
  cwd: string,
  options?: { readonly env?: Record<string, string>; readonly input?: string },
  missingExit?: number,
): SubprocessEffect<CommandResult> {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const stdio = yield* Stdio.Stdio;
    const streamed = yield* StreamSubprocessStderr;
    const start = performance.now();
    yield* logEvent("subprocess_started");
    return yield* Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(executable, args, {
          cwd,
          env: {
            GIT_NO_LAZY_FETCH: "1",
            GIT_OPTIONAL_LOCKS: "0",
            GH_PROMPT_DISABLED: "1",
            ...options?.env,
          },
          extendEnv: true,
          stdin:
            options?.input === undefined
              ? "ignore"
              : Stream.make(new TextEncoder().encode(options.input)),
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [stdout, stderr] = yield* Effect.all(
        [
          Stream.runFold(
            Stream.decodeText(child.stdout),
            () => "",
            (text, chunk) => text + chunk,
          ),
          child.stderr.pipe(
            Stream.tap((chunk) =>
              streamed
                ? Stream.run(Stream.make(chunk), stdio.stderr({ endOnDone: false }))
                : Effect.void,
            ),
            Stream.decodeText(),
            Stream.tap((chunk) => logEvent("subprocess_stderr", { stderr: chunk })),
            Stream.runFold(
              () => "",
              (text, chunk) => text + chunk,
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, code: yield* child.exitCode, streamed };
    }).pipe(
      Effect.scoped,
      Effect.onExit((exit) =>
        logEvent("subprocess_finished", {
          duration_ms: Math.round(performance.now() - start),
          ...(Exit.isSuccess(exit)
            ? {
                exit_code: exit.value.code,
                outcome:
                  exit.value.code === 0
                    ? "success"
                    : exit.value.code === missingExit
                      ? "not_found"
                      : "failure",
              }
            : Exit.hasInterrupts(exit)
              ? { outcome: "cancelled" }
              : { outcome: "failure", error: Cause.pretty(exit.cause) }),
        }),
      ),
    );
  }).pipe(Effect.annotateLogs({ executable, args, cwd }));
}
