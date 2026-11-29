import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Runtime } from "effect";
import { CliConfig, CliError, GlobalFlag } from "effect/cli";
import type { Command } from "effect/cli";

export class CliFailure extends Error {
  public override readonly [Runtime.errorExitCode]: number;

  public constructor(exitCode: number, message: string) {
    super(message);
    this[Runtime.errorExitCode] = exitCode;
  }
}

export function runMain<E>(command: Effect.Effect<void, E, Command.Environment>): void {
  NodeRuntime.runMain(
    command.pipe(
      Effect.mapError((error) => {
        // Effect CLI has already rendered its own usage diagnostic.
        if (CliError.isCliError(error)) return new CliFailure(64, "");
        return error;
      }),
      Effect.tapError((error) => {
        const message = error instanceof CliFailure ? error.message : internalDiagnostic(error);
        return message ? Console.error(message) : Effect.void;
      }),
      Effect.tapDefect((defect) => Console.error(internalDiagnostic(defect))),
      // Keep the CLI non-interactive: replacement must come from an explicit flag.
      Effect.provide(CliConfig.layer({ builtIns: [GlobalFlag.Help] })),
      Effect.provide(NodeServices.layer),
    ),
    { disableErrorReporting: true },
  );
}

function internalDiagnostic(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `ERR_INTERNAL: ${message}`;
}
