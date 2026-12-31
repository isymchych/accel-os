import { Result } from "effect";

import { StackRejection } from "./errors.ts";
import type { RejectionCode } from "./errors.ts";
import { headBranch } from "./stack.ts";
import type {
  CommitSha,
  LocalLayer,
  NativeStack,
  PullRequest,
  RemoteSnapshot,
  StackHeadBranch,
  StackId,
} from "./stack.ts";

export interface Tracking {
  readonly baseline: CommitSha | null;
  readonly intent: CommitSha | null;
}

export interface PlannedLayer {
  readonly layer: LocalLayer;
  readonly branch: StackHeadBranch | null;
  readonly expected: CommitSha | null;
  readonly pull: PullRequest | null;
  readonly action: "create" | "update" | "keep" | "skip";
  readonly push: boolean;
}

export interface PublicationPlan {
  readonly rows: readonly PlannedLayer[];
  readonly selected: readonly PlannedLayer[];
  readonly stack: NativeStack | null;
  readonly stackAction: "create" | "extend" | null;
  readonly rebase: boolean;
  readonly assignIds: readonly number[];
  readonly merged: readonly LocalLayer[];
}

interface PublishableLayer {
  readonly layer: LocalLayer & { readonly id: StackId };
  readonly branch: StackHeadBranch;
  readonly expected: CommitSha | null;
  readonly pull: PullRequest | null;
  readonly push: boolean;
}

export type PublicationBatch = readonly PublishableLayer[];

function reject(code: RejectionCode, message: string): Result.Result<never, StackRejection> {
  return Result.fail(new StackRejection({ code, message }));
}

function mergedPrefix(
  layers: readonly LocalLayer[],
  snapshot: RemoteSnapshot,
  tracking: ReadonlyMap<StackId, Tracking>,
): Result.Result<readonly LocalLayer[], StackRejection> {
  const merged: LocalLayer[] = [];
  for (const layer of layers) {
    const pull = layer.id ? snapshot.pulls.get(layer.id) : null;
    if (pull?.state !== "merged" || !layer.id) continue;
    if (merged.length + 1 !== layer.number) {
      return reject(
        "StackTopologyMismatch",
        `Merged PR #${pull.number} is not in a local bottom prefix.`,
      );
    }
    const saved = tracking.get(layer.id);
    if (!saved?.baseline && !saved?.intent) {
      return reject(
        "MissingPublicationBaseline",
        `PR #${pull.number} has no local publication record. Run mb-stack adopt from a branch matching the published history.`,
      );
    }
    if (
      pull.head.sha !== layer.sha ||
      (saved.baseline !== layer.sha && saved.intent !== layer.sha)
    ) {
      return reject(
        "MergedLayerModified",
        `PR #${pull.number} merged, but its local layer is not the confirmed merged head. Preserve or move your edits before retrying.`,
      );
    }
    merged.push(layer);
  }
  return Result.succeed(merged);
}

export interface PublicationInput {
  readonly layers: readonly LocalLayer[];
  readonly snapshot: RemoteSnapshot;
  readonly tracking: ReadonlyMap<StackId, Tracking>;
  readonly verifiedRewrites: ReadonlySet<StackId>;
  readonly base: string;
  readonly count: number | null;
  readonly rebase: boolean;
}

function activeStack(
  survivors: readonly LocalLayer[],
  { snapshot, tracking, base }: PublicationInput,
): Result.Result<NativeStack | null, StackRejection> {
  const byBranch = new Set<string>(survivors.flatMap(({ id }) => (id ? [headBranch(id)] : [])));
  for (const [id, { intent }] of tracking) {
    if (intent && !byBranch.has(headBranch(id)) && snapshot.pulls.get(id)?.state !== "merged") {
      return reject(
        "PublishedCommitMissing",
        `${headBranch(id)} has a publication record but no local layer.`,
      );
    }
  }
  const [native, ...otherStacks] = snapshot.stacks.filter(
    (stack) => stack.open || stack.members.some(({ state }) => state !== "merged"),
  );
  if (otherStacks.length || snapshot.stacks.some((stack) => stack.base !== base)) {
    return reject(
      "StackTopologyMismatch",
      `Local layers do not belong to one native stack targeting ${base}.`,
    );
  }
  if (!native) return Result.succeed(null);
  let sawOpen = false;
  for (const member of native.members) {
    if (member.state === "closed" || (sawOpen && member.state === "merged")) {
      return reject(
        "StackTopologyMismatch",
        `PR #${member.number} is closed without merging or lies outside the merged prefix.`,
      );
    }
    if (member.state === "open" && !byBranch.has(member.head.branch)) {
      return reject(
        "PublishedCommitMissing",
        `PR #${member.number} (${member.head.branch}) has no local layer.`,
      );
    }
    sawOpen ||= member.state === "open";
  }
  if (sawOpen && !native.open) {
    return reject(
      "StackTopologyMismatch",
      `Stack #${native.number} is closed but still has open members.`,
    );
  }
  return Result.succeed(sawOpen ? native : null);
}

function expectedHead(
  { id }: LocalLayer,
  branch: StackHeadBranch | null,
  pull: PullRequest | null,
  { snapshot, tracking, verifiedRewrites }: PublicationInput,
): Result.Result<CommitSha | null, StackRejection> {
  const expected = branch ? (snapshot.heads.get(branch) ?? null) : null;
  const record = id ? tracking.get(id) : null;
  const baseline = record?.baseline ?? null;
  const intent = record?.intent ?? null;
  const accounted =
    expected !== null &&
    (expected === baseline || expected === intent || (id !== null && verifiedRewrites.has(id)));
  if (!accounted && (baseline || expected || pull)) {
    return reject(
      baseline ? "RemoteDiverged" : "MissingPublicationBaseline",
      baseline
        ? `${branch} changed or disappeared since the last confirmed publication; not overwriting it.`
        : `${branch} has remote work but no trusted local publication record. Run mb-stack adopt from a branch matching the published history.`,
    );
  }
  return Result.succeed(expected);
}

function checkPull(
  pull: PullRequest | null,
  previousBranch: string | null,
  member: PullRequest | undefined,
): Result.Result<void, StackRejection> {
  if (pull && (pull.state !== "open" || pull.base !== previousBranch)) {
    return reject(
      "StackTopologyMismatch",
      `PR #${pull.number} is not open against ${previousBranch ?? "the previous layer"}; not retargeting it.`,
    );
  }
  if (member ? member.number !== pull?.number : Boolean(pull?.stackNumber)) {
    return reject(
      "StackTopologyMismatch",
      "The GitHub stack does not match the local layer order.",
    );
  }
  return Result.succeed(undefined);
}

function planHeads(
  survivors: readonly LocalLayer[],
  limit: number,
  firstIdRewrite: number,
  openMembers: readonly PullRequest[],
  input: PublicationInput,
): Result.Result<readonly PlannedLayer[], StackRejection> {
  return Result.gen(function* () {
    const rows: PlannedLayer[] = [];
    let previousBranch: string | null = input.base;
    for (const [index, layer] of survivors.entries()) {
      const branch = layer.id ? headBranch(layer.id) : null;
      const pull = layer.id ? (input.snapshot.pulls.get(layer.id) ?? null) : null;
      yield* checkPull(pull, previousBranch, openMembers[index]);
      const expected = yield* expectedHead(layer, branch, pull, input);
      const rewrite = input.rebase || layer.number >= firstIdRewrite;
      const push = rewrite || expected !== layer.sha;
      previousBranch = branch;
      const head = { layer, branch, expected, pull };
      if (index >= limit) rows.push({ ...head, action: "skip", push: false });
      else if (!expected || !pull) rows.push({ ...head, action: "create", push });
      else if (push) rows.push({ ...head, action: "update", push: true });
      else rows.push({ ...head, action: "keep", push: false });
    }
    return rows;
  });
}

export function planPublication(
  input: PublicationInput,
): Result.Result<PublicationPlan, StackRejection> {
  return Result.gen(function* () {
    const { layers, snapshot, tracking, count, rebase } = input;
    const merged = yield* mergedPrefix(layers, snapshot, tracking);
    const survivors = layers.slice(merged.length);
    const stack = yield* activeStack(survivors, input);
    const openMembers = stack?.members.filter(({ state }) => state === "open") ?? [];
    const wip = survivors.findIndex((layer) => layer.wip !== null);
    const limit = Math.min(wip < 0 ? survivors.length : wip, count ?? survivors.length);
    const assignIds = survivors
      .slice(0, limit)
      .filter(({ id }) => !id)
      .map(({ number }) => number);
    const rows = yield* planHeads(survivors, limit, assignIds[0] ?? Infinity, openMembers, input);
    const selected = rows.slice(0, limit);
    if (
      rows.slice(limit).some(({ expected }) => expected !== null) &&
      (rebase || selected.some(({ push }) => push))
    ) {
      return yield* reject(
        "PartialUpdate",
        "This selection would leave a published descendant on stale history. Include it explicitly, or move the WIP boundary.",
      );
    }
    // A remote suffix must not have a gap in its published ancestry, even when
    // an unfinished operation has not created all the PRs yet.
    for (const [index, row] of rows.entries()) {
      if (row.expected && index > 0 && !rows[index - 1]?.expected) {
        return yield* reject(
          "StackTopologyMismatch",
          `${row.branch} is published above an unpublished layer.`,
        );
      }
    }
    const stackAction = stack
      ? selected.length > openMembers.length
        ? "extend"
        : null
      : selected.length >= 2
        ? "create"
        : null;
    return { rows, selected, stack, stackAction, rebase, assignIds, merged };
  });
}

export function preparePublicationBatch(
  plan: PublicationPlan,
): Result.Result<PublicationBatch, StackRejection> {
  const batch: PublishableLayer[] = [];
  for (const row of plan.selected) {
    const { layer, expected, pull, push } = row;
    if (layer.id === null || row.branch !== headBranch(layer.id)) {
      return reject(
        "IdentityChanged",
        `Layer ${layer.number} has no matching publication identity after the local rewrite; no remote writes were attempted.`,
      );
    }
    batch.push({
      layer: { ...layer, id: layer.id },
      branch: headBranch(layer.id),
      expected,
      pull,
      push,
    });
  }
  return Result.succeed(batch);
}

export function requireLinked(plan: PublicationPlan): Result.Result<void, StackRejection> {
  const open = plan.rows.filter(({ pull }) => pull?.state === "open").length;
  const linked = plan.stack?.members.filter(({ state }) => state === "open").length ?? 1;
  return open <= linked
    ? Result.succeed(undefined)
    : reject("StackTopologyMismatch", "Not all published layers belong to the same native stack.");
}
