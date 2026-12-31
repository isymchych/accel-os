import { Effect } from "effect";

import { logEvent } from "../../lib/execution-log.ts";
import { readDestination } from "./destination.ts";
import type { TargetOptions } from "./destination.ts";
import { StackRejection } from "./errors.ts";
import { currentBranch, inspectHistory } from "./git.ts";
import type { GitHubQueries, MergeReceipt } from "./github.ts";
import type { SubprocessEffect } from "./process.ts";
import { readTracking, requireObject } from "./publication-git.ts";
import { planPublication, requireLinked } from "./reconcile.ts";
import type { PlannedLayer, PublicationPlan, Tracking } from "./reconcile.ts";
import { mismatch, publicationIds, readPublicationSnapshot, retryObservation } from "./snapshot.ts";
import type { CommitSha, PullRequest, PullSignals, RemoteSnapshot, StackId } from "./stack.ts";

interface MergeOptions extends TargetOptions {
  readonly count: number | null;
  readonly dryRun: boolean;
}

interface Blocker {
  readonly layer: number;
  readonly pullRequest: number | null;
  readonly reason: string;
}

interface MergeSelectionDetails {
  readonly blocker: Blocker | null;
  readonly layers: readonly {
    readonly layer: number;
    readonly subject: string;
    readonly pullRequest: number;
    readonly sha: CommitSha;
  }[];
}

type MergeSelection = MergeSelectionDetails &
  ({ readonly eligible: true; readonly tip: PullRequest } | { readonly eligible: false });

interface MergeSummary extends MergeSelectionDetails {
  readonly eligible: boolean;
  readonly repository: string;
  readonly base: string;
  readonly stackNumber: number | null;
  readonly requestedCount: number | null;
}

export type MergeResult = MergeSummary &
  (
    | { readonly outcome: "preview" }
    | {
        readonly outcome: "pending" | "queued" | "merged";
        readonly requestId: string | null;
        readonly mergeSha: CommitSha | null;
        readonly message: string;
      }
  );

function blocked(
  row: PlannedLayer,
  baseline: CommitSha | null,
  signals: PullSignals | null,
): string | null {
  if (row.layer.wip) return "WIP boundary";
  if (!row.pull) return "not published";
  if (row.layer.sha !== row.pull.head.sha) return "unpublished local changes";
  if (baseline !== row.pull.head.sha) return "publication not confirmed; run update";
  if (row.pull.draft) return "draft";
  if (!signals) return "checks and reviews unconfirmed";
  if (signals.queued) return "already queued";
  if (signals.conflicts === true) return "conflicts";
  if (signals.ci !== "passed" && signals.ci !== "none") return `CI ${signals.ci}`;
  if (signals.review !== "approved" && signals.review !== "none") return `review ${signals.review}`;
  if (signals.conflicts !== false || !["clean", "has_hooks"].includes(signals.merge))
    return `merge state ${signals.merge}`;
  return null;
}

function poll(
  github: GitHubQueries,
  pr: PullRequest,
  receipt: MergeReceipt,
): SubprocessEffect<{ receipt: MergeReceipt; requestId: string | null }, StackRejection> {
  if (receipt.status !== "pending") return Effect.succeed({ receipt, requestId: null });
  const requestId = receipt.details.uuid;
  if (receipt.details.expected_head_sha !== pr.head.sha) {
    return Effect.fail(
      new StackRejection({
        code: "MergeRequestConflict",
        message: `PR #${pr.number} already has merge request ${requestId} for another head. Check its outcome before retrying.`,
      }),
    );
  }
  // A transient polling error must not lose the accepted request or cause another PUT.
  return github.mergeResult(pr.number, requestId).pipe(
    Effect.filterOrFail(
      (result) => result.status !== "pending",
      () => mismatch("Merge request is still pending."),
    ),
    Effect.retry(retryObservation),
    Effect.orElseSucceed(() => receipt),
    Effect.map((result) => ({ receipt: result, requestId })),
  );
}

function selectPrefix(
  rows: PublicationPlan["rows"],
  count: number | null,
  needsRebase: boolean,
  tracking: ReadonlyMap<StackId, Tracking>,
  signals: RemoteSnapshot["signals"],
): MergeSelection {
  const layers = [];
  let tip: PullRequest | null = null;
  let blocker: Blocker | null = null;
  for (const row of rows) {
    if (layers.length === count) break;
    const { layer, pull } = row;
    const reason = needsRebase
      ? "local history needs reconciliation or rebase; run update"
      : blocked(
          row,
          layer.id ? (tracking.get(layer.id)?.baseline ?? null) : null,
          pull ? (signals.get(pull.number) ?? null) : null,
        );
    if (reason !== null || !pull) {
      blocker = {
        layer: layer.number,
        pullRequest: pull?.number ?? null,
        reason: reason ?? "not published",
      };
      break;
    }
    layers.push({
      layer: layer.number,
      subject: layer.subject,
      pullRequest: pull.number,
      sha: pull.head.sha,
    });
    tip = pull;
  }
  return tip && (count === null || layers.length === count)
    ? { eligible: true, layers, tip, blocker }
    : { eligible: false, layers, blocker };
}

export function runMerge(cwd: string, options: MergeOptions): SubprocessEffect<MergeResult> {
  return Effect.gen(function* () {
    const destination = yield* readDestination(cwd, options);
    const { git, github, localBranch, repo, base, target, intents } = destination;
    // Merge never fetches, rewrites local history, or publishes dirty/unpublished work.
    yield* requireObject(git, options.remote, target, true);
    const history = yield* inspectHistory(git, target);
    const ids = publicationIds(history.layers, intents);
    const tracking = yield* readTracking(git, ids, intents);
    yield* logEvent("merge_requested", { cwd, ...options, repo, base, target });
    const snapshot = yield* readPublicationSnapshot(destination, ids, true).pipe(
      Effect.filterOrFail(
        ({ signals }) => ![...signals.values()].includes(null),
        () => mismatch("PRs changed while reading their merge signals; retry merge."),
      ),
      Effect.retry(retryObservation),
    );
    const plan = yield* Effect.fromResult(
      planPublication({
        layers: history.layers,
        snapshot,
        tracking,
        verifiedRewrites: new Set(),
        base,
        count: null,
        rebase: false,
      }),
    );
    yield* Effect.fromResult(requireLinked(plan));
    const selection = selectPrefix(
      plan.rows,
      options.count,
      history.needsRebase || plan.merged.length > 0,
      tracking,
      snapshot.signals,
    );
    const summary = {
      eligible: selection.eligible,
      layers: selection.layers,
      blocker: selection.blocker,
      repository: repo,
      base,
      stackNumber: plan.stack?.number ?? null,
      requestedCount: options.count,
    };
    if (options.dryRun) return { ...summary, outcome: "preview" as const };
    if (!selection.eligible) {
      const reason =
        selection.blocker === null
          ? "No further eligible layers."
          : `Layer ${selection.blocker.layer}: ${selection.blocker.reason}.`;
      return yield* Effect.fail(
        new StackRejection({
          code: "MergeNotEligible",
          message: `Not merging: ${reason}${options.count === null ? "" : ` Requested ${options.count}; ${selection.layers.length} eligible.`}`,
        }),
      );
    }
    if (
      (yield* currentBranch(git)) !== localBranch ||
      (yield* git.readRef("HEAD")) !== (history.layers.at(-1)?.sha ?? history.mergeBase)
    ) {
      return yield* Effect.fail(
        new StackRejection({
          code: "LocalHeadMoved",
          message: "The local branch changed while checking merge eligibility; retry.",
        }),
      );
    }
    const { tip } = selection;
    const requested = yield* github.requestMerge(tip);
    const { receipt, requestId } = yield* poll(github, tip, requested);
    yield* logEvent("merge_outcome", { pullRequest: tip.number, requestId, receipt });
    if (receipt.status === "failed") {
      return yield* Effect.fail(
        new StackRejection({
          code: "MergeRejected",
          message: `Merge of PR #${tip.number}${requestId ? ` (request ${requestId})` : ""} failed: ${receipt.details.message}`,
        }),
      );
    }
    return {
      ...summary,
      outcome: receipt.status === "enqueued" ? ("queued" as const) : receipt.status,
      requestId,
      mergeSha: receipt.status === "merged" ? receipt.details.sha : null,
      message: receipt.details.message,
    };
  });
}
