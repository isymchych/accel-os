import { Effect, Schema } from "effect";

import { GitHubReadFailed, SnapshotMismatch, StackRejection, WriteUnconfirmed } from "./errors.ts";
import { commandResult, readCommand, subprocessFailure } from "./process.ts";
import type { SubprocessEffect } from "./process.ts";
import { headBranch, Sha1CommitSchema as Sha } from "./stack.ts";
import type { CommitSha, NativeStack, PullRequest, PullSignals, StackId } from "./stack.ts";

const NumberId = Schema.Int.check(Schema.isGreaterThan(0));
const Name = Schema.String.check(Schema.isMinLength(1));
const Repository = Schema.Struct({ full_name: Name, default_branch: Name });
const GitRef = Schema.Struct({ ref: Name, object: Schema.Struct({ sha: Sha }) });
const Member = Schema.Struct({
  number: NumberId,
  title: Schema.String,
  html_url: Name,
  state: Schema.Literals(["open", "closed"]),
  merged_at: Schema.NullOr(Schema.String),
  draft: Schema.Boolean,
  head: Schema.Struct({ ref: Name, sha: Sha }),
  base: Schema.Struct({ ref: Name }),
});
const Pull = Schema.Struct({
  ...Member.fields,
  head: Schema.Struct({
    ...Member.fields.head.fields,
    repo: Schema.NullOr(Schema.Struct({ full_name: Name })),
  }),
  stack: Schema.optionalKey(Schema.NullOr(Schema.Struct({ number: NumberId }))),
  merge_commit_sha: Schema.optionalKey(Schema.NullOr(Sha)),
});
const Stack = Schema.Struct({
  number: NumberId,
  base: Schema.Struct({ ref: Name }),
  open: Schema.Boolean,
  pull_requests: Schema.Array(Member),
});
const Signals = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      pullRequest: Schema.Struct({
        headRefOid: Sha,
        baseRefName: Name,
        state: Name,
        isDraft: Schema.Boolean,
        reviewDecision: Schema.NullOr(Schema.String),
        mergeStateStatus: Name,
        mergeable: Name,
        statusCheckRollup: Schema.NullOr(Schema.Struct({ state: Name })),
        mergeQueueEntry: Schema.NullOr(Schema.Struct({ id: Name })),
      }),
    }),
  }),
});
const MergeCommit = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      pullRequest: Schema.Struct({
        number: NumberId,
        headRefOid: Sha,
        state: Name,
        mergeCommit: Schema.NullOr(Schema.Struct({ oid: Sha })),
      }),
    }),
  }),
});
const RequestId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu),
);
const MergeResponse = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("pending"),
    details: Schema.Struct({ uuid: RequestId, expected_head_sha: Sha, message: Name }),
  }),
  Schema.Struct({
    status: Schema.Literal("merged"),
    details: Schema.Struct({ sha: Sha, message: Name }),
  }),
  Schema.Struct({
    status: Schema.Literals(["enqueued", "failed"]),
    details: Schema.Struct({ message: Name }),
  }),
]);
export type MergeReceipt = typeof MergeResponse.Type;
const ApiMessage = Schema.fromJsonString(Schema.Struct({ message: Name }));
const versionHeaders = [
  "-H",
  "Accept: application/vnd.github+json",
  "-H",
  "X-GitHub-Api-Version: 2026-03-10",
];

function normalizePull(pr: typeof Member.Type, stackNumber: number | null): PullRequest {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.html_url,
    head: { branch: pr.head.ref, sha: pr.head.sha },
    base: pr.base.ref,
    draft: pr.draft,
    state: pr.merged_at === null ? pr.state : "merged",
    stackNumber,
  };
}

export interface GitHubQueries {
  readonly repository: SubprocessEffect<typeof Repository.Type, GitHubReadFailed>;
  readonly targetSha: (base: string) => SubprocessEffect<CommitSha, GitHubReadFailed>;
  readonly heads: SubprocessEffect<ReadonlyMap<string, CommitSha>, GitHubReadFailed>;
  readonly pull: (
    id: StackId,
    fullName: string,
    requireUnique?: boolean,
  ) => SubprocessEffect<PullRequest | null, GitHubReadFailed | SnapshotMismatch | StackRejection>;
  readonly stack: (number: number) => SubprocessEffect<NativeStack, GitHubReadFailed>;
  readonly signals: (pr: PullRequest) => SubprocessEffect<PullSignals | null, GitHubReadFailed>;
  readonly mergeResult: (
    number: number,
    uuid: string,
  ) => SubprocessEffect<MergeReceipt, GitHubReadFailed>;
}

export interface GitHubMutations {
  readonly createPull: (input: {
    readonly head: string;
    readonly base: string;
    readonly title: string;
    readonly body: string;
  }) => SubprocessEffect<number, WriteUnconfirmed>;
  readonly writeStack: (
    number: number | null,
    pulls: readonly number[],
  ) => SubprocessEffect<number, WriteUnconfirmed>;
  readonly requestMerge: (
    pr: PullRequest,
  ) => SubprocessEffect<MergeReceipt, StackRejection | WriteUnconfirmed>;
}

export type GitHubClient = GitHubQueries & GitHubMutations;

export function githubRepository(remoteUrl: string): string | null {
  // The workstation's per-account SSH remotes use github.com-<account> host aliases.
  const match =
    /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com(?:-[A-Za-z0-9-]+)?[:/])([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)$/u.exec(
      remoteUrl.replace(/\.git$/u, ""),
    );
  const owner = match?.[1];
  const repo = match?.[2];
  return !owner || !repo || repo === "." || repo === ".." ? null : `${owner}/${repo}`;
}

export function createGitHubClient(
  cwd: string,
  remoteUrl: string,
): Effect.Effect<GitHubClient, StackRejection> {
  const repositoryName = githubRepository(remoteUrl);
  if (!repositoryName) {
    return Effect.fail(
      new StackRejection({
        code: "UnsupportedRemote",
        message: "Status needs a github.com remote. Use --local for offline inspection.",
      }),
    );
  }
  const [owner, repo] = repositoryName.split("/");
  const path = `repos/${repositoryName}`;

  function request<A>(
    schema: Schema.Decoder<A>,
    endpoint: string,
    args: readonly string[],
    input?: unknown,
  ): SubprocessEffect<A> {
    const command = input === undefined ? args : [...args, "--input", "-"];
    return readCommand(
      "gh",
      ["api", "--hostname", "github.com", ...command, endpoint],
      cwd,
      undefined,
      input === undefined ? undefined : { input: JSON.stringify(input) },
    ).pipe(
      Effect.flatMap((stdout) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(stdout)),
    );
  }

  function read<A>(
    schema: Schema.Decoder<A>,
    endpoint: string,
    args: readonly string[],
  ): SubprocessEffect<A, GitHubReadFailed> {
    return request(schema, endpoint, args).pipe(
      Effect.mapError(
        (cause) => new GitHubReadFailed({ message: `Could not read at ${endpoint}.`, cause }),
      ),
    );
  }
  function get<A>(
    schema: Schema.Decoder<A>,
    suffix = "",
    flags: readonly string[] = [],
  ): SubprocessEffect<A, GitHubReadFailed> {
    return read(schema, `${path}${suffix}`, ["--method", "GET", ...versionHeaders, ...flags]);
  }

  function post(suffix: string, input: object): SubprocessEffect<number, WriteUnconfirmed> {
    const endpoint = `${path}${suffix}`;
    return request(
      Schema.Struct({ number: NumberId }),
      endpoint,
      ["--method", "POST", ...versionHeaders],
      input,
    ).pipe(
      Effect.map(({ number }) => number),
      Effect.mapError(
        (cause) =>
          new WriteUnconfirmed({
            code: "GitHubWriteUnconfirmed",
            message: `Could not confirm the write at ${endpoint}.`,
            cause,
          }),
      ),
    );
  }

  function query<A>(
    schema: Schema.Decoder<A>,
    fields: string,
    number: number,
  ): SubprocessEffect<A, GitHubReadFailed> {
    return read(schema, "graphql", [
      "--method",
      "POST",
      "-f",
      `query=query StackPull($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
          pullRequest(number: $number) { ${fields} }
        }
      }`,
      "-f",
      `owner=${owner}`,
      "-f",
      `repo=${repo}`,
      "-F",
      `number=${number}`,
    ]);
  }

  function mergeSha(
    pr: typeof Pull.Type,
    fullName: string,
  ): SubprocessEffect<CommitSha | null, GitHubReadFailed | SnapshotMismatch> {
    return Effect.gen(function* () {
      if (pr.merge_commit_sha) return pr.merge_commit_sha;
      const detail = yield* get(Pull, `/pulls/${pr.number}`);
      if (
        detail.number !== pr.number ||
        detail.head.ref !== pr.head.ref ||
        detail.head.sha !== pr.head.sha ||
        detail.head.repo?.full_name.toLowerCase() !== fullName.toLowerCase() ||
        detail.merged_at === null
      ) {
        return yield* Effect.fail(
          new SnapshotMismatch({
            code: "RemoteSnapshotMismatch",
            message: `GitHub does not yet agree on the merge of PR #${pr.number}.`,
          }),
        );
      }
      if (detail.merge_commit_sha) return detail.merge_commit_sha;
      // Native async merges can leave merge_commit_sha null even on the merged REST detail.
      const { data } = yield* query(
        MergeCommit,
        "number headRefOid state mergeCommit { oid }",
        pr.number,
      );
      const observed = data.repository.pullRequest;
      if (
        observed.number !== pr.number ||
        observed.state !== "MERGED" ||
        observed.headRefOid !== pr.head.sha
      ) {
        return yield* Effect.fail(
          new SnapshotMismatch({
            code: "RemoteSnapshotMismatch",
            message: `REST and GraphQL do not yet agree on the merge of PR #${pr.number}.`,
          }),
        );
      }
      return observed.mergeCommit?.oid ?? null;
    });
  }

  return Effect.succeed({
    requestMerge: (pr: PullRequest) =>
      Effect.gen(function* () {
        const args = [
          "api",
          "--hostname",
          "github.com",
          "--method",
          "PUT",
          "--include",
          ...versionHeaders,
          "--input",
          "-",
          `${path}/pulls/${pr.number}/merge-async`,
        ];
        const result = yield* commandResult("gh", args, cwd, {
          input: JSON.stringify({
            sha: pr.head.sha,
            merge_action: "default",
            bypass_rules: false,
          }),
        }).pipe(Effect.mapError((cause) => unconfirmedMerge(pr.number, cause)));
        const { stdout } = result;
        const unconfirmed = (cause?: unknown): WriteUnconfirmed =>
          unconfirmedMerge(
            pr.number,
            result.code === 0 ? cause : subprocessFailure("gh", args, result, cause),
          );
        // gh prints the body for HTTP errors as well, including the pending receipt on 409.
        const boundary = /\r?\n\r?\n/u.exec(stdout);
        const code = /^HTTP\/\S+ (\d{3})\b/u.exec(stdout)?.[1];
        if (!boundary || !code) return yield* Effect.fail(unconfirmed());
        const body = stdout.slice(boundary.index + boundary[0].length);
        if (["400", "403", "404", "422"].includes(code)) {
          const { message } = yield* Schema.decodeUnknownEffect(ApiMessage)(body).pipe(
            Effect.orElseSucceed(() => ({ message: `HTTP ${code}` })),
          );
          return yield* Effect.fail(
            new StackRejection({
              code: "MergeRejected",
              message: `GitHub rejected merge of PR #${pr.number}: ${message}`,
            }),
          );
        }
        if (!["200", "202", "409"].includes(code)) return yield* Effect.fail(unconfirmed());
        return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(MergeResponse))(body).pipe(
          Effect.mapError(unconfirmed),
        );
      }),
    mergeResult: (number, uuid) => get(MergeResponse, `/pulls/${number}/merge-async/${uuid}`),
    createPull: (input) => post("/pulls", input),
    writeStack: (number, pulls) =>
      post(number === null ? "/stacks" : `/stacks/${number}/add`, { pull_requests: pulls }),
    repository: get(Repository),
    targetSha: (base: string) =>
      get(GitRef, `/git/ref/heads/${base.split("/").map(encodeURIComponent).join("/")}`).pipe(
        Effect.map((ref) => ref.object.sha),
      ),
    heads: get(Schema.Array(GitRef), "/git/matching-refs/heads/mb-stack/").pipe(
      Effect.map(
        (refs) =>
          new Map(
            refs.flatMap(({ ref, object }) =>
              ref.startsWith("refs/heads/mb-stack/")
                ? [[ref.slice("refs/heads/".length), object.sha] as const]
                : [],
            ),
          ),
      ),
    ),
    pull: (id: StackId, fullName: string, requireUnique = false) =>
      Effect.gen(function* () {
        const branch = headBranch(id);
        const head = encodeURIComponent(`${fullName.split("/")[0]}:${branch}`);
        const pages = yield* get(
          Schema.Array(Schema.Array(Pull)),
          `/pulls?state=all&head=${head}&per_page=100`,
          ["--paginate", "--slurp"],
        );
        const pulls = pages
          .flat()
          .filter(
            (pr) =>
              pr.head.ref === branch &&
              pr.head.repo?.full_name.toLowerCase() === fullName.toLowerCase(),
          );
        const open = pulls.filter((pr) => pr.state === "open");
        const matches = !requireUnique && open.length ? open : pulls;
        if (matches.length > 1) {
          return yield* Effect.fail(
            new StackRejection({
              code: "AmbiguousPullRequest",
              message: `Multiple pull requests match ${branch}: ${matches.map(({ number }) => `#${number}`).join(", ")}.`,
            }),
          );
        }
        const pr = matches[0];
        if (!pr) return null;
        const normalized = normalizePull(pr, pr.stack?.number ?? null);
        if (!requireUnique || normalized.state !== "merged") return normalized;
        return { ...normalized, mergeSha: yield* mergeSha(pr, fullName) };
      }),
    stack: (number: number) =>
      get(Stack, `/stacks/${number}`).pipe(
        Effect.flatMap((stack) =>
          stack.number === number
            ? Effect.succeed({
                number,
                base: stack.base.ref,
                open: stack.open,
                members: stack.pull_requests.map((pr) => normalizePull(pr, number)),
              })
            : Effect.fail(
                new GitHubReadFailed({
                  message: `GitHub returned the wrong stack for #${number}.`,
                }),
              ),
        ),
      ),
    signals: (pr: PullRequest) =>
      query(
        Signals,
        `
        headRefOid baseRefName state isDraft reviewDecision mergeStateStatus mergeable
        statusCheckRollup { state }
        mergeQueueEntry { id }
      `,
        pr.number,
      ).pipe(
        Effect.map(({ data }): PullSignals | null => {
          const details = data.repository.pullRequest;
          if (
            details.headRefOid !== pr.head.sha ||
            details.baseRefName !== pr.base ||
            details.state !== "OPEN" ||
            details.isDraft !== pr.draft
          )
            return null;
          const ci = details.statusCheckRollup?.state ?? null;
          const review = details.reviewDecision;
          return {
            sha: details.headRefOid,
            ci:
              ci === null
                ? "none"
                : ci === "SUCCESS"
                  ? "passed"
                  : ci === "FAILURE" || ci === "ERROR"
                    ? "failed"
                    : ci === "PENDING" || ci === "EXPECTED"
                      ? "pending"
                      : "unknown",
            review:
              review === null
                ? "none"
                : review === "APPROVED"
                  ? "approved"
                  : review === "CHANGES_REQUESTED"
                    ? "changes-requested"
                    : review === "REVIEW_REQUIRED"
                      ? "pending"
                      : "unknown",
            merge: details.mergeStateStatus.toLowerCase(),
            queued: details.mergeQueueEntry !== null,
            conflicts:
              details.mergeable === "CONFLICTING"
                ? true
                : details.mergeable === "MERGEABLE"
                  ? false
                  : null,
          };
        }),
      ),
  });
}

function unconfirmedMerge(number: number, cause?: unknown): WriteUnconfirmed {
  return new WriteUnconfirmed({
    code: "MergeRequestUnconfirmed",
    message: `Could not confirm the merge request for PR #${number}. Check GitHub and mb-stack status before retrying; the request may have been accepted.`,
    cause,
  });
}
