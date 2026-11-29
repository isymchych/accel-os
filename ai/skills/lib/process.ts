import { Channel, Effect, Stream } from "effect";
import type { PlatformError } from "effect";
import { ChildProcess } from "effect/process";

export type CommandResult = {
  code: number;
  stdout: string;
  stderr: string;
  success: boolean;
};

class OutputLimitError extends Error {}
export type CommandError = PlatformError.PlatformError | OutputLimitError;

type RunCommandOptions = {
  detached?: boolean;
  env?: Record<string, string>;
  stdin?: string;
};

const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;

function collectOutput<E>(
  stream: Stream.Stream<Uint8Array, E>,
  label: string,
): Effect.Effect<string, E | OutputLimitError> {
  return stream.pipe(
    Stream.mapAccumEffect(
      () => 0,
      (size, chunk) => {
        const total = size + chunk.byteLength;
        return total > MAX_OUTPUT_BYTES
          ? Effect.fail(new OutputLimitError(`${label} exceeded ${MAX_OUTPUT_BYTES} bytes`))
          : Effect.succeed([total, [chunk]] as const);
      },
    ),
    Stream.pipeThroughChannel(Channel.decodeText("utf-8", { ignoreBOM: true })),
    Stream.mkString,
  );
}

// Drain both pipes concurrently and leave nonzero exit statuses for callers to interpret.
export const runCommand = Effect.fnUntraced(function* (
  command: string,
  args: readonly string[],
  { detached, env, stdin }: RunCommandOptions = {},
) {
  const child = yield* ChildProcess.make(command, args, {
    detached,
    env,
    extendEnv: true,
    stdin: stdin === undefined ? "ignore" : Stream.make(stdin).pipe(Stream.encodeText),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = yield* Effect.all(
    [
      collectOutput(child.stdout, `${command} stdout`),
      collectOutput(child.stderr, `${command} stderr`),
    ],
    { concurrency: 2 },
  );
  const code = yield* child.exitCode;
  return { code, stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), success: code === 0 };
}, Effect.scoped);
