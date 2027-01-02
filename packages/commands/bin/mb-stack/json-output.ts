import type { Adoption } from "./adopt.ts";
import type { MergeResult } from "./merge.ts";
import type { PlannedLayer } from "./reconcile.ts";
import type { CommitSha, LocalLayer } from "./stack.ts";
import { statusIssueMessage } from "./status.ts";
import type { StackStatus, Status, StatusLayer } from "./status.ts";
import type { UpdateResult } from "./update.ts";

const issueTags = {
  "checks-changed": "RemoteSnapshotMismatch",
  "head-mismatch": "RemoteSnapshotMismatch",
  unstacked: "UnstackedPullRequest",
  "unstacked-wrong-base": "StackTopologyMismatch",
  "multiple-stacks": "StackTopologyMismatch",
  "wrong-stack-base": "StackTopologyMismatch",
  "wrong-stack-order": "StackTopologyMismatch",
  "missing-layer": "PublishedCommitMissing",
  "wrong-member-base": "StackTopologyMismatch",
  "membership-mismatch": "RemoteSnapshotMismatch",
  "baseline-mismatch": "PublicationBaselineMismatch",
} as const satisfies Record<StackStatus["issues"][number]["kind"], string>;

interface IssueJson {
  readonly tag: (typeof issueTags)[keyof typeof issueTags];
  readonly message: string;
}

interface StackStatusJson {
  readonly layers: readonly Omit<StatusLayer, "shortSha">[];
  readonly missingLayers: StackStatus["missingLayers"];
  readonly issues: readonly IssueJson[];
}

type StatusJson = Omit<Status, keyof StackStatus | "stacks"> &
  StackStatusJson & {
    readonly stacks: readonly {
      readonly number: number;
      readonly base: string;
      readonly open: boolean;
      readonly pullRequests: readonly number[];
    }[];
  };

type LayerPlanJson = Pick<PlannedLayer, "branch" | "expected" | "action" | "push"> &
  Pick<LocalLayer, "number" | "subject" | "id" | "wip"> & {
    readonly createPull: boolean;
    readonly pullRequest: number | null;
  };

type UpdateJson = Pick<UpdateResult, "target" | "completed"> & {
  readonly plan: Pick<UpdateResult["plan"], "rebase" | "assignIds" | "stackAction"> & {
    readonly merged: readonly Pick<LocalLayer, "number" | "id" | "subject">[];
    readonly stackNumber: number | null;
    readonly layers: readonly LayerPlanJson[];
  };
} & ({ readonly dryRun: true } | { readonly dryRun: false; readonly status: StackStatusJson });

type MergeJson = Pick<
  MergeResult,
  "eligible" | "repository" | "base" | "stackNumber" | "requestedCount"
> & {
  readonly layers: readonly {
    readonly layer: number;
    readonly subject: string;
    readonly pullRequest: number;
    readonly sha: CommitSha;
  }[];
  readonly blocker: {
    readonly layer: number;
    readonly pullRequest: number | null;
    readonly reason: string;
  } | null;
} & (
    | { readonly outcome: "preview" }
    | {
        readonly outcome: "pending" | "queued" | "merged";
        readonly requestId: string | null;
        readonly mergeSha: CommitSha | null;
        readonly message: string;
      }
  );

type AdoptJson = Omit<Adoption, "layers"> & {
  readonly layers: readonly {
    readonly layer: number;
    readonly pullRequest: number;
    readonly sha: CommitSha;
  }[];
};

export function statusIssuesJson(issues: StackStatus["issues"]): readonly IssueJson[] {
  return issues.map((issue) => ({
    tag: issueTags[issue.kind],
    message: statusIssueMessage(issue),
  }));
}

function stackStatusJson({ layers, missingLayers, issues }: StackStatus): StackStatusJson {
  return {
    layers: layers.map(
      ({
        number,
        sha,
        subject,
        id,
        wip,
        branch,
        remoteSha,
        publishedSha,
        publication,
        pullRequest,
        signals,
      }) => ({
        number,
        sha,
        subject,
        id,
        wip,
        branch,
        remoteSha,
        publishedSha,
        publication,
        pullRequest,
        signals,
      }),
    ),
    missingLayers,
    issues: statusIssuesJson(issues),
  };
}

export function statusJson({
  branch,
  repository,
  target,
  mergeBase,
  needsRebase,
  stacks,
  ...status
}: Status): StatusJson {
  return {
    branch,
    repository,
    target,
    mergeBase,
    needsRebase,
    stacks: stacks.map(({ number, base, open, members }) => ({
      number,
      base,
      open,
      pullRequests: members.map((member) => member.number),
    })),
    ...stackStatusJson(status),
  };
}

export function updateJson(result: UpdateResult): UpdateJson {
  const { dryRun, target, plan, completed } = result;
  const summary = {
    target,
    plan: {
      rebase: plan.rebase,
      assignIds: plan.assignIds,
      merged: plan.merged.map(({ number, id, subject }) => ({ number, id, subject })),
      stackAction: plan.stackAction,
      stackNumber: plan.stack?.number ?? null,
      layers: plan.rows.map(
        ({ layer: { number, subject, id, wip }, branch, expected, action, push, pull }) => ({
          number,
          subject,
          id,
          branch,
          expected,
          action,
          push,
          createPull: action !== "skip" && pull === null,
          pullRequest: pull?.number ?? null,
          wip,
        }),
      ),
    },
    completed,
  };
  return dryRun
    ? { dryRun, ...summary }
    : { dryRun, ...summary, status: stackStatusJson(result.status) };
}

export function mergeJson(result: MergeResult): MergeJson {
  const { eligible, layers, blocker, repository, base, stackNumber, requestedCount, outcome } =
    result;
  const summary = {
    eligible,
    layers: layers.map(({ layer, pull }) => ({
      layer: layer.number,
      subject: layer.subject,
      pullRequest: pull.number,
      sha: pull.head.sha,
    })),
    blocker: blocker && {
      layer: blocker.layer.number,
      pullRequest: blocker.pull?.number ?? null,
      reason: blocker.reason,
    },
    repository,
    base,
    stackNumber,
    requestedCount,
  };
  return outcome === "preview"
    ? { ...summary, outcome }
    : {
        ...summary,
        outcome,
        requestId: result.requestId,
        mergeSha: outcome === "merged" ? result.mergeSha : null,
        message: result.message,
      };
}

export function adoptJson({ repository, base, dryRun, layers, changed }: Adoption): AdoptJson {
  return {
    repository,
    base,
    dryRun,
    layers: layers.map(({ layer, pull }) => ({
      layer: layer.number,
      pullRequest: pull.number,
      sha: layer.sha,
    })),
    changed,
  };
}
