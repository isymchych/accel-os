import { Effect, Result } from "effect";

import { logEvent } from "../../lib/execution-log.ts";
import type { Destination } from "./destination.ts";
import { SnapshotMismatch, StackRejection } from "./errors.ts";
import type { WriteUnconfirmed } from "./errors.ts";
import { publishedRef, updateRefs } from "./git.ts";
import type { GitClient, LocalHistory } from "./git.ts";
import type { SubprocessEffect } from "./process.ts";
import { pushLayers } from "./publication-git.ts";
import type { PublicationBatch, Tracking } from "./reconcile.ts";
import { mismatch, pullKey, readPublicationSnapshot, retryObservation } from "./snapshot.ts";
import { headBranch } from "./stack.ts";
import type { CommitSha, LocalLayer, RemoteSnapshot, StackId } from "./stack.ts";

export interface UpdateProgress {
  readonly completed: readonly string[];
  readonly record: (action: string) => Effect.Effect<void>;
}

export function createProgress(): UpdateProgress {
  const completed: string[] = [];
  return {
    completed,
    record: (action) =>
      Effect.gen(function* () {
        yield* logEvent("update_action_completed", { action });
        completed.push(action);
      }),
  };
}

export interface Publication {
  readonly destination: Destination;
  readonly history: LocalHistory;
  readonly tracking: ReadonlyMap<StackId, Tracking>;
  readonly batch: PublicationBatch;
  readonly ids: readonly StackId[];
  readonly ready: RemoteSnapshot;
}

interface ExpectedHead {
  readonly sha: CommitSha;
  readonly pullNumber: number | null;
}

interface ObservedPublication {
  readonly snapshot: RemoteSnapshot;
  readonly expectedHeads: ReadonlyMap<StackId, ExpectedHead>;
}

type ExpectedWrite = { readonly receipt: Result.Result<number, WriteUnconfirmed> } & (
  | {
      readonly kind: "pull";
      readonly id: StackId;
    }
  | {
      readonly kind: "stack";
      readonly members: readonly number[];
      readonly existingStack: number | null;
    }
);

function checkHeads(
  snapshot: RemoteSnapshot,
  { ids, ready, destination: { base } }: Publication,
  expectedHeads: ReadonlyMap<StackId, ExpectedHead>,
): Result.Result<void, SnapshotMismatch> {
  for (const id of ids) {
    if (expectedHeads.has(id)) continue;
    const branch = headBranch(id);
    if (
      ready.heads.get(branch) !== snapshot.heads.get(branch) ||
      pullKey(ready.pulls.get(id)) !== pullKey(snapshot.pulls.get(id))
    ) {
      return Result.fail(mismatch(`Unselected layer ${branch} changed during publication.`));
    }
  }
  let parent = base;
  for (const [id, { sha, pullNumber }] of expectedHeads) {
    const branch = headBranch(id);
    const pull = snapshot.pulls.get(id);
    if (
      snapshot.heads.get(branch) !== sha ||
      (pullNumber !== null && pull?.number !== pullNumber) ||
      (pull && (pull.state !== "open" || pull.base !== parent))
    ) {
      return Result.fail(
        mismatch(
          `GitHub has not confirmed the expected publication of ${branch} against ${parent}.`,
        ),
      );
    }
    parent = branch;
  }
  return Result.succeed(undefined);
}

function checkWrite(
  snapshot: RemoteSnapshot,
  base: string,
  expected: ExpectedWrite,
): Result.Result<void, SnapshotMismatch> {
  const receipt = Result.isSuccess(expected.receipt) ? expected.receipt.success : null;
  if (expected.kind === "pull") {
    const pull = snapshot.pulls.get(expected.id);
    return pull && (receipt === null || pull.number === receipt)
      ? Result.succeed(undefined)
      : Result.fail(
          mismatch(
            `Waiting for the PR creation for ${headBranch(expected.id)}; do not create it manually while waiting.`,
          ),
        );
  }
  const linked = snapshot.stacks.find((stack) =>
    stack.members.some((pr) => pr.number === expected.members[0]),
  );
  const members = linked?.members.filter((pr) => pr.state === "open").map((pr) => pr.number);
  if (
    !linked?.open ||
    linked.base !== base ||
    (expected.existingStack !== null && linked.number !== expected.existingStack) ||
    (receipt !== null && linked.number !== receipt) ||
    members?.join(",") !== expected.members.join(",")
  ) {
    return Result.fail(
      mismatch("Waiting for GitHub to confirm the exact ordered stack membership."),
    );
  }
  return Result.succeed(undefined);
}

// Retry the reads and checks together, never the write that preceded them.
function observePublication(
  publication: Publication,
  expectedHeads: ReadonlyMap<StackId, ExpectedHead>,
  expectedWrite?: ExpectedWrite,
): SubprocessEffect<RemoteSnapshot> {
  return Effect.gen(function* () {
    const snapshot = yield* readPublicationSnapshot(publication.destination, publication.ids);
    yield* Effect.fromResult(checkHeads(snapshot, publication, expectedHeads));
    if (expectedWrite) {
      yield* Effect.fromResult(checkWrite(snapshot, publication.destination.base, expectedWrite));
    }
    return snapshot;
  }).pipe(
    Effect.retry(retryObservation),
    Effect.mapError((error) => {
      const receipt = expectedWrite?.receipt;
      // A failed receipt matters only if we could not confirm that particular write.
      if (!receipt || Result.isSuccess(receipt) || !(error instanceof SnapshotMismatch))
        return error;
      return new SnapshotMismatch({
        code: error.code,
        message: error.message,
        cause: receipt.failure,
      });
    }),
  );
}

export function recordIntents({
  destination: { git, prefix, intents },
  batch,
}: Publication): SubprocessEffect<void> {
  return updateRefs(
    git,
    batch
      .filter(({ layer: { id, sha } }) => intents.get(id) !== sha)
      .map(({ layer: { id, sha } }) => ({
        ref: `${prefix}${id}`,
        next: sha,
        previous: intents.get(id) ?? null,
      })),
  );
}

export function publishHeads(
  publication: Publication,
  progress: UpdateProgress,
): SubprocessEffect<ObservedPublication> {
  return Effect.gen(function* () {
    const {
      destination: { git, remote },
      batch,
      ready,
    } = publication;
    yield* pushLayers(git, remote, batch);
    const expectedHeads = new Map<StackId, ExpectedHead>(
      batch.map(({ layer: { id, sha }, pull }) => [id, { sha, pullNumber: pull?.number ?? null }]),
    );
    if (!batch.some(({ push }) => push)) return { snapshot: ready, expectedHeads };
    yield* progress.record("Pushed changed heads atomically with explicit leases");
    const snapshot = yield* observePublication(publication, expectedHeads);
    return { snapshot, expectedHeads };
  });
}

export function ensurePullRequests(
  publication: Publication,
  heads: ObservedPublication,
  progress: UpdateProgress,
): SubprocessEffect<ObservedPublication & { readonly created: ReadonlySet<StackId> }> {
  return Effect.gen(function* () {
    const {
      destination: { git, github, base },
      batch,
    } = publication;
    let { snapshot } = heads;
    const expectedHeads = new Map(heads.expectedHeads);
    const created = new Set<StackId>();
    for (const [index, row] of batch.entries()) {
      const { id, sha } = row.layer;
      if (snapshot.pulls.get(id)) continue;
      const parent = batch[index - 1]?.branch ?? base;
      const { title, body } = yield* pullText(git, row.layer);
      const receipt = yield* github
        .createPull({ head: row.branch, base: parent, title, body })
        .pipe(Effect.result);
      if (Result.isSuccess(receipt))
        yield* progress.record(`GitHub accepted PR #${receipt.success}`);
      snapshot = yield* observePublication(publication, expectedHeads, {
        kind: "pull",
        id,
        receipt,
      });
      const pull = snapshot.pulls.get(id);
      if (pull) {
        created.add(id);
        expectedHeads.set(id, { sha, pullNumber: pull.number });
        if (Result.isFailure(receipt)) yield* progress.record(`Recovered PR #${pull.number}`);
      }
    }
    return { snapshot, expectedHeads, created };
  });
}

interface StackWrite {
  readonly existingStack: number | null;
  readonly append: readonly number[];
  readonly members: readonly number[];
}

function planStackWrite(
  { destination: { base }, batch }: Publication,
  snapshot: RemoteSnapshot,
): Result.Result<StackWrite | null, SnapshotMismatch | StackRejection> {
  const numbers: number[] = [];
  for (const {
    layer: { id },
  } of batch) {
    const pull = snapshot.pulls.get(id);
    if (!pull) return Result.fail(mismatch("A selected PR disappeared before stack linking."));
    numbers.push(pull.number);
  }
  const matching = snapshot.stacks.filter((stack) =>
    stack.members.some((pr) => numbers.includes(pr.number)),
  );
  const stack = matching[0];
  const open =
    stack?.members.filter(({ state }) => state === "open").map(({ number }) => number) ?? [];
  if (
    matching.length > 1 ||
    (stack && (!stack.open || stack.base !== base)) ||
    numbers.some((number, index) => index < open.length && number !== open[index])
  ) {
    return Result.fail(
      new StackRejection({
        code: "StackTopologyMismatch",
        message: "GitHub stack membership changed before linking; not writing it.",
      }),
    );
  }
  if (numbers.length <= open.length || (!stack && numbers.length < 2)) {
    return Result.succeed(null);
  }
  return Result.succeed({
    existingStack: stack?.number ?? null,
    append: numbers.slice(open.length),
    members: numbers,
  });
}

export function ensureStackMembership(
  publication: Publication,
  { snapshot, expectedHeads }: ObservedPublication,
  progress: UpdateProgress,
): SubprocessEffect<RemoteSnapshot> {
  return Effect.gen(function* () {
    const write = yield* Effect.fromResult(planStackWrite(publication, snapshot));
    if (!write) return snapshot;
    const { existingStack, append, members } = write;
    const receipt = yield* publication.destination.github
      .writeStack(existingStack, append)
      .pipe(Effect.result);
    if (Result.isSuccess(receipt)) {
      yield* progress.record(
        existingStack === null
          ? `GitHub accepted stack #${receipt.success}`
          : `GitHub accepted extension of stack #${existingStack}`,
      );
    }
    const confirmed = yield* observePublication(publication, expectedHeads, {
      kind: "stack",
      members,
      existingStack,
      receipt,
    });
    if (Result.isFailure(receipt)) {
      yield* progress.record(
        existingStack === null
          ? "Recovered native stack creation"
          : `Recovered extension of stack #${existingStack}`,
      );
    }
    return confirmed;
  });
}

export function recordPublication(
  { destination: { git, prefix, intents }, batch, tracking }: Publication,
  confirmed: RemoteSnapshot,
  progress: UpdateProgress,
): SubprocessEffect<ReadonlyMap<StackId, CommitSha | null>> {
  return Effect.gen(function* () {
    const baselineEdits = batch
      .filter(({ layer: { id, sha } }) => tracking.get(id)?.baseline !== sha)
      .map(({ layer: { id, sha } }) => ({
        ref: publishedRef(id),
        next: sha,
        previous: tracking.get(id)?.baseline ?? null,
      }));
    const cleanup = [...intents].flatMap(([id, previous]) =>
      confirmed.pulls.get(id)?.state === "merged"
        ? [{ ref: `${prefix}${id}`, previous, next: null }]
        : [],
    );
    yield* updateRefs(git, [...baselineEdits, ...cleanup]);
    if (baselineEdits.length || cleanup.length)
      yield* progress.record("Recorded confirmed publication");
    const baselines = new Map([...tracking].map(([id, record]) => [id, record.baseline]));
    for (const {
      layer: { id, sha },
    } of batch)
      baselines.set(id, sha);
    return baselines;
  });
}

function pullText(
  git: GitClient,
  layer: LocalLayer,
): SubprocessEffect<{ title: string; body: string }> {
  return Effect.gen(function* () {
    const body = (yield* git.git(["show", "-s", "--format=%b", layer.sha])).trimEnd();
    // Only strip the actual trailer block, not matching text in prose.
    const blocks = body.split(/\n[ \t]*\n/u);
    const last = blocks.at(-1) ?? "";
    if (/^Stack-Id:/imu.test(last)) {
      blocks[blocks.length - 1] = last
        .replace(/^Stack-Id:[^\n]*(?:\n[ \t]+[^\n]*)*\n?/gimu, "")
        .trimEnd();
    }
    return { title: layer.subject, body: blocks.join("\n\n").trimEnd() };
  });
}
