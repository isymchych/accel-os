import { randomBytes } from "node:crypto";

import { Effect, Result, Schema } from "effect";

import { logEvent } from "../../lib/execution-log.ts";
import { readDestination } from "./destination.ts";
import type { Destination, TargetOptions } from "./destination.ts";
import { isStackError, StackRejection, UpdateFailed } from "./errors.ts";
import { currentBranch, createGitClient, inspectHistory, replay, requireClean } from "./git.ts";
import type { GitClient, LocalHistory } from "./git.ts";
import type { SubprocessEffect } from "./process.ts";
import { readTracking, requireObject, verifyMergedHistory } from "./publication-git.ts";
import {
  createProgress,
  ensurePullRequests,
  ensureStackMembership,
  publishHeads,
  recordIntents,
  recordPublication,
} from "./publication.ts";
import type { Publication, UpdateProgress } from "./publication.ts";
import { planPublication, preparePublicationBatch } from "./reconcile.ts";
import type { PlannedLayer, PublicationPlan, Tracking } from "./reconcile.ts";
import {
  mismatch,
  publicationIds,
  pullKey,
  readPublicationSnapshot,
  retryObservation,
} from "./snapshot.ts";
import { headBranch, StackIdSchema } from "./stack.ts";
import type { CommitSha, LocalLayer, RemoteSnapshot, StackId } from "./stack.ts";
import { correlate } from "./status.ts";
import type { StackStatus } from "./status.ts";

export interface UpdateOptions extends TargetOptions {
  readonly count: number | null;
  readonly dryRun: boolean;
  readonly nr: boolean;
}

type PublicLayerPlan = Pick<PlannedLayer, "branch" | "expected" | "action" | "push"> &
  Pick<LocalLayer, "number" | "subject" | "id" | "wip"> & {
    readonly createPull: boolean;
    readonly pullRequest: number | null;
  };

interface UpdatePreview {
  readonly rebase: boolean;
  readonly assignIds: readonly number[];
  readonly merged: readonly Pick<LocalLayer, "number" | "id" | "subject">[];
  readonly stackAction: PublicationPlan["stackAction"];
  readonly stackNumber: number | null;
  readonly layers: readonly PublicLayerPlan[];
}

interface UpdateSummary {
  readonly target: TargetOptions & {
    readonly branch: string;
    readonly repository: string;
    readonly sha: CommitSha;
    readonly base: string;
  };
  readonly plan: UpdatePreview;
  readonly completed: readonly string[];
}

export type UpdateResult = UpdateSummary &
  ({ readonly dryRun: true } | { readonly dryRun: false; readonly status: StackStatus });

function summarize(plan: PublicationPlan): UpdatePreview {
  return {
    rebase: plan.rebase,
    assignIds: plan.assignIds,
    merged: plan.merged.map(({ number, id, subject }) => ({ number, id, subject })),
    stackAction: plan.stackAction,
    stackNumber: plan.stack?.number ?? null,
    layers: plan.rows.map(({ layer, branch, expected, action, push, pull }) => ({
      number: layer.number,
      subject: layer.subject,
      id: layer.id,
      branch,
      expected,
      action,
      push,
      createPull: action !== "skip" && pull === null,
      pullRequest: pull?.number ?? null,
      wip: layer.wip,
    })),
  };
}

function verifyLocalHead(
  git: GitClient,
  branch: string,
  history: LocalHistory,
): SubprocessEffect<void> {
  return Effect.gen(function* () {
    if (
      (yield* currentBranch(git)) !== branch ||
      (yield* git.readRef("HEAD")) !== (history.layers.at(-1)?.sha ?? history.mergeBase)
    ) {
      yield* Effect.fail(
        new StackRejection({
          code: "LocalHeadMoved",
          message: "The local branch changed during preparation; retry update.",
        }),
      );
    }
  });
}

function rewriteLocal(
  git: GitClient,
  history: LocalHistory,
  plan: PublicationPlan,
  target: CommitSha,
  targetName: string,
  progress: UpdateProgress,
): SubprocessEffect<LocalHistory> {
  return Effect.gen(function* () {
    const replayNeeded = plan.rebase || plan.merged.length > 0;
    if (replayNeeded) {
      yield* replay(git, plan.merged.at(-1)?.sha ?? history.mergeBase, target);
      yield* progress.record(`Rebased local branch onto ${targetName}`);
    }
    const rebased = replayNeeded ? yield* inspectHistory(git, target) : history;
    const assign = new Map(
      plan.assignIds.map((number) => [
        number - plan.merged.length,
        Schema.decodeSync(StackIdSchema)(randomBytes(12).toString("hex")),
      ]),
    );
    if (assign.size) {
      yield* assignIdentities(git, rebased, assign);
      yield* progress.record(`Assigned ${assign.size} Stack-Id trailer(s)`);
    }
    const rewritten = assign.size ? yield* inspectHistory(git, target) : rebased;
    const original = history.layers.slice(plan.merged.length);
    if (
      original.length !== rewritten.layers.length ||
      original.some(
        (layer, index) => (assign.get(index + 1) ?? layer.id) !== rewritten.layers[index]?.id,
      )
    ) {
      return yield* Effect.fail(
        new StackRejection({
          code: "IdentityChanged",
          message:
            "The local rewrite changed the layer count or identity unexpectedly; no remote writes were attempted.",
        }),
      );
    }
    return rewritten;
  });
}

function assignIdentities(
  git: GitClient,
  history: LocalHistory,
  assignments: ReadonlyMap<number, StackId>,
): SubprocessEffect<void> {
  return Effect.gen(function* () {
    const start = history.layers.findIndex(({ number }) => assignments.has(number));
    const first = history.layers[start];
    if (!first)
      return yield* Effect.fail(
        new StackRejection({
          code: "IdentityChanged",
          message: "The rebase changed the expected layer range; not assigning IDs.",
        }),
      );
    const todo = history.layers
      .slice(start)
      .map((layer) => {
        const id = assignments.get(layer.number);
        return `pick ${layer.sha}\n${id ? `exec git commit --amend --no-edit --allow-empty --cleanup=verbatim --trailer Stack-Id:${id}\n` : ""}`;
      })
      .join("");
    return yield* replay(git, `${first.sha}^`, `${first.sha}^`, todo).pipe(Effect.asVoid);
  });
}

function verifyBeforePush(
  ids: readonly StackId[],
  initialIds: readonly StackId[],
  before: RemoteSnapshot,
  after: RemoteSnapshot,
  tracking: ReadonlyMap<StackId, Tracking>,
): Result.Result<void, StackRejection> {
  for (const id of ids) {
    const branch = headBranch(id);
    if (initialIds.includes(id)) {
      if (
        after.heads.get(branch) !== before.heads.get(branch) ||
        pullKey(after.pulls.get(id)) !== pullKey(before.pulls.get(id))
      ) {
        return Result.fail(
          new StackRejection({
            code: "RemoteDiverged",
            message: `${branch} changed during preparation. Not refreshing its lease; retry update.`,
          }),
        );
      }
    } else if (after.heads.has(branch) || after.pulls.get(id) || tracking.get(id)?.baseline) {
      return Result.fail(
        new StackRejection({
          code: "DuplicateStackId",
          message: `New Stack-Id ${id} already exists; no remote writes were attempted.`,
        }),
      );
    }
  }
  return Result.succeed(undefined);
}

interface PreparedUpdate {
  readonly destination: Destination;
  readonly history: LocalHistory;
  readonly initialIds: readonly StackId[];
  readonly snapshot: RemoteSnapshot;
  readonly verifiedRewrites: ReadonlySet<StackId>;
  readonly preview: PublicationPlan;
}

function prepareUpdate(cwd: string, options: UpdateOptions): SubprocessEffect<PreparedUpdate> {
  return Effect.gen(function* () {
    const { remote, dryRun, count, nr } = options;
    yield* requireClean(createGitClient(cwd));
    const destination = yield* readDestination(cwd, options, true);
    const { git, localBranch, repo, base, target, intents } = destination;
    yield* logEvent("update_requested", { ...options, cwd, localBranch, repo, base, target });
    yield* requireObject(git, remote, target, dryRun);
    const history = yield* inspectHistory(git, target);
    const initialIds = publicationIds(history.layers, intents);
    const tracking = yield* readTracking(git, initialIds, intents);
    // Retry the complete observation; do not reuse an intermediate server rebase.
    const { snapshot, evidence } = yield* Effect.gen(function* () {
      const observed = yield* readPublicationSnapshot(destination, initialIds);
      for (const [id, record] of tracking) {
        if (record.baseline && observed.heads.has(headBranch(id)) && !observed.pulls.get(id)) {
          return yield* Effect.fail(
            mismatch(
              `${headBranch(id)} has a confirmed publication but GitHub did not return its PR. Not recreating it.`,
            ),
          );
        }
      }
      const proof = yield* verifyMergedHistory(git, remote, target, dryRun, observed, tracking);
      return { snapshot: observed, evidence: proof };
    }).pipe(Effect.retry(retryObservation));
    const preview = yield* Effect.fromResult(
      planPublication({
        layers: history.layers,
        snapshot,
        tracking,
        verifiedRewrites: evidence.rewrites,
        base,
        count,
        rebase: history.needsRebase && (!nr || evidence.mergeShas.length > 0),
      }),
    );
    return {
      destination,
      history,
      initialIds,
      snapshot,
      verifiedRewrites: evidence.rewrites,
      preview,
    };
  });
}

function preparePublication(
  { destination, history, initialIds, snapshot, verifiedRewrites, preview }: PreparedUpdate,
  count: number | null,
  progress: UpdateProgress,
): SubprocessEffect<Publication> {
  return Effect.gen(function* () {
    const { git, localBranch, remote, base, target, intents } = destination;
    yield* verifyLocalHead(git, localBranch, history);
    const rewritten = yield* rewriteLocal(
      git,
      history,
      preview,
      target,
      `${remote}/${base}`,
      progress,
    );
    const ids = publicationIds(rewritten.layers, intents);
    const tracking = yield* readTracking(git, ids, intents);
    const ready = yield* readPublicationSnapshot(destination, ids).pipe(
      Effect.retry(retryObservation),
    );
    yield* Effect.fromResult(verifyBeforePush(ids, initialIds, snapshot, ready, tracking));
    const plan = yield* Effect.fromResult(
      planPublication({
        layers: rewritten.layers,
        snapshot: ready,
        tracking,
        verifiedRewrites,
        base,
        count,
        rebase: false,
      }),
    );
    yield* verifyLocalHead(git, localBranch, rewritten);
    const batch = yield* Effect.fromResult(preparePublicationBatch(plan));
    return { destination, history: rewritten, batch, ids, ready, tracking };
  });
}

export function runUpdate(
  cwd: string,
  options: UpdateOptions,
): SubprocessEffect<UpdateResult, UpdateFailed> {
  return Effect.suspend(() => {
    const progress = createProgress();
    return Effect.gen(function* () {
      const prepared = yield* prepareUpdate(cwd, options);
      const { localBranch, repo, remote, base, target } = prepared.destination;
      const summaryTarget = {
        branch: localBranch.slice("refs/heads/".length),
        repository: repo,
        remote,
        base,
        sha: target,
      };
      if (options.dryRun) {
        return {
          dryRun: true as const,
          target: summaryTarget,
          plan: summarize(prepared.preview),
          completed: progress.completed,
        };
      }

      const publication = yield* preparePublication(prepared, options.count, progress);
      yield* recordIntents(publication);
      const heads = yield* publishHeads(publication, progress);
      const pulls = yield* ensurePullRequests(publication, heads, progress);
      const confirmed = yield* ensureStackMembership(publication, pulls, progress);
      const baselines = yield* recordPublication(publication, confirmed, progress);
      return {
        dryRun: false as const,
        target: summaryTarget,
        plan: summarize(prepared.preview),
        completed: progress.completed,
        status: correlate(publication.history.layers, base, baselines, confirmed),
      };
    }).pipe(
      Effect.mapError(
        (cause) =>
          new UpdateFailed({
            code: isStackError(cause) ? cause.code : "UpdateFailed",
            message: cause.message,
            completed: progress.completed,
            cause,
          }),
      ),
    );
  });
}
