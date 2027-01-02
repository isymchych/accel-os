import { Data } from "effect";

export type RejectionCode =
  | "AdoptionMismatch"
  | "AmbiguousPullRequest"
  | "DetachedHead"
  | "DirtyWorkingTree"
  | "DuplicateStackId"
  | "GitOperationInProgress"
  | "IdentityChanged"
  | "InvalidEditOptions"
  | "InvalidGitOutput"
  | "InvalidLayer"
  | "InvalidStackId"
  | "InvalidTarget"
  | "LayerRequired"
  | "LocalHeadMoved"
  | "MergeNotEligible"
  | "MergeRejected"
  | "MergeRequestConflict"
  | "MergedLayerModified"
  | "MissingPublicationBaseline"
  | "NoLayers"
  | "NoStackEdit"
  | "NonLinearHistory"
  | "NothingStaged"
  | "NothingToAdopt"
  | "PartialUpdate"
  | "PublishedCommitMissing"
  | "RebaseFailed"
  | "RemoteDestinationMismatch"
  | "RemoteDiverged"
  | "SprManagedHistory"
  | "StackTopologyMismatch"
  | "TargetMoved"
  | "TargetUnavailable"
  | "TargetUnknown"
  | "UnbornHead"
  | "UnsupportedRemote"
  | "UpdateStashFailed";

interface ErrorDetails {
  readonly message: string;
  readonly cause?: unknown;
}

export class SubprocessFailed extends Data.TaggedError("SubprocessFailed")<
  ErrorDetails & {
    readonly executable: "git" | "gh";
    readonly args: readonly string[];
    readonly exitCode: number;
    readonly stderr: string;
    readonly streamed: boolean;
    readonly summary: string;
  }
> {}

export class StackRejection extends Data.TaggedError("StackRejection")<
  ErrorDetails & { readonly code: RejectionCode }
> {}

export class SnapshotMismatch extends Data.TaggedError("SnapshotMismatch")<
  ErrorDetails & { readonly code: "RemoteSnapshotMismatch" | "MergeSnapshotMismatch" }
> {}

export class GitHubReadFailed extends Data.TaggedError("GitHubReadFailed")<ErrorDetails> {
  public readonly code = "GitHubReadFailed";
}

export class WriteUnconfirmed extends Data.TaggedError("WriteUnconfirmed")<
  ErrorDetails & {
    readonly code: "GitHubWriteUnconfirmed" | "MergeRequestUnconfirmed" | "PushUnconfirmed";
  }
> {}

type StackFailure = StackRejection | SnapshotMismatch | GitHubReadFailed | WriteUnconfirmed;

export class UpdateFailed extends Data.TaggedError("UpdateFailed")<
  ErrorDetails & {
    readonly code: StackFailure["code"] | "UpdateFailed";
    readonly completed: readonly string[];
  }
> {}

export type StackError = StackFailure | UpdateFailed;

export function isStackError(error: unknown): error is StackError {
  return (
    error instanceof StackRejection ||
    error instanceof SnapshotMismatch ||
    error instanceof GitHubReadFailed ||
    error instanceof WriteUnconfirmed ||
    error instanceof UpdateFailed
  );
}
