import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Schema } from "effect";

import { SnapshotMismatch, StackRejection, WriteUnconfirmed } from "./errors.ts";
import { publishedRef } from "./git.ts";
import type { GitClient } from "./git.ts";
import type { SubprocessEffect } from "./process.ts";
import type { PublicationBatch, Tracking } from "./reconcile.ts";
import { headBranch, isCommitSha, isStackId, Sha1CommitSchema } from "./stack.ts";
import type { CommitSha, PullRequest, RemoteSnapshot, StackId } from "./stack.ts";

const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
const isSha1Commit = Schema.is(Sha1CommitSchema);

// An intent is recorded before pushing. It both roots the attempted commit and
// associates it with this local branch and destination, even if a layer is dropped.
export function publicationRefs(
  git: GitClient,
  branch: string,
  repo: string,
  base: string,
): SubprocessEffect<{ prefix: string; intents: ReadonlyMap<StackId, CommitSha> }> {
  return Effect.gen(function* () {
    const root = `refs/mb-stack/work/${hash(branch)}/`;
    const prefix = `${root}${hash(`${repo.toLowerCase()}\n${base}`)}/`;
    const raw = yield* git.git(["for-each-ref", "--format=%(refname) %(objectname)", root]);
    const intents = new Map<StackId, CommitSha>();
    for (const line of raw.trimEnd().split("\n").filter(Boolean)) {
      const [ref, sha] = line.split(" ");
      if (!ref?.startsWith(prefix)) {
        return yield* Effect.fail(
          new StackRejection({
            code: "StackTopologyMismatch",
            message: `This local branch already records publication against another destination. Not retargeting to ${repo}:${base}.`,
          }),
        );
      }
      const id = ref.slice(prefix.length);
      if (!isStackId(id) || !isCommitSha(sha)) {
        return yield* Effect.fail(
          new StackRejection({
            code: "InvalidGitOutput",
            message: `Git returned an invalid publication record for ${ref}.`,
          }),
        );
      }
      intents.set(id, sha);
    }
    return { prefix, intents };
  });
}

export function readTracking(
  git: GitClient,
  ids: readonly StackId[],
  intents: ReadonlyMap<StackId, CommitSha>,
): SubprocessEffect<ReadonlyMap<StackId, Tracking>> {
  return Effect.forEach(
    ids,
    (id) =>
      git
        .readRef(publishedRef(id))
        .pipe(
          Effect.map((baseline) => [id, { baseline, intent: intents.get(id) ?? null }] as const),
        ),
    { concurrency: 4 },
  ).pipe(Effect.map((entries) => new Map(entries)));
}

export function readRemoteRefs(
  git: GitClient,
  remote: string,
  base: string,
): SubprocessEffect<ReadonlyMap<string, CommitSha>> {
  return Effect.gen(function* () {
    const raw = yield* git.git([
      "ls-remote",
      "--refs",
      "--",
      remote,
      `refs/heads/${base}`,
      "refs/heads/mb-stack/*",
    ]);
    const refs = new Map<string, CommitSha>();
    for (const line of raw.split("\n").filter(Boolean)) {
      const [sha, ref, extra] = line.split("\t");
      if (!isCommitSha(sha) || !ref || extra !== undefined) {
        return yield* Effect.fail(
          new StackRejection({
            code: "RemoteDiverged",
            message: `Git returned an invalid remote ref from ${remote}.`,
          }),
        );
      }
      if (ref.startsWith("refs/heads/")) refs.set(ref.slice("refs/heads/".length), sha);
    }
    return refs;
  });
}

export function requireObject(
  git: GitClient,
  remote: string,
  sha: CommitSha,
  dryRun: boolean,
): SubprocessEffect<void> {
  return Effect.gen(function* () {
    if (yield* git.readRef(sha)) return;
    if (dryRun) {
      yield* Effect.fail(
        new StackRejection({
          code: "TargetUnavailable",
          message: `Git object ${sha} is unavailable locally. Fetch it with Git and retry; this operation does not fetch.`,
        }),
      );
    }
    yield* git.git([
      "fetch",
      "--no-write-fetch-head",
      "--no-tags",
      "--no-prune",
      "--no-recurse-submodules",
      "--no-auto-maintenance",
      "--refmap=",
      "--",
      remote,
      sha,
    ]);
  });
}

export function pushLayers(
  git: GitClient,
  remote: string,
  batch: PublicationBatch,
): SubprocessEffect<void> {
  const pushes = batch.filter((row) => row.push);
  if (!pushes.length) return Effect.void;
  return git
    .git([
      "push",
      "--atomic",
      "--no-follow-tags",
      "--recurse-submodules=no",
      ...pushes.map(
        ({ branch, expected }) => `--force-with-lease=refs/heads/${branch}:${expected ?? ""}`,
      ),
      "--",
      remote,
      ...pushes.map(({ layer, branch }) => `${layer.sha}:refs/heads/${branch}`),
    ])
    .pipe(
      Effect.mapError(
        (cause) =>
          new WriteUnconfirmed({
            code: "PushUnconfirmed",
            message:
              "The atomic leased push did not confirm success. No PR writes were attempted; retry update to rediscover the heads.",
            cause,
          }),
      ),
      Effect.asVoid,
    );
}

const waitForMerge = (message: string): SnapshotMismatch =>
  new SnapshotMismatch({ code: "MergeSnapshotMismatch", message });

function confirmedMerges(
  git: GitClient,
  target: CommitSha,
  snapshot: RemoteSnapshot,
  tracking: ReadonlyMap<StackId, Tracking>,
): SubprocessEffect<readonly CommitSha[]> {
  return Effect.gen(function* () {
    const mergeShas: CommitSha[] = [];
    for (const [id, pull] of snapshot.pulls) {
      if (pull?.state !== "merged") continue;
      const record = tracking.get(id);
      const head = snapshot.heads.get(headBranch(id));
      if (
        (head && head !== pull.head.sha) ||
        (pull.head.sha !== record?.baseline && pull.head.sha !== record?.intent)
      ) {
        return yield* Effect.fail(
          new StackRejection({
            code: record?.baseline ? "RemoteDiverged" : "MissingPublicationBaseline",
            message: `Merged PR #${pull.number} does not match a recorded publication of ${headBranch(id)}.`,
          }),
        );
      }
      if (
        !pull.mergeSha ||
        !(yield* git.readRef(pull.mergeSha)) ||
        !(yield* git.test(["merge-base", "--is-ancestor", pull.mergeSha, target]))
      ) {
        return yield* Effect.fail(
          waitForMerge(`The merge commit for PR #${pull.number} is not confirmed on the target.`),
        );
      }
      mergeShas.push(pull.mergeSha);
    }
    return mergeShas;
  });
}

const ancestry = (
  git: GitClient,
  ancestor: CommitSha,
  descendant: CommitSha,
): SubprocessEffect<boolean> => git.test(["merge-base", "--is-ancestor", ancestor, descendant]);

const allMergedInto = (
  git: GitClient,
  merges: readonly CommitSha[],
  parent: CommitSha,
): SubprocessEffect<boolean> =>
  Effect.forEach(merges, (sha) => ancestry(git, sha, parent)).pipe(
    Effect.map((results) => results.every(Boolean)),
  );

interface CommitEvidence {
  readonly parent: CommitSha | null;
  readonly tree: string;
  readonly metadata: string;
}

function commitEvidence(git: GitClient, sha: CommitSha): SubprocessEffect<CommitEvidence> {
  return git.git(["show", "-s", "--format=%P%x00%T%x00%an%x00%ae%x00%aI%x00%B", sha]).pipe(
    Effect.map((raw) => {
      const [parent = "", tree = "", ...metadata] = raw.split("\0");
      return { parent: isSha1Commit(parent) ? parent : null, tree, metadata: metadata.join("\0") };
    }),
  );
}

function proveReplay(
  git: GitClient,
  pr: PullRequest,
  baseline: CommitSha,
  actual: CommitEvidence & { readonly parent: CommitSha },
  mergeShas: readonly CommitSha[],
): SubprocessEffect<void> {
  return Effect.gen(function* () {
    const old = yield* commitEvidence(git, baseline);
    if (
      old.parent === null ||
      actual.parent === old.parent ||
      actual.metadata !== old.metadata ||
      (yield* allMergedInto(git, mergeShas, old.parent)) ||
      !(yield* matchesReplay(git, old.parent, actual.parent, baseline, actual.tree))
    ) {
      yield* Effect.fail(
        waitForMerge(
          `The remote rewrite of PR #${pr.number} is not explained by a clean replay of its last publication.`,
        ),
      );
    }
  });
}

export interface MergeEvidence {
  readonly mergeShas: readonly CommitSha[];
  readonly rewrites: ReadonlySet<StackId>;
}

export function verifyMergedHistory(
  git: GitClient,
  remote: string,
  target: CommitSha,
  dryRun: boolean,
  snapshot: RemoteSnapshot,
  tracking: ReadonlyMap<StackId, Tracking>,
): SubprocessEffect<MergeEvidence> {
  return Effect.gen(function* () {
    const mergeShas = yield* confirmedMerges(git, target, snapshot, tracking);
    const rewrites = new Set<StackId>();
    if (!mergeShas.length) return { mergeShas, rewrites };
    const open = snapshot.stacks.flatMap(({ members }) =>
      members.filter(({ state }) => state === "open"),
    );
    let previous: CommitSha | null = null;
    for (const pr of open) {
      const id = pr.head.branch.slice("mb-stack/".length);
      if (!isStackId(id) || pr.head.branch !== headBranch(id)) break;
      const record = tracking.get(id);
      // The planner reports missing layers/baselines rather than adopting an
      // unknown layer based on a plausible-looking rebase.
      const baseline = record?.baseline ?? null;
      if (!baseline && pr.head.sha !== record?.intent) break;
      yield* requireObject(git, remote, pr.head.sha, dryRun);
      const actual = yield* commitEvidence(git, pr.head.sha);
      const { parent } = actual;
      if (
        parent === null ||
        (previous
          ? parent !== previous
          : !(yield* ancestry(git, parent, target)) ||
            !(yield* allMergedInto(git, mergeShas, parent)))
      ) {
        return yield* Effect.fail(
          waitForMerge(
            `GitHub has not confirmed a replay of PR #${pr.number} onto the merged target.`,
          ),
        );
      }
      previous = pr.head.sha;
      if (!baseline || pr.head.sha === baseline || pr.head.sha === record?.intent) continue;
      yield* proveReplay(git, pr, baseline, { ...actual, parent }, mergeShas);
      rewrites.add(id);
    }
    return { mergeShas, rewrites };
  });
}

function matchesReplay(
  git: GitClient,
  oldParent: CommitSha,
  parent: CommitSha,
  old: CommitSha,
  tree: string,
): SubprocessEffect<boolean> {
  return Effect.gen(function* () {
    const objects = (yield* git.git([
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
    ])).trimEnd();
    // merge-tree writes objects even when the caller is only checking a preview.
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "mb-stack-objects-"))),
      (temporary) =>
        git
          .git(["merge-tree", "--write-tree", `--merge-base=${oldParent}`, parent, old], {
            env: {
              GIT_OBJECT_DIRECTORY: temporary,
              GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects),
            },
          })
          .pipe(
            Effect.map((stdout) => stdout.trim() === tree),
            Effect.orElseSucceed(() => false),
          ),
      (temporary) =>
        Effect.sync(() => {
          rmSync(temporary, { recursive: true, force: true });
        }),
    );
  });
}
