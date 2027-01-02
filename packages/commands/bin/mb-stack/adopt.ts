import { Effect } from "effect";

import { logEvent } from "../../lib/execution-log.ts";
import { readDestination } from "./destination.ts";
import type { TargetOptions } from "./destination.ts";
import { StackRejection } from "./errors.ts";
import { currentBranch, inspectHistory, publishedRef, updateRefs } from "./git.ts";
import type { RefEdit } from "./git.ts";
import type { SubprocessEffect } from "./process.ts";
import { readTracking, requireObject, verifyMergedHistory } from "./publication-git.ts";
import { planPublication, requireLinked } from "./reconcile.ts";
import type { Tracking } from "./reconcile.ts";
import { publicationIds, readPublicationSnapshot, retryObservation } from "./snapshot.ts";
import { headBranch } from "./stack.ts";
import type { CommitSha, LocalLayer, PullRequest } from "./stack.ts";

export interface Adoption {
  readonly repository: string;
  readonly base: string;
  readonly dryRun: boolean;
  readonly layers: readonly {
    readonly layer: LocalLayer;
    readonly pull: PullRequest;
    readonly needsTracking: boolean;
  }[];
  readonly changed: boolean;
}

function exactPublication(
  sha: CommitSha,
  pull: PullRequest | null | undefined,
  head: CommitSha | undefined,
  saved: Tracking | undefined,
): pull is PullRequest {
  return Boolean(
    pull &&
    pull.state !== "closed" &&
    pull.head.sha === sha &&
    (pull.state === "open" ? head === sha : head === undefined || head === sha) &&
    (!saved?.baseline || saved.baseline === sha) &&
    (!saved?.intent || saved.intent === sha),
  );
}

export function runAdopt(
  cwd: string,
  options: TargetOptions & { readonly dryRun: boolean },
): SubprocessEffect<Adoption> {
  return Effect.gen(function* () {
    const destination = yield* readDestination(cwd, options);
    const { git, localBranch, repo, base, target, prefix, intents } = destination;
    yield* requireObject(git, options.remote, target, true);
    const history = yield* inspectHistory(git, target);
    const ids = publicationIds(history.layers, intents);
    const snapshot = yield* readPublicationSnapshot(destination, ids).pipe(
      Effect.retry(retryObservation),
    );
    const tracking = new Map(yield* readTracking(git, ids, intents));
    const adopted = [];
    const edits: RefEdit[] = [];
    for (const layer of history.layers) {
      const { id, sha, number } = layer;
      if (!id) continue;
      const pull = snapshot.pulls.get(id);
      const head = snapshot.heads.get(headBranch(id));
      if (!pull && !head) continue;
      const saved = tracking.get(id);
      if (!exactPublication(sha, pull, head, saved)) {
        return yield* Effect.fail(
          new StackRejection({
            code: "AdoptionMismatch",
            message: `Layer ${number} (${headBranch(id)}) does not exactly match a published PR and any existing records. Start from the published tip before adopting; no refs were changed.`,
          }),
        );
      }
      const needsBaseline = saved?.baseline !== sha;
      const needsIntent = saved?.intent !== sha;
      if (needsBaseline) edits.push({ ref: publishedRef(id), next: sha, previous: null });
      if (needsIntent) edits.push({ ref: `${prefix}${id}`, next: sha, previous: null });
      tracking.set(id, { baseline: sha, intent: sha });
      adopted.push({ layer, pull, needsTracking: needsBaseline || needsIntent });
    }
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
    if (!adopted.length)
      return yield* Effect.fail(
        new StackRejection({
          code: "NothingToAdopt",
          message: "No local layers match existing mb-stack publications.",
        }),
      );
    yield* verifyMergedHistory(git, options.remote, target, true, snapshot, tracking);
    if (!options.dryRun && edits.length) {
      if ((yield* currentBranch(git)) !== localBranch) {
        return yield* Effect.fail(
          new StackRejection({
            code: "LocalHeadMoved",
            message: "The checked-out branch changed during adoption; retry.",
          }),
        );
      }
      const head = history.layers.at(-1)?.sha ?? history.mergeBase;
      yield* updateRefs(git, edits, [{ ref: localBranch, sha: head }]);
    }
    yield* logEvent("adoption_finished", {
      cwd,
      ...options,
      repo,
      base,
      adopted: adopted.map(({ layer, pull }) => ({
        layer: layer.number,
        pullRequest: pull.number,
        sha: layer.sha,
      })),
    });
    return {
      repository: repo,
      base,
      dryRun: options.dryRun,
      layers: adopted,
      changed: !options.dryRun && edits.length > 0,
    };
  });
}
