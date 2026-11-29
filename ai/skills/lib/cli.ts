import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Predicate, Runtime } from "effect";
import { CliConfig, CliError, CliOutput, GlobalFlag } from "effect/cli";
import type { Command } from "effect/cli";

export class CliFailure extends Error {
  public override readonly [Runtime.errorExitCode]: number;

  public constructor(exitCode: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this[Runtime.errorExitCode] = exitCode;
  }
}

// Scripted commands use a usage code on stderr without writing help to stdout.
export const withUsageDiagnostic = Effect.provideService(CliOutput.Presenter, {
  present: (event) =>
    Predicate.isTagged(event, "InvalidInvocation")
      ? Console.error(`ERR_USAGE\n${event.errors.map(({ message }) => message).join("\n")}`)
      : CliOutput.defaultPresenter.present(event),
});

export function runMain<E>(
  command: Effect.Effect<void, E, Command.Environment>,
  usageExitCode = 64,
): void {
  NodeRuntime.runMain(
    command.pipe(
      Effect.mapError((error) => {
        // Effect CLI has already rendered its own usage diagnostic.
        if (CliError.isCliError(error)) return new CliFailure(usageExitCode, "");
        return error;
      }),
      Effect.tapError((error) => {
        const message = error instanceof CliFailure ? error.message : internalDiagnostic(error);
        return message ? Console.error(message) : Effect.void;
      }),
      Effect.tapDefect((defect) => Console.error(internalDiagnostic(defect))),
      // Keep scripted invocations non-interactive; in particular, do not offer the CLI wizard.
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
