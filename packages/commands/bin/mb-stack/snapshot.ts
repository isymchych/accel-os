import { Effect, Result, Schedule } from "effect";

import type { Destination } from "./destination.ts";
import { GitHubReadFailed, SnapshotMismatch, StackRejection } from "./errors.ts";
import type { GitHubQueries } from "./github.ts";
import type { SubprocessEffect } from "./process.ts";
import { readRemoteRefs } from "./publication-git.ts";
import { headBranch } from "./stack.ts";
import type { CommitSha, LocalLayer, PullRequest, RemoteSnapshot, StackId } from "./stack.ts";

const delayedReads = Schedule.recurs(6).pipe(Schedule.addDelay(() => Effect.succeed("350 millis")));
export const mismatch = (message: string): SnapshotMismatch =>
  new SnapshotMismatch({ code: "RemoteSnapshotMismatch", message });
export const retryObservation = {
  schedule: delayedReads,
  while: (error: unknown): boolean =>
    error instanceof SnapshotMismatch || error instanceof GitHubReadFailed,
};

export function pullKey(pull: PullRequest | null | undefined): string {
  return pull
    ? `${pull.number}:${pull.state}:${pull.base}:${pull.stackNumber}:${pull.head.sha}:${pull.draft}`
    : "";
}

function checkSnapshot(
  snapshot: RemoteSnapshot,
  refs: ReadonlyMap<string, CommitSha>,
  ids: readonly StackId[],
): Result.Result<void, SnapshotMismatch> {
  const members = new Map(
    snapshot.stacks.flatMap((stack) => stack.members.map((pr) => [pr.head.branch, pr] as const)),
  );
  for (const id of ids) {
    const branch = headBranch(id);
    const sha = refs.get(branch);
    const pull = snapshot.pulls.get(id);
    const member = members.get(branch);
    if (
      snapshot.heads.get(branch) !== sha ||
      (pull?.state === "open" && pull.head.sha !== sha) ||
      (Boolean(pull?.stackNumber) && !member) ||
      (member && pullKey(member) !== pullKey(pull))
    ) {
      return Result.fail(
        mismatch(
          `Git and GitHub have not agreed on the head, PR and stack membership for ${branch}.`,
        ),
      );
    }
  }
  for (const stack of snapshot.stacks) {
    for (const member of stack.members) {
      if (member.state === "open" && refs.get(member.head.branch) !== member.head.sha) {
        return Result.fail(
          mismatch(`Stack #${stack.number} and Git disagree on PR #${member.number}.`),
        );
      }
    }
  }
  return Result.succeed(undefined);
}

export function readGitHubSnapshot(
  github: GitHubQueries,
  fullName: string,
  ids: readonly StackId[],
  options: { readonly signals?: boolean; readonly uniquePulls?: boolean } = {},
): SubprocessEffect<RemoteSnapshot, GitHubReadFailed | SnapshotMismatch | StackRejection> {
  if (!ids.length)
    return Effect.succeed({ heads: new Map(), pulls: new Map(), stacks: [], signals: new Map() });
  return Effect.gen(function* () {
    const [heads, entries] = yield* Effect.all(
      [
        github.heads,
        Effect.forEach(
          ids,
          (id) =>
            github
              .pull(id, fullName, options.uniquePulls)
              .pipe(Effect.map((pr) => [id, pr] as const)),
          { concurrency: 4 },
        ),
      ],
      { concurrency: 2 },
    );
    const open: PullRequest[] = [];
    const stackNumbers = new Set<number>();
    for (const [, pr] of entries) {
      if (!pr) continue;
      if (pr.stackNumber !== null) stackNumbers.add(pr.stackNumber);
      if (options.signals !== false && pr.state === "open") open.push(pr);
    }
    const [stacks, signals] = yield* Effect.all(
      [
        Effect.forEach(stackNumbers, github.stack, { concurrency: 4 }),
        Effect.forEach(
          open,
          (pr) => github.signals(pr).pipe(Effect.map((result) => [pr.number, result] as const)),
          { concurrency: 4 },
        ),
      ],
      { concurrency: 2 },
    );
    return { heads, pulls: new Map(entries), stacks, signals: new Map(signals) };
  });
}

export function publicationIds(
  layers: readonly LocalLayer[],
  intents: ReadonlyMap<StackId, CommitSha>,
): readonly StackId[] {
  return [
    ...new Set([...intents.keys(), ...layers.flatMap(({ id }) => (id === null ? [] : [id]))]),
  ];
}

export function readPublicationSnapshot(
  { git, github, repo, remote, base, target }: Destination,
  ids: readonly StackId[],
  signals = false,
): SubprocessEffect<RemoteSnapshot> {
  return Effect.gen(function* () {
    const [refs, snapshot] = yield* Effect.all(
      [
        readRemoteRefs(git, remote, base),
        readGitHubSnapshot(github, repo, ids, { signals, uniquePulls: true }),
      ],
      { concurrency: 2 },
    );
    if (refs.get(base) !== target) {
      return yield* Effect.fail(
        new StackRejection({
          code: "TargetMoved",
          message: `Target ${remote}/${base} moved during preparation; retry from a new snapshot.`,
        }),
      );
    }
    yield* Effect.fromResult(checkSnapshot(snapshot, refs, ids));
    return snapshot;
  });
}
