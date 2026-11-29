import { Clock, Console, Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { CliFailure, runMain } from "../../lib/cli.ts";
import { runCommand } from "../../lib/process.ts";

type Candidate = {
  branch: string;
  lastPush: string;
};

type Skipped = {
  branch: string;
  lastPush: string;
  reason: string;
};

const nullableStringSchema = Schema.NullOr(Schema.String);

const pageInfoSchema = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: nullableStringSchema,
});

const refNodeSchema = Schema.Struct({
  name: Schema.String,
  target: Schema.NullOr(
    Schema.Struct({
      committedDate: Schema.optionalKey(nullableStringSchema),
      pushedDate: Schema.optionalKey(nullableStringSchema),
    }),
  ),
});

const refsResponseSchema = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      refs: Schema.Struct({
        nodes: Schema.Array(refNodeSchema),
        pageInfo: pageInfoSchema,
      }),
    }),
  }),
});

const pullRequestSchema = Schema.Struct({
  state: Schema.String,
  mergedAt: nullableStringSchema,
  closedAt: nullableStringSchema,
  headRepositoryOwner: Schema.NullOr(
    Schema.Struct({
      login: Schema.String,
    }),
  ),
});

const pullRequestsResponseSchema = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      pullRequests: Schema.Struct({
        nodes: Schema.Array(pullRequestSchema),
        pageInfo: pageInfoSchema,
      }),
    }),
  }),
});

type RefNode = typeof refNodeSchema.Type;
type PullRequest = typeof pullRequestSchema.Type;

const decodeRefs = Schema.decodeUnknownEffect(Schema.fromJsonString(refsResponseSchema));
const decodePullRequests = Schema.decodeUnknownEffect(
  Schema.fromJsonString(pullRequestsResponseSchema),
);

type BranchDecision =
  | { kind: "candidate"; candidate: Candidate }
  | { kind: "skip"; skipped: Skipped }
  | { kind: "ignore" };

const DELETE_CONFIRM_TOKEN = "DELETE_STALE_BRANCHES";
const THREE_WEEKS_MS = 21 * 24 * 60 * 60 * 1000;

const GRAPHQL_QUERY = `
query($owner:String!, $name:String!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    refs(refPrefix:"refs/heads/", first:100, after:$cursor) {
      nodes {
        name
        target {
          ... on Commit {
            oid
            committedDate
            pushedDate
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
}
`;

const SPR_PR_QUERY = `
query($owner:String!, $name:String!, $branch:String!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    pullRequests(headRefName:$branch, states:[OPEN, CLOSED, MERGED], first:100, after:$cursor) {
      nodes {
        state
        mergedAt
        closedAt
        headRepositoryOwner {
          login
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
}
`;

const run = Effect.fnUntraced(function* (
  command: string,
  args: string[],
  opts: { tolerateFailure?: boolean } = {},
) {
  const result = yield* runCommand(command, args);
  if (!result.success && !opts.tolerateFailure) {
    return yield* Effect.fail(
      new CliFailure(
        1,
        result.stderr || result.stdout || `${command} exited with status ${result.code}`,
      ),
    );
  }
  return result;
});

const resolveRepo = Effect.gen(function* () {
  const { stdout } = yield* run("gh", [
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "-q",
    ".nameWithOwner",
  ]);
  const [owner, name] = stdout.split("/");
  if (!owner || !name) {
    return yield* Effect.fail(new CliFailure(1, `Unable to parse repo owner/name from: ${stdout}`));
  }
  return { owner, name };
});

const ensureMainBranchExists = Effect.fnUntraced(function* (mainBranch: string) {
  yield* run("git", ["fetch", "--prune", "origin", "--quiet"]);
  const check = yield* run(
    "git",
    ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${mainBranch}`],
    { tolerateFailure: true },
  );
  if (!check.success) {
    yield* Effect.fail(new CliFailure(1, `Main branch not found on origin: ${mainBranch}`));
  }
});

function parseDateToEpochMs(value: string): number | null {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return null;
  return timestamp;
}

const findSprSkipReason = Effect.fnUntraced(function* (
  owner: string,
  name: string,
  branch: string,
) {
  const prs: PullRequest[] = [];
  let cursor = "";

  while (true) {
    const ghArgs = buildSprPrQueryArgs(owner, name, branch, cursor);

    const response = yield* run("gh", ghArgs, { tolerateFailure: true });
    if (!response.success) return "pr_lookup_failed";

    const decoded = yield* decodePullRequests(response.stdout).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (decoded === null) return "pr_lookup_failed";
    const { nodes, pageInfo } = decoded.data.repository.pullRequests;

    prs.push(...nodes);
    if (!pageInfo.hasNextPage || !pageInfo.endCursor) break;
    cursor = pageInfo.endCursor;
  }

  const sameRepoOwnerPrs = prs.filter((pr) => (pr.headRepositoryOwner?.login ?? "") === owner);
  if (sameRepoOwnerPrs.length === 0) return "spr_no_pr";

  if (sameRepoOwnerPrs.some(isOpenPullRequest)) return "spr_pr_open";

  return "";
});

function buildSprPrQueryArgs(
  owner: string,
  name: string,
  branch: string,
  cursor: string,
): string[] {
  const args = [
    "api",
    "graphql",
    "-f",
    `query=${SPR_PR_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-f",
    `branch=${branch}`,
  ];
  if (cursor !== "") args.push("-f", `cursor=${cursor}`);
  return args;
}

function isOpenPullRequest(pr: PullRequest): boolean {
  return pr.state === "OPEN" && (pr.mergedAt ?? "") === "" && (pr.closedAt ?? "") === "";
}

const aheadCount = Effect.fnUntraced(function* (mainBranch: string, branch: string) {
  const rev = yield* run(
    "git",
    ["rev-list", "--left-right", "--count", `origin/${mainBranch}...origin/${branch}`],
    { tolerateFailure: true },
  );
  if (!rev.success) return null;
  const parts = rev.stdout.trim().split(/\s+/u);
  const ahead = Number.parseInt(parts[1] ?? "", 10);
  if (Number.isNaN(ahead)) return null;
  return ahead;
});

const fetchRefsPage = Effect.fnUntraced(function* (owner: string, name: string, cursor: string) {
  const ghArgs = [
    "api",
    "graphql",
    "-f",
    `query=${GRAPHQL_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
  ];
  if (cursor !== "") {
    ghArgs.push("-f", `cursor=${cursor}`);
  }
  const response = yield* run("gh", ghArgs);
  const decoded = yield* decodeRefs(response.stdout).pipe(
    Effect.mapError((cause) => new CliFailure(1, "Failed to parse GraphQL response", { cause })),
  );
  return decoded.data.repository.refs;
});

const printCandidates = Effect.fnUntraced(function* (candidates: Candidate[]) {
  if (candidates.length === 0) {
    yield* Console.log("No branches match prune criteria.");
    return;
  }

  yield* Console.log(`Candidates to delete (${candidates.length}):`);
  for (const candidate of candidates) {
    yield* Console.log(`Would delete: ${candidate.branch} (last push ${candidate.lastPush})`);
  }
});

const printSkipped = Effect.fnUntraced(function* (skipped: Skipped[]) {
  if (skipped.length === 0) return;

  yield* Console.log(`Skipped branches (${skipped.length}):`);
  for (const item of skipped) {
    yield* Console.log(
      `Skipped: ${item.branch} (last push ${item.lastPush}, reason ${item.reason})`,
    );
  }

  const counts = new Map<string, number>();
  for (const item of skipped) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  }
  const ordered = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));

  yield* Console.log("Skip reason counts:");
  for (const [reason, count] of ordered) {
    yield* Console.log(`${reason}: ${count}`);
  }
});

const collectBranchDecision = Effect.fnUntraced(function* (
  node: RefNode,
  context: { owner: string; name: string; mainBranch: string; thresholdMs: number },
) {
  const branch = node.name;
  const lastPush = node.target?.pushedDate ?? node.target?.committedDate ?? "";
  if (!branch) return { kind: "ignore" } satisfies BranchDecision;

  if (branch === context.mainBranch) {
    return {
      kind: "skip",
      skipped: { branch, lastPush, reason: "main_branch" },
    } satisfies BranchDecision;
  }

  if (branch.startsWith("spr/")) {
    const reason = yield* findSprSkipReason(context.owner, context.name, branch);
    if (reason !== "") {
      return {
        kind: "skip",
        skipped: { branch, lastPush: lastPush || "unknown", reason },
      } satisfies BranchDecision;
    }
    return {
      kind: "candidate",
      candidate: { branch, lastPush: lastPush || "unknown" },
    } satisfies BranchDecision;
  }

  return yield* collectRegularBranchDecision(
    branch,
    lastPush,
    context.mainBranch,
    context.thresholdMs,
  );
});

const collectRegularBranchDecision = Effect.fnUntraced(function* (
  branch: string,
  lastPush: string,
  mainBranch: string,
  thresholdMs: number,
) {
  if (!lastPush) return { kind: "ignore" } satisfies BranchDecision;

  const lastPushMs = parseDateToEpochMs(lastPush);
  if (lastPushMs === null)
    return {
      kind: "skip",
      skipped: { branch, lastPush, reason: "invalid_last_push" },
    } satisfies BranchDecision;
  if (lastPushMs >= thresholdMs)
    return {
      kind: "skip",
      skipped: { branch, lastPush, reason: "too_recent" },
    } satisfies BranchDecision;

  const ahead = yield* aheadCount(mainBranch, branch);
  if (ahead === null)
    return {
      kind: "skip",
      skipped: { branch, lastPush, reason: "ahead_check_failed" },
    } satisfies BranchDecision;
  if (ahead !== 0)
    return {
      kind: "skip",
      skipped: { branch, lastPush, reason: "ahead_of_main" },
    } satisfies BranchDecision;

  return { kind: "candidate", candidate: { branch, lastPush } } satisfies BranchDecision;
});

const command = Command.make(
  "prune-stale-branches.ts",
  {
    mainBranch: Flag.String("main").pipe(
      Flag.withSchema(Schema.NonEmptyString),
      Flag.withDefault("main"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("List candidates without deleting"),
      Flag.withoutNegation,
      Flag.withDefault(false),
    ),
    confirmDelete: Flag.String("confirm-delete").pipe(
      Flag.withSchema(Schema.NonEmptyString),
      Flag.withDescription(`Required for deletion: ${DELETE_CONFIRM_TOKEN}`),
      Flag.withDefault(""),
    ),
  },
  Effect.fnUntraced(function* ({ mainBranch, dryRun, confirmDelete }) {
    const thresholdMs = (yield* Clock.currentTimeMillis) - THREE_WEEKS_MS;
    const { owner, name } = yield* resolveRepo;
    yield* ensureMainBranchExists(mainBranch);

    const candidates: Candidate[] = [];
    const skipped: Skipped[] = [];

    let cursor = "";
    while (true) {
      const { nodes, pageInfo } = yield* fetchRefsPage(owner, name, cursor);

      for (const node of nodes) {
        const decision = yield* collectBranchDecision(node, {
          owner,
          name,
          mainBranch,
          thresholdMs,
        });
        if (decision.kind === "candidate") candidates.push(decision.candidate);
        if (decision.kind === "skip") skipped.push(decision.skipped);
      }

      if (!pageInfo.hasNextPage || !pageInfo.endCursor) break;
      cursor = pageInfo.endCursor;
    }

    yield* printCandidates(candidates);
    yield* printSkipped(skipped);

    if (dryRun || candidates.length === 0) return;

    if (confirmDelete !== DELETE_CONFIRM_TOKEN) {
      yield* Effect.fail(
        new CliFailure(
          1,
          `Refusing delete without explicit confirmation token.\nRe-run with: --confirm-delete ${DELETE_CONFIRM_TOKEN}`,
        ),
      );
    }

    for (const candidate of candidates) {
      yield* run("git", ["push", "origin", "--delete", candidate.branch]);
    }
  }),
).pipe(
  Command.withDescription(
    'List or delete stale branches not ahead of main and spr/* branches with closed/merged PRs. Requires gh auth and git remote "origin".',
  ),
);

if (import.meta.main) runMain(Command.run(command, { version: "unversioned" }), 1);
