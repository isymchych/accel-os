import { Effect, Option, Schema } from "effect";
import { CliError, Command, Flag } from "effect/cli";

import { CliFailure } from "../../lib/cli.ts";
import { runGit } from "../../lib/git_command.ts";

export type ReviewMode =
  | { kind: "workspace" }
  | { kind: "staged" }
  | { kind: "base"; baseRef: string };

type ReviewFlags = { base: Option.Option<string>; staged: boolean };

export function reviewCommand<E, R>(
  name: string,
  handler: (mode: ReviewMode) => Effect.Effect<void, E, R>,
): Command.Command<string, ReviewFlags, unknown, E | CliError.ValidationError, R> {
  return Command.make(
    name,
    {
      base: Flag.String("base").pipe(Flag.withSchema(Schema.NonEmptyString), Flag.optional),
      staged: Flag.Boolean("staged").pipe(Flag.withoutNegation, Flag.withDefault(false)),
    },
    ({ base, staged }) =>
      handler(
        staged
          ? { kind: "staged" }
          : Option.isSome(base)
            ? { kind: "base", baseRef: base.value }
            : { kind: "workspace" },
      ),
  ).pipe(
    Command.validate(({ base, staged }) =>
      staged && Option.isSome(base)
        ? Effect.fail(
            new CliError.ValidationError({
              message: "expected no args, --staged, or --base <ref>",
            }),
          )
        : Effect.void,
    ),
  );
}

export const runReviewDiff = Effect.fnUntraced(function* (mode: ReviewMode, flags: string[]) {
  const revision =
    mode.kind === "workspace"
      ? "HEAD"
      : mode.kind === "staged"
        ? "--staged"
        : `${mode.baseRef}...HEAD`;
  const result = yield* runGit(["diff", "--no-color", "--no-ext-diff", ...flags, revision]);
  if (result.success) return result.stdout;
  const error = result.stderr || result.stdout || `git exited with status ${result.code}`;
  return yield* Effect.fail(
    /not a git repository/iu.test(error)
      ? new CliFailure(65, `ERR_NOT_REPO: ${error}`)
      : new CliFailure(66, `ERR_GIT: ${error}`),
  );
});
