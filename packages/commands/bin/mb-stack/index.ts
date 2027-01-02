import process from "node:process";

import { getErrorMessage } from "@accel-os/shared/guards";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Console, Effect, Option } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";

import { logEvent, withExecutionLog } from "../../lib/execution-log.ts";
import { formatAdoptReceipt } from "./adopt-output.ts";
import { runAdopt } from "./adopt.ts";
import { report, runReceipt } from "./cli-output.ts";
import { StackRejection, UpdateFailed } from "./errors.ts";
import { adoptJson, mergeJson, statusIssuesJson, statusJson, updateJson } from "./json-output.ts";
import { amend, edit } from "./local-edit.ts";
import type { EditResult } from "./local-edit.ts";
import { formatMergeReceipt } from "./merge-output.ts";
import { runMerge } from "./merge.ts";
import type { SubprocessEffect, SubprocessEnvironment } from "./process.ts";
import { formatStatus, readStatus } from "./status.ts";
import type { StatusOptions } from "./status.ts";
import { formatUpdateReceipt } from "./update-output.ts";
import { runUpdate } from "./update.ts";
import type { UpdateOptions } from "./update.ts";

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

const statusFlags = {
  ...flags,
  detail: Flag.Boolean("detail").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Show separate CI, review, merge, and publication columns."),
  ),
};

function runStatus(
  options: StatusOptions & { readonly json: boolean; readonly detail: boolean },
): SubprocessEffect<void> {
  const cwd = process.cwd();
  const read = Effect.gen(function* () {
    yield* logEvent("status_requested", { cwd, ...options });
    const status = yield* readStatus(cwd, options);
    yield* logEvent("status_finished", {
      layers: status.layers.length,
      issues: statusIssuesJson(status.issues),
    });
    return status;
  });
  return runReceipt(
    read,
    {
      json: options.json,
      fallbackCode: "StatusFailed",
      ...(options.local ? {} : { progress: { label: "Checking GitHub…", delayMs: 300 } }),
    },
    statusJson,
    (status, color) => formatStatus(status, options.detail, color),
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
  verbose: Flag.Boolean("verbose").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Stream Git and GitHub diagnostics and show publication steps."),
  ),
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

function handleUpdate({
  localEdit,
  ...options
}: UpdateOptions & {
  readonly json: boolean;
  readonly verbose: boolean;
  readonly localEdit?: EditResult;
}): SubprocessEffect<void, UpdateFailed> {
  const update = runUpdate(process.cwd(), options).pipe(
    Effect.mapError((cause) =>
      localEdit
        ? new UpdateFailed({
            code: cause.code,
            message: cause.message,
            cause,
            completed: [
              `Local operation ${localEdit.action}${localEdit.layer === undefined ? "" : ` layer ${localEdit.layer}`}`,
              ...cause.completed,
            ],
          })
        : cause,
    ),
  );
  return runReceipt(
    update,
    {
      json: options.json,
      verbose: options.verbose,
      progress: { label: options.dryRun ? "Checking publication plan…" : "Syncing stack…" },
    },
    (result) =>
      localEdit ? { ...localEdit, publication: updateJson(result) } : updateJson(result),
    (result, color) => formatUpdateReceipt(result, { color, verbose: options.verbose }),
  );
}

const updateDescription = "Reconcile and publish the local stack (or preview it with --dry-run).";

function runLocal<E, R>(
  operation: Effect.Effect<EditResult, E, R>,
  options: {
    readonly json: boolean;
    readonly base: string | null;
    readonly remote: string;
    readonly update: boolean;
  },
): Effect.Effect<void, E | UpdateFailed, SubprocessEnvironment | R> {
  return Effect.gen(function* () {
    const local = yield* report(operation, options.json);
    yield* logEvent("local_edit_finished", local);
    if (!options.json) {
      yield* Console.log(
        local.action === "editing"
          ? `Stopped at layer ${local.layer}. Amend it, then run mb-stack edit --done or --abort.`
          : `${local.action === "amended" ? `Amended layer ${local.layer}` : `Edit ${local.action}`}.`,
      );
    }
    if (options.update) {
      yield* handleUpdate({
        ...options,
        dryRun: false,
        nr: false,
        count: null,
        verbose: false,
        localEdit: local,
      });
    } else if (options.json) {
      yield* Console.log(JSON.stringify({ ...local, publication: null }));
    }
  });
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
  runReceipt(
    runMerge(process.cwd(), options),
    {
      json: options.json,
      progress: {
        label: options.dryRun ? "Checking merge eligibility…" : "Checking merge request…",
        delayMs: 300,
      },
    },
    mergeJson,
    formatMergeReceipt,
  ).pipe(
    Effect.tapError((error) =>
      !options.json &&
      options.count !== null &&
      error instanceof StackRejection &&
      error.code === "MergeNotEligible"
        ? Console.error(
            "No merge was requested. Add --dry-run to the same command to preview the request.",
          )
        : Effect.void,
    ),
  ),
).pipe(
  Command.withDescription(
    "Merge an eligible bottom prefix; --count requires exactly that many layers.",
  ),
);

const adoptCommand = Command.make("adopt", previewFlags, (options) =>
  runReceipt(
    runAdopt(process.cwd(), options),
    { json: options.json, progress: { label: "Checking published layers…", delayMs: 300 } },
    adoptJson,
    formatAdoptReceipt,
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
    Command.make("status", statusFlags, runStatus).pipe(
      Command.withAlias("s"),
      Command.withDescription(statusDescription),
    ),
    Command.make("st", statusFlags, runStatus).pipe(Command.withDescription(statusDescription)),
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
