import { Schema } from "effect";

export const StackIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]*$/u),
).pipe(Schema.brand("StackId"));
export type StackId = typeof StackIdSchema.Type;

const CommitShaSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
).pipe(Schema.brand("CommitSha"));
export type CommitSha = typeof CommitShaSchema.Type;
export const Sha1CommitSchema = CommitShaSchema.check(Schema.isBetweenLength(40, 40));

export type StackHeadBranch = `mb-stack/${string}`;

export const isStackId = Schema.is(StackIdSchema);
export const isCommitSha = Schema.is(CommitShaSchema);
export const headBranch = (id: StackId): StackHeadBranch => `mb-stack/${id}`;

export interface LocalLayer {
  readonly number: number;
  readonly sha: CommitSha;
  readonly shortSha: string;
  readonly subject: string;
  readonly id: StackId | null;
  readonly wip: "wip" | "above-wip" | null;
}

export interface PullRequest {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly head: { readonly branch: string; readonly sha: CommitSha };
  readonly base: string;
  readonly state: "open" | "closed" | "merged";
  readonly draft: boolean;
  readonly stackNumber: number | null;
  readonly mergeSha?: CommitSha | null;
}

export interface PullSignals {
  readonly sha: CommitSha;
  readonly ci: "passed" | "failed" | "pending" | "none" | "unknown";
  readonly review: "approved" | "changes-requested" | "pending" | "none" | "unknown";
  readonly merge: string;
  readonly queued: boolean;
  readonly conflicts: boolean | null;
}

export interface NativeStack {
  readonly number: number;
  readonly base: string;
  readonly open: boolean;
  readonly members: readonly PullRequest[];
}

export interface RemoteSnapshot {
  readonly heads: ReadonlyMap<string, CommitSha>;
  readonly pulls: ReadonlyMap<StackId, PullRequest | null>;
  readonly stacks: readonly NativeStack[];
  readonly signals: ReadonlyMap<number, PullSignals | null>;
}
