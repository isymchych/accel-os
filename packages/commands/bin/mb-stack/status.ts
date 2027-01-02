import { assertNever } from "@accel-os/shared/guards";
import { Effect } from "effect";

import { logEvent } from "../../lib/execution-log.ts";
import { resolveComparisonTarget } from "./destination.ts";
import type { ComparisonTarget } from "./destination.ts";
import { createGitClient, inspectHistory, publishedRef } from "./git.ts";
import { createGitHubClient } from "./github.ts";
import type { GitHubQueries } from "./github.ts";
import { clean, formatRows, formatShortSha, formatTitle, pullUrl } from "./output.ts";
import type { RowState } from "./output.ts";
import type { SubprocessEffect } from "./process.ts";
import { readGitHubSnapshot } from "./snapshot.ts";
import { headBranch } from "./stack.ts";
import type {
  CommitSha,
  LocalLayer,
  NativeStack,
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
  readonly stacks: readonly NativeStack[];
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
      stacks: snapshot?.stacks ?? [],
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

function formatDetailLayer(layer: StatusLayer, shaWidth: number, color: boolean): string {
  const { shortSha } = layer;
  const pr = layer.pullRequest;
  const signals = layer.signals;
  const unknownSignal = pr?.state === "open" ? "unknown" : "-";
  const wip = layer.wip === "wip" ? " [WIP]" : layer.wip === "above-wip" ? " [above WIP]" : "";
  const columns = [
    String(layer.number).padEnd(5),
    (signals?.ci ?? unknownSignal).padEnd(8),
    (signals?.review ?? unknownSignal).padEnd(18),
    clean(formatMerge(layer)).padEnd(14),
    layer.publication.padEnd(14),
    "",
  ].join(" ");
  const commit = formatShortSha(shortSha, shaWidth, color);
  const titleColumn = columns.length + Math.max(shortSha.length, shaWidth) + 1;
  return `${columns}${commit} ${formatTitle(layer.subject + wip, pullUrl(pr), titleColumn)}`;
}

function layerSummary({ wip, publication, pullRequest: pr, signals }: StatusLayer): RowState {
  if (publication === "inconsistent") return { style: "blocked", label: "Inconsistent" };
  if (wip === "wip") return { style: "inactive", label: "WIP" };
  if (wip === "above-wip") return { style: "inactive", label: "Above WIP" };
  if (pr?.state === "merged") return { style: "passed", label: "Merged" };
  if (pr?.state === "closed") return { style: "inactive", label: "Closed" };
  if (publication === "modified") return { style: "pending", label: "Local changes" };
  if (publication === "branch-only") return { style: "inactive", label: "Branch only" };
  if (publication === "not-checked") return { style: "inactive", label: "Not checked" };
  if (!pr) return { style: "inactive", label: "Unpublished" };
  return openPullSummary(pr, signals);
}

function openPullSummary(pr: PullRequest, signals: PullSignals | null): RowState {
  if (signals?.queued) return { style: "pending", label: "Queued" };
  if (pr.draft) return { style: "inactive", label: "Draft" };
  if (signals?.conflicts) return { style: "blocked", label: "Conflicts" };
  if (!signals) return { style: "pending", label: "Checks unknown" };
  if (signals.ci === "failed") return { style: "blocked", label: "CI failed" };
  if (signals.review === "changes-requested")
    return { style: "blocked", label: "Changes requested" };
  if (signals.ci === "pending") return { style: "pending", label: "CI pending" };
  if (signals.review === "pending") return { style: "pending", label: "Review pending" };
  if (signals.ci === "unknown") return { style: "pending", label: "CI unknown" };
  if (signals.review === "unknown") return { style: "pending", label: "Review unknown" };
  if (signals.merge !== "clean" && signals.merge !== "has_hooks")
    return { style: "pending", label: clean(`Merge ${signals.merge}`) };
  return signals.ci === "passed"
    ? { style: "passed", label: "Checks passed" }
    : { style: "unchanged", label: "Published" };
}

export function formatStatus(status: Status, detail: boolean, color: boolean): string {
  const { target } = status;
  const header = clean(`${status.branch ?? "(detached HEAD)"} → ${target.remote}/${target.branch}`);
  const stackLabels = status.stacks.map(
    (stack) =>
      `stack #${stack.number}${stack.open ? "" : " (closed)"}${stack.base === target.branch ? "" : clean(` → ${stack.base}`)}`,
  );
  const lines = [detail ? header : [header, ...stackLabels].join(" · ")];
  if (target.sha === null) lines.push("Local only; target comparison uses a cached Git ref.");
  if (target.comparisonStale) {
    lines.push(
      "The GitHub target commit is not available locally. Comparing against the cached ref; fetch to check for a rebase.",
    );
  } else if (status.needsRebase) {
    lines.push("The local stack is not based on the target tip; it needs rebasing.");
  }
  if (detail) {
    for (const stack of status.stacks) {
      const members = stack.members.map((pull) => pullUrl(pull) ?? "(PR URL unavailable)");
      lines.push(
        `Stack #${stack.number} → ${clean(stack.base)}${stack.open ? "" : " (closed)"}: ${members.join(", ")}`,
      );
    }
  }
  if (status.layers.length === 0) {
    lines.push("No local layers.");
  } else {
    lines.push("");
    if (detail) {
      const shaWidth = Math.max(
        "COMMIT".length,
        ...status.layers.map(({ shortSha }) => shortSha.length),
      );
      lines.push(
        `LAYER  CI       REVIEW             MERGE          PUBLICATION    ${"COMMIT".padEnd(shaWidth)} SUBJECT / PR URL`,
        ...status.layers.map((layer) => formatDetailLayer(layer, shaWidth, color)),
      );
    } else {
      lines.push(
        ...formatRows(
          status.layers.map((layer) => ({
            state: layerSummary(layer),
            shortSha: layer.shortSha,
            subject: layer.subject,
            url: pullUrl(layer.pullRequest),
          })),
          color,
        ),
      );
    }
  }
  const missingLayers = detail
    ? status.missingLayers
    : status.missingLayers.filter((pr) => pr.state !== "merged");
  if (missingLayers.length > 0) {
    lines.push("", "Native stack members without a local commit:");
    for (const pr of missingLayers) {
      const prefix = `  (${pr.state}) `;
      lines.push(prefix + formatTitle(pr.title, pullUrl(pr), prefix.length));
    }
  }
  for (const issue of status.issues)
    lines.push(`Warning: ${clean(statusIssueMessage(issue, pullUrl))}`);
  return lines.join("\n");
}

type StatusIssue =
  | { readonly kind: "checks-changed"; readonly pull: PullRequest }
  | { readonly kind: "head-mismatch"; readonly pull: PullRequest }
  | { readonly kind: "unstacked"; readonly pull: PullRequest }
  | { readonly kind: "unstacked-wrong-base"; readonly pull: PullRequest; readonly base: string }
  | { readonly kind: "multiple-stacks" }
  | { readonly kind: "wrong-stack-base"; readonly stack: NativeStack; readonly base: string }
  | { readonly kind: "wrong-stack-order"; readonly stack: NativeStack }
  | { readonly kind: "missing-layer"; readonly pull: PullRequest }
  | {
      readonly kind: "wrong-member-base";
      readonly stack: NativeStack;
      readonly pull: PullRequest;
      readonly expected: string;
    }
  | { readonly kind: "membership-mismatch" | "baseline-mismatch"; readonly branch: string };

export function statusIssueMessage(
  issue: StatusIssue,
  urlFor?: (pull: PullRequest) => string | null,
): string {
  const pr = (pull: PullRequest): string => `PR ${urlFor?.(pull) ?? `#${pull.number}`}`;
  switch (issue.kind) {
    case "checks-changed":
      return `${pr(issue.pull)} changed while reading checks and reviews; retry status.`;
    case "head-mismatch":
      return `${pr(issue.pull)} does not match remote head ${issue.pull.head.branch}; retry status.`;
    case "unstacked":
      return `${pr(issue.pull)} targets the previous layer but is not in a native stack.`;
    case "unstacked-wrong-base":
      return `${pr(issue.pull)} targets ${issue.pull.base}, not ${issue.base}, and has no native stack.`;
    case "multiple-stacks":
      return "Local commits match more than one native GitHub stack.";
    case "wrong-stack-base":
      return `Stack #${issue.stack.number} targets ${issue.stack.base}, not ${issue.base}.`;
    case "wrong-stack-order":
      return `Stack #${issue.stack.number} has a different layer order on GitHub.`;
    case "missing-layer":
      return `${pr(issue.pull)} (${issue.pull.head.branch}) has no local layer.`;
    case "wrong-member-base":
      return `In stack #${issue.stack.number}, ${pr(issue.pull)} targets ${issue.pull.base}, expected ${issue.expected}.`;
    case "membership-mismatch":
      return `Pull request lookup and native stack membership for ${issue.branch} disagree; retry status.`;
    case "baseline-mismatch":
      return `${issue.branch} differs from the last confirmed publication.`;
    default:
      return assertNever(issue);
  }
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
    issues.push({ kind: "checks-changed", pull: pr });
  }
  if (remoteSha !== pr.head.sha) {
    issues.push({ kind: "head-mismatch", pull: pr });
    return false;
  }
  if (pr.stackNumber === null && pr.base !== base) {
    issues.push(
      previousId && pr.base === headBranch(previousId)
        ? { kind: "unstacked", pull: pr }
        : { kind: "unstacked-wrong-base", pull: pr, base },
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
  const missingLayers: PullRequest[] = [];
  const byBranch = new Map<string, LocalLayer>(
    layers.flatMap((layer) => (layer.id ? [[headBranch(layer.id), layer] as const] : [])),
  );
  const membersByBranch = new Map<string, PullRequest>();
  if (remote && remote.stacks.length > 1) {
    issues.push({ kind: "multiple-stacks" });
  }
  for (const stack of remote?.stacks ?? []) {
    if (stack.base !== base) {
      issues.push({ kind: "wrong-stack-base", stack, base });
    }
    let lastLocalNumber = 0;
    let expectedBase = stack.base;
    for (const member of stack.members) {
      membersByBranch.set(member.head.branch, member);
      const layer = byBranch.get(member.head.branch);
      if (layer) {
        if (layer.number <= lastLocalNumber) {
          issues.push({ kind: "wrong-stack-order", stack });
        }
        lastLocalNumber = layer.number;
      } else {
        missingLayers.push(member);
        if (member.state !== "merged") {
          issues.push({ kind: "missing-layer", pull: member });
        }
      }
      if (member.state === "open") {
        if (member.base !== expectedBase) {
          issues.push({
            kind: "wrong-member-base",
            stack,
            pull: member,
            expected: expectedBase,
          });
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
      issues.push({ kind: "membership-mismatch", branch });
    }
    const inconsistent =
      membershipMismatch ||
      (pullRequest?.state === "open" &&
        !inspectOpenPull(pullRequest, remoteSha, signals, base, layers[index - 1]?.id, issues));
    if (baselineMismatch(remote, publishedSha, remoteSha, pullRequest)) {
      issues.push({ kind: "baseline-mismatch", branch });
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
