import { getErrorMessage } from "@accel-os/shared/guards";
import { Console, Effect, Stdio } from "effect";
import { TerminalCapabilities } from "effect/cli";

import { isStackError, SubprocessFailed, UpdateFailed } from "./errors.ts";
import { StreamSubprocessStderr } from "./process.ts";
import { withProgress } from "./progress.ts";

function subprocessCause(error: unknown): SubprocessFailed | undefined {
  if (error instanceof SubprocessFailed) return error;
  return isStackError(error) ? subprocessCause(error.cause) : undefined;
}

function humanMessage(error: unknown): string {
  if (error instanceof SubprocessFailed) return error.summary;
  if (error instanceof UpdateFailed) return humanMessage(error.cause ?? error.message);
  return getErrorMessage(error);
}

export function report<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  json: boolean,
  fallbackCode = "StackCommandFailed",
): Effect.Effect<A, E, R> {
  return effect.pipe(
    Effect.tapError((error) => {
      const completed = error instanceof UpdateFailed ? error.completed : [];
      if (json) {
        return Console.log(
          JSON.stringify({
            error: isStackError(error) ? error.code : fallbackCode,
            message: getErrorMessage(error),
            ...(completed.length ? { completed } : {}),
          }),
        );
      }
      const diagnostic = subprocessCause(error);
      const lines = [humanMessage(error)];
      if (diagnostic?.stderr && !diagnostic.streamed) lines.push(diagnostic.stderr);
      if (completed.length) lines.push("", "Completed:", ...completed.map((step) => `  ${step}`));
      return Console.error(lines.join("\n").replace(/[^\P{Cc}\n\t]/gu, "?"));
    }),
  );
}

interface ReceiptOptions {
  readonly json: boolean;
  readonly verbose?: boolean;
  readonly progress?: { readonly label: string; readonly delayMs?: number };
  readonly fallbackCode?: string;
}

export function runReceipt<A, E, R>(
  operation: Effect.Effect<A, E, R>,
  options: ReceiptOptions,
  toJson: (result: A) => unknown,
  format: (result: A, color: boolean) => string,
): Effect.Effect<void, E, R | Stdio.Stdio> {
  return Effect.gen(function* () {
    const run = operation.pipe(
      Effect.provideService(StreamSubprocessStderr, options.verbose ?? false),
    );
    if (options.json) {
      const result = yield* report(run, true, options.fallbackCode);
      yield* Console.log(JSON.stringify(toJson(result)));
      return;
    }
    const { canAnimate, canColor } = yield* TerminalCapabilities.TerminalCapabilities;
    const stdio = yield* Stdio.Stdio;
    const stdoutIsTerminal = yield* stdio.stdoutIsTerminal;
    const progress = options.progress;
    const animate =
      progress &&
      !options.verbose &&
      canAnimate &&
      stdoutIsTerminal &&
      (yield* stdio.stderrIsTerminal);
    const result = yield* report(
      animate ? withProgress(run, progress.label, progress.delayMs) : run,
      false,
      options.fallbackCode,
    );
    yield* Console.log(format(result, canColor && stdoutIsTerminal));
  });
}
