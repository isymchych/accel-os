import { Effect } from "effect";

import { logEvent } from "../../lib/execution-log.ts";
import { resolveComparisonTarget } from "./destination.ts";
import type { ComparisonTarget } from "./destination.ts";
import { createGitClient, inspectHistory, publishedRef } from "./git.ts";
import { createGitHubClient } from "./github.ts";
import type { GitHubQueries } from "./github.ts";
import type { SubprocessEffect } from "./process.ts";
import { readGitHubSnapshot } from "./snapshot.ts";
import { headBranch } from "./stack.ts";
import type {
  CommitSha,
  LocalLayer,
  PullRequest,
  PullSignals,
  RemoteSnapshot,
  StackId,
} from "./stack.ts";

export interface StatusOptions {
  readonly local: boolean;
  readonly base: string | null;
  readonly remote: string;
}

export interface Status extends StackStatus {
  readonly branch: string | null;
  readonly repository: string | null;
  readonly target: ComparisonTarget;
  readonly mergeBase: CommitSha;
  readonly needsRebase: boolean | null;
  readonly stacks: readonly {
    readonly number: number;
    readonly base: string;
    readonly open: boolean;
    readonly pullRequests: readonly number[];
  }[];
}

export function readStatus(cwd: string, options: StatusOptions): SubprocessEffect<Status> {
  return Effect.gen(function* () {
    const git = createGitClient(cwd);
    const branch = (yield* git.symbolicRef("HEAD"))?.replace(/^refs\/heads\//u, "") ?? null;
    const github: GitHubQueries | null = options.local
      ? null
      : yield* createGitHubClient(
          cwd,
          (yield* git.git(["remote", "get-url", "--", options.remote])).trim(),
        );
    const repo = github ? yield* github.repository : null;
    const target = yield* resolveComparisonTarget(git, options, github, repo?.default_branch);
    yield* logEvent("target_resolved", { cwd, branch, target });
    const history = yield* inspectHistory(git, target.comparisonSha);
    const ids = history.layers.flatMap(({ id }) => (id === null ? [] : [id]));
    const baselines = new Map(
      yield* Effect.forEach(
        ids,
        (id) => git.readRef(publishedRef(id)).pipe(Effect.map((sha) => [id, sha] as const)),
        { concurrency: 4 },
      ),
    );
    const snapshot = github && repo ? yield* readGitHubSnapshot(github, repo.full_name, ids) : null;
    return {
      branch,
      repository: repo?.full_name ?? null,
      target,
      mergeBase: history.mergeBase,
      needsRebase: target.comparisonStale ? null : history.needsRebase,
      stacks: (snapshot?.stacks ?? []).map(({ number, base, open, members }) => ({
        number,
        base,
        open,
        pullRequests: members.map((member) => member.number),
      })),
      ...correlate(history.layers, target.branch, baselines, snapshot),
    };
  });
}

function formatMerge({ pullRequest: pr, signals }: StatusLayer): string {
  if (pr?.state !== "open") return pr?.state ?? "-";
  if (signals?.queued) return "queued";
  if (signals?.conflicts) return "conflicts";
  if (pr.draft) return "draft";
  return signals?.merge ?? "unknown";
}

function formatLayer(layer: StatusLayer): string {
  const pr = layer.pullRequest;
  const signals = layer.signals;
  const unknownSignal = pr?.state === "open" ? "unknown" : "-";
  const wip = layer.wip === "wip" ? " [WIP]" : layer.wip === "above-wip" ? " [above WIP]" : "";
  return [
    String(layer.number).padEnd(5),
    (pr ? `#${pr.number}` : "-").padEnd(7),
    (signals?.ci ?? unknownSignal).padEnd(8),
    (signals?.review ?? unknownSignal).padEnd(18),
    formatMerge(layer).padEnd(14),
    layer.publication.padEnd(14),
    layer.subject + wip,
  ].join(" ");
}

export function formatStatus(status: Status): string {
  const { target } = status;
  const lines = [`${status.branch ?? "(detached HEAD)"} -> ${target.remote}/${target.branch}`];
  if (target.sha === null) lines.push("Local only; target comparison uses a cached Git ref.");
  if (target.comparisonStale) {
    lines.push(
      "The GitHub target commit is not available locally. Comparing against the cached ref; fetch to check for a rebase.",
    );
  } else if (status.needsRebase) {
    lines.push("The local stack is not based on the target tip; it needs rebasing.");
  }
  for (const stack of status.stacks) {
    lines.push(
      `Stack #${stack.number} -> ${stack.base}${stack.open ? "" : " (closed)"}: ${stack.pullRequests.map((number) => `#${number}`).join(", ")}`,
    );
  }
  if (status.layers.length === 0) {
    lines.push("No local layers.");
  } else {
    lines.push(
      "",
      "LAYER  PR      CI       REVIEW             MERGE          PUBLICATION    SUBJECT",
      ...status.layers.map(formatLayer),
    );
  }
  if (status.missingLayers.length > 0) {
    lines.push("", "Native stack members without a local commit:");
    for (const pr of status.missingLayers) lines.push(`  #${pr.number} (${pr.state}) ${pr.title}`);
  }
  for (const issue of status.issues) lines.push(`Warning: ${issue.message}`);
  return lines.map((line) => line.replace(/\p{Cc}/gu, "?")).join("\n");
}

interface StatusIssue {
  readonly tag: string;
  readonly message: string;
}

type Publication =
  | "not-checked"
  | "inconsistent"
  | "published"
  | "modified"
  | "branch-only"
  | "unpublished";

export interface StatusLayer extends LocalLayer {
  readonly branch: string | null;
  readonly remoteSha: CommitSha | null;
  readonly publishedSha: CommitSha | null;
  readonly publication: Publication;
  readonly pullRequest: PullRequest | null;
  readonly signals: PullSignals | null;
}

export interface StackStatus {
  readonly layers: readonly StatusLayer[];
  readonly missingLayers: readonly PullRequest[];
  readonly issues: readonly StatusIssue[];
}

function disagreesWithMembership(
  pull: PullRequest | null,
  member: PullRequest | undefined,
): boolean {
  if (!member) return Boolean(pull?.stackNumber);
  return (
    !pull ||
    member.number !== pull.number ||
    member.stackNumber !== pull.stackNumber ||
    member.head.sha !== pull.head.sha ||
    member.state !== pull.state ||
    member.base !== pull.base
  );
}

function publicationState(
  remote: RemoteSnapshot | null,
  inconsistent: boolean,
  pull: PullRequest | null,
  localSha: CommitSha,
  remoteSha: CommitSha | null,
): Publication {
  if (!remote) return "not-checked";
  if (inconsistent) return "inconsistent";
  if (pull) return pull.head.sha === localSha ? "published" : "modified";
  return remoteSha ? "branch-only" : "unpublished";
}

function baselineMismatch(
  remote: RemoteSnapshot | null,
  publishedSha: CommitSha | null,
  remoteSha: CommitSha | null,
  pr: PullRequest | null,
): boolean {
  // A merged PR's branch can be deleted. Status reports discrepancies without diagnosing divergence.
  return (
    remote !== null && publishedSha !== null && remoteSha !== publishedSha && pr?.state !== "merged"
  );
}

function inspectOpenPull(
  pr: PullRequest,
  remoteSha: CommitSha | null,
  signals: PullSignals | null | undefined,
  base: string,
  previousId: StackId | null | undefined,
  issues: StatusIssue[],
): boolean {
  if (signals === null) {
    issues.push({
      tag: "RemoteSnapshotMismatch",
      message: `PR #${pr.number} changed while reading checks and reviews; retry status.`,
    });
  }
  if (remoteSha !== pr.head.sha) {
    issues.push({
      tag: "RemoteSnapshotMismatch",
      message: `PR #${pr.number} does not match remote head ${pr.head.branch}; retry status.`,
    });
    return false;
  }
  if (pr.stackNumber === null && pr.base !== base) {
    issues.push(
      previousId && pr.base === headBranch(previousId)
        ? {
            tag: "UnstackedPullRequest",
            message: `PR #${pr.number} targets the previous layer but is not in a native stack.`,
          }
        : {
            tag: "StackTopologyMismatch",
            message: `PR #${pr.number} targets ${pr.base}, not ${base}, and has no native stack.`,
          },
    );
  }
  return true;
}

export function correlate(
  layers: readonly LocalLayer[],
  base: string,
  baselines: ReadonlyMap<StackId, CommitSha | null>,
  remote: RemoteSnapshot | null,
): StackStatus {
  const issues: StatusIssue[] = [];
  const issue = (tag: string, message: string): void => {
    issues.push({ tag, message });
  };
  const missingLayers: PullRequest[] = [];
  const byBranch = new Map<string, LocalLayer>(
    layers.flatMap((layer) => (layer.id ? [[headBranch(layer.id), layer] as const] : [])),
  );
  const membersByBranch = new Map<string, PullRequest>();
  if (remote && remote.stacks.length > 1) {
    issue("StackTopologyMismatch", "Local commits match more than one native GitHub stack.");
  }
  for (const stack of remote?.stacks ?? []) {
    if (stack.base !== base) {
      issue("StackTopologyMismatch", `Stack #${stack.number} targets ${stack.base}, not ${base}.`);
    }
    let lastLocalNumber = 0;
    let expectedBase = stack.base;
    for (const member of stack.members) {
      membersByBranch.set(member.head.branch, member);
      const layer = byBranch.get(member.head.branch);
      if (layer) {
        if (layer.number <= lastLocalNumber) {
          issue(
            "StackTopologyMismatch",
            `Stack #${stack.number} has a different layer order on GitHub.`,
          );
        }
        lastLocalNumber = layer.number;
      } else {
        missingLayers.push(member);
        if (member.state !== "merged") {
          issue(
            "PublishedCommitMissing",
            `PR #${member.number} (${member.head.branch}) has no local layer.`,
          );
        }
      }
      if (member.state === "open") {
        if (member.base !== expectedBase) {
          issue(
            "StackTopologyMismatch",
            `In stack #${stack.number}, PR #${member.number} targets ${member.base}, expected ${expectedBase}.`,
          );
        }
        expectedBase = member.head.branch;
      }
    }
  }
  const rows = layers.map((layer, index) => {
    if (layer.id === null)
      return {
        ...layer,
        branch: null,
        remoteSha: null,
        publishedSha: null,
        pullRequest: null,
        signals: null,
        publication: publicationState(remote, false, null, layer.sha, null),
      };
    const branch = headBranch(layer.id);
    const remoteSha = remote?.heads.get(branch) ?? null;
    const publishedSha = baselines.get(layer.id) ?? null;
    const pull = remote?.pulls.get(layer.id) ?? null;
    const member = membersByBranch.get(branch);
    const pullRequest = pull ?? member ?? null;
    const signals = pullRequest ? remote?.signals.get(pullRequest.number) : undefined;
    const membershipMismatch = disagreesWithMembership(pull, member);
    if (membershipMismatch) {
      issue(
        "RemoteSnapshotMismatch",
        `Pull request lookup and native stack membership for ${branch} disagree; retry status.`,
      );
    }
    const inconsistent =
      membershipMismatch ||
      (pullRequest?.state === "open" &&
        !inspectOpenPull(pullRequest, remoteSha, signals, base, layers[index - 1]?.id, issues));
    if (baselineMismatch(remote, publishedSha, remoteSha, pullRequest)) {
      issue(
        "PublicationBaselineMismatch",
        `${branch} differs from the last confirmed publication.`,
      );
    }
    return {
      ...layer,
      branch,
      remoteSha,
      publishedSha,
      publication: publicationState(remote, inconsistent, pullRequest, layer.sha, remoteSha),
      pullRequest,
      signals: inconsistent ? null : (signals ?? null),
    };
  });
  return { layers: rows.reverse(), missingLayers, issues };
}
