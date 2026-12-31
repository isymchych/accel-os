import process from "node:process";

import { getErrorMessage } from "@accel-os/shared/guards";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Console, Effect, Option } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";

import { logEvent, withExecutionLog } from "../../lib/execution-log.ts";
import { runAdopt } from "./adopt.ts";
import { isStackError, StackRejection, UpdateFailed } from "./errors.ts";
import { amend, edit } from "./local-edit.ts";
import { runMerge } from "./merge.ts";
import type { SubprocessEffect, SubprocessEnvironment } from "./process.ts";
import { formatStatus, readStatus } from "./status.ts";
import type { StatusOptions } from "./status.ts";
import { runUpdate } from "./update.ts";
import type { UpdateOptions, UpdateResult } from "./update.ts";

const flags = {
  json: Flag.Boolean("json").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Print machine-readable output."),
  ),
  local: Flag.Boolean("local").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Inspect cached local Git state only."),
  ),
  base: Flag.String("base").pipe(
    Flag.filter(
      (value) => value.length > 0,
      () => "--base requires a branch name.",
    ),
    Flag.withDefault(null),
    Flag.withDescription("Target branch (defaults to the remote's default branch)."),
  ),
  remote: Flag.String("remote").pipe(
    Flag.filter(
      (value) => value.length > 0,
      () => "--remote requires a remote name.",
    ),
    Flag.withDefault("origin"),
    Flag.withDescription("GitHub remote to inspect."),
  ),
};

function runStatus(options: StatusOptions & { readonly json: boolean }): SubprocessEffect<void> {
  const cwd = process.cwd();
  return Effect.gen(function* () {
    yield* logEvent("status_requested", { cwd, ...options });
    const status = yield* readStatus(cwd, options);
    yield* logEvent("status_finished", { layers: status.layers.length, issues: status.issues });
    yield* Console.log(options.json ? JSON.stringify(status) : formatStatus(status));
  }).pipe(
    Effect.tapError((error) => {
      const failure = {
        error: isStackError(error) ? error.code : "StatusFailed",
        message: getErrorMessage(error),
      };
      return options.json ? Console.log(JSON.stringify(failure)) : Console.error(failure.message);
    }),
  );
}

const statusDescription =
  "Inspect the local stack and its GitHub publication without changing either.";

const targetFlags = { base: flags.base, remote: flags.remote, json: flags.json };
const previewFlags = {
  ...targetFlags,
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Preview without changing either Git repository."),
  ),
};
const prefixFlags = {
  ...previewFlags,
  count: Flag.Int("count").pipe(
    Flag.withAlias("c"),
    Flag.filter(
      (n) => Number.isSafeInteger(n) && n > 0,
      () => "Count must be a positive integer.",
    ),
    Flag.withDefault(null),
  ),
};
const updateFlags = {
  ...prefixFlags,
  nr: Flag.Boolean("nr").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Skip a normal rebase onto the target."),
  ),
};
const editFlags = {
  ...targetFlags,
  layer: Argument.Int("layer").pipe(Argument.optional),
  update: Flag.Boolean("update").pipe(
    Flag.withAlias("u"),
    Flag.withDefault(false),
    Flag.withDescription("Publish after local editing finishes."),
  ),
};

function report<A, E, R>(effect: Effect.Effect<A, E, R>, json: boolean): Effect.Effect<A, E, R> {
  return effect.pipe(
    Effect.tapError((error) => {
      const completed = error instanceof UpdateFailed ? error.completed : [];
      const failure = {
        error: isStackError(error) ? error.code : "StackCommandFailed",
        message: getErrorMessage(error),
        ...(completed.length ? { completed } : {}),
      };
      return json
        ? Console.log(JSON.stringify(failure))
        : Console.error(
            `${failure.message}${completed.length ? ` Completed: ${completed.join("; ")}.` : ""}`,
          );
    }),
  );
}

function formatUpdate(result: UpdateResult): string {
  const { target, plan } = result;
  const lines = [`${target.branch} -> ${target.remote}/${target.base}`];
  if (result.dryRun) {
    if (plan.rebase) lines.push("REBASE  Replay surviving layers onto the target.");
    for (const { subject } of plan.merged)
      lines.push(`MERGED  Drop confirmed merged layer: ${subject}`);
    if (plan.assignIds.length)
      lines.push(`ASSIGN  Stack-Id trailers for layers ${plan.assignIds.join(", ")}.`);
    for (const row of plan.layers) {
      lines.push(
        `${row.action.toUpperCase().padEnd(7)} ${row.pullRequest === null ? "" : `#${row.pullRequest} `}${row.subject}${row.push ? " [push head]" : ""}${row.createPull ? " [create PR]" : ""}${row.wip === "above-wip" ? " [above WIP]" : ""}`,
      );
    }
    if (plan.stackAction)
      lines.push(
        `${plan.stackAction.toUpperCase()} native stack${plan.stackNumber === null ? "" : ` #${plan.stackNumber}`}.`,
      );
  } else {
    lines.push(...result.completed);
    if (!result.completed.length) lines.push("Already up to date.");
    for (const row of result.status.layers) {
      lines.push(
        `${row.number}  ${row.pullRequest ? `#${row.pullRequest.number}  ` : ""}${row.publication}  ${row.subject}${row.wip ? " [WIP]" : ""}`,
      );
    }
  }
  return lines.map((line) => line.replace(/\p{Cc}/gu, "?")).join("\n");
}

function handleUpdate(
  options: UpdateOptions & { readonly json: boolean },
): SubprocessEffect<void, UpdateFailed> {
  return report(
    runUpdate(process.cwd(), options).pipe(
      Effect.flatMap((result) =>
        Console.log(options.json ? JSON.stringify(result) : formatUpdate(result)),
      ),
    ),
    options.json,
  );
}

const updateDescription = "Reconcile and publish the local stack (or preview it with --dry-run).";

function runLocal<E, R>(
  operation: Effect.Effect<{ readonly action: string; readonly layer?: number }, E, R>,
  options: {
    readonly json: boolean;
    readonly base: string | null;
    readonly remote: string;
    readonly update: boolean;
  },
): Effect.Effect<void, E | UpdateFailed, SubprocessEnvironment | R> {
  return report(
    Effect.gen(function* () {
      const local = yield* operation;
      yield* logEvent("local_edit_finished", local);
      if (!options.json) {
        yield* Console.log(
          local.action === "editing"
            ? `Stopped at layer ${local.layer}. Amend it, then run mb-stack edit --done or --abort.`
            : `${local.action === "amended" ? `Amended layer ${local.layer}` : `Edit ${local.action}`}.`,
        );
      }
      const publication = options.update
        ? yield* runUpdate(process.cwd(), {
            ...options,
            dryRun: false,
            nr: false,
            count: null,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new UpdateFailed({
                  code: cause.code,
                  message: cause.message,
                  cause,
                  completed: [
                    `Local operation ${local.action}${local.layer === undefined ? "" : ` layer ${local.layer}`}`,
                    ...cause.completed,
                  ],
                }),
            ),
          )
        : null;
      if (options.json) yield* Console.log(JSON.stringify({ ...local, publication }));
      else if (publication) yield* Console.log(formatUpdate(publication));
    }),
    options.json,
  );
}

const amendCommand = Command.make("amend", editFlags, (options) =>
  runLocal(amend(process.cwd(), { ...options, layer: Option.getOrNull(options.layer) }), options),
).pipe(
  Command.withAlias("a"),
  Command.withDescription("Apply staged changes to a selected layer."),
);

const editCommand = Command.make(
  "edit",
  {
    ...editFlags,
    done: Flag.Boolean("done").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Continue an mb-stack edit."),
    ),
    abort: Flag.Boolean("abort").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Abort an mb-stack edit."),
    ),
  },
  (options) => {
    if (options.update && !options.done) {
      return report(
        Effect.fail(
          new StackRejection({
            code: "InvalidEditOptions",
            message: "Use --update only with edit --done.",
          }),
        ),
        options.json,
      );
    }
    return runLocal(
      edit(process.cwd(), { ...options, layer: Option.getOrNull(options.layer) }),
      options,
    );
  },
).pipe(Command.withAlias("e"), Command.withDescription("Stop Git at a selected layer to edit it."));

const mergeCommand = Command.make("merge", prefixFlags, (options) =>
  report(
    runMerge(process.cwd(), options).pipe(
      Effect.flatMap((result) => {
        if (options.json) return Console.log(JSON.stringify(result));
        const lines = [
          `${result.repository}:${result.base}${result.stackNumber === null ? "" : ` (stack #${result.stackNumber})`}`,
        ];
        const action =
          result.outcome === "preview"
            ? result.eligible
              ? "WOULD MERGE"
              : "ELIGIBLE"
            : result.outcome.toUpperCase();
        for (const layer of result.layers)
          lines.push(`${action}  ${layer.layer}  #${layer.pullRequest}  ${layer.subject}`);
        if (result.outcome === "preview") {
          if (!result.eligible) lines.push("No merge would be requested.");
          if (result.blocker)
            lines.push(`Stops at layer ${result.blocker.layer}: ${result.blocker.reason}.`);
        } else {
          if (result.requestId) lines.push(`Merge request: ${result.requestId}`);
          lines.push(
            result.outcome === "merged"
              ? `Merged as ${result.mergeSha}. Run mb-stack update to reconcile local history.`
              : result.outcome === "queued"
                ? "Added to the merge queue, not merged. Use mb-stack status to check progress."
                : "Merge request is still unconfirmed. Check GitHub before retrying.",
          );
        }
        return Console.log(lines.map((line) => line.replace(/\p{Cc}/gu, "?")).join("\n"));
      }),
    ),
    options.json,
  ),
).pipe(
  Command.withDescription(
    "Merge an eligible bottom prefix; --count requires exactly that many layers.",
  ),
);

const adoptCommand = Command.make("adopt", previewFlags, (options) =>
  report(
    runAdopt(process.cwd(), options).pipe(
      Effect.flatMap((result) =>
        Console.log(
          options.json
            ? JSON.stringify(result)
            : [
                `${result.repository}:${result.base}`,
                result.dryRun
                  ? "Would adopt:"
                  : result.changed
                    ? "Recorded local publication refs for:"
                    : "Already adopted:",
                ...result.layers.map(
                  ({ layer, pullRequest }) => `  Layer ${layer}  PR #${pullRequest}`,
                ),
              ].join("\n"),
        ),
      ),
    ),
    options.json,
  ),
).pipe(
  Command.withDescription(
    "Record local publication refs for an exact checkout of existing mb-stack work.",
  ),
);

const command = Command.make("mb-stack", {}, () =>
  Console.log(
    "Run mb-stack status (s, st) to inspect the stack or update (u, up) to publish it. See --help.",
  ),
).pipe(
  Command.withDescription("Manage one branch of commits as a stack of GitHub pull requests."),
  Command.withSubcommands([
    Command.make("status", flags, runStatus).pipe(
      Command.withAlias("s"),
      Command.withDescription(statusDescription),
    ),
    Command.make("st", flags, runStatus).pipe(Command.withDescription(statusDescription)),
    Command.make("update", updateFlags, handleUpdate).pipe(
      Command.withAlias("u"),
      Command.withDescription(updateDescription),
    ),
    Command.make("up", updateFlags, handleUpdate).pipe(Command.withDescription(updateDescription)),
    amendCommand,
    editCommand,
    mergeCommand,
    adoptCommand,
  ]),
);

if (import.meta.main) {
  NodeRuntime.runMain(
    withExecutionLog("mb-stack", Command.run(command, { version: "0.0.0" })).pipe(
      Effect.tapCause((cause) => {
        const error = Cause.squash(cause);
        return CliError.isCliError(error) && !(error instanceof CliError.ShowHelp)
          ? Console.error(getErrorMessage(error))
          : Effect.void;
      }),
      Effect.provide(NodeServices.layer),
    ),
    { disableErrorReporting: true },
  );
}
