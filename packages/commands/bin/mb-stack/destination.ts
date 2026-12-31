import { Effect } from "effect";

import { StackRejection } from "./errors.ts";
import { currentBranch, createGitClient, requireIdle } from "./git.ts";
import type { GitClient } from "./git.ts";
import { createGitHubClient, githubRepository } from "./github.ts";
import type { GitHubClient, GitHubQueries } from "./github.ts";
import type { SubprocessEffect } from "./process.ts";
import { publicationRefs, readRemoteRefs } from "./publication-git.ts";
import { mismatch, retryObservation } from "./snapshot.ts";
import type { CommitSha, StackId } from "./stack.ts";

export interface TargetOptions {
  readonly base: string | null;
  readonly remote: string;
}

export interface Destination {
  readonly git: GitClient;
  readonly github: GitHubClient;
  readonly localBranch: string;
  readonly repo: string;
  readonly remote: string;
  readonly base: string;
  readonly target: CommitSha;
  readonly prefix: string;
  readonly intents: ReadonlyMap<StackId, CommitSha>;
}

export function readDestination(
  cwd: string,
  options: TargetOptions,
  publishing = false,
): SubprocessEffect<Destination> {
  return Effect.gen(function* () {
    const git = createGitClient(cwd);
    yield* requireIdle(git);
    const localBranch = yield* currentBranch(git);
    const { remote } = options;
    const fetchUrl = (yield* git.git(["remote", "get-url", "--", remote])).trim();
    const github = yield* createGitHubClient(cwd, fetchUrl);
    const repository = yield* github.repository;
    const repo = repository.full_name;
    const pushUrls = publishing
      ? (yield* git.git(["remote", "get-url", "--push", "--all", "--", remote]))
          .trimEnd()
          .split("\n")
      : [fetchUrl];
    if (
      githubRepository(fetchUrl)?.toLowerCase() !== repo.toLowerCase() ||
      pushUrls.length !== 1 ||
      githubRepository(pushUrls[0] ?? "")?.toLowerCase() !== repo.toLowerCase()
    ) {
      return yield* Effect.fail(
        new StackRejection({
          code: "RemoteDestinationMismatch",
          message:
            "Fetch, push and GitHub API must address the same repository, with exactly one push URL.",
        }),
      );
    }
    const base = options.base ?? repository.default_branch;
    if (
      !(yield* git.test(["check-ref-format", `refs/heads/${base}`])) ||
      base.startsWith("mb-stack/") ||
      localBranch === `refs/heads/${base}`
    ) {
      return yield* Effect.fail(
        new StackRejection({
          code: "InvalidTarget",
          message: `Target ${base} must be a normal branch distinct from the checked-out branch.`,
        }),
      );
    }
    const target = yield* Effect.gen(function* () {
      const sha = yield* github.targetSha(base);
      const refs = yield* readRemoteRefs(git, remote, base);
      if (refs.get(base) !== sha)
        return yield* Effect.fail(mismatch(`Git and GitHub disagree on ${remote}/${base}.`));
      return sha;
    }).pipe(Effect.retry(retryObservation));
    const { prefix, intents } = yield* publicationRefs(git, localBranch, repo, base);
    return { git, github, localBranch, repo, remote, base, target, prefix, intents };
  });
}

export interface ComparisonTarget {
  readonly remote: string;
  readonly branch: string;
  readonly sha: CommitSha | null;
  readonly comparisonSha: CommitSha;
  readonly comparisonStale: boolean;
}

export function resolveComparisonTarget(
  git: GitClient,
  options: TargetOptions,
  github: GitHubQueries | null,
  defaultBranch: string | undefined,
): SubprocessEffect<ComparisonTarget> {
  return Effect.gen(function* () {
    const { remote } = options;
    const refPrefix = `refs/remotes/${remote}/`;
    const defaultRef =
      !defaultBranch && !options.base ? yield* git.symbolicRef(`${refPrefix}HEAD`) : null;
    const targetBranch =
      options.base ??
      defaultBranch ??
      (defaultRef?.startsWith(refPrefix) ? defaultRef.slice(refPrefix.length) : null);
    if (!targetBranch) {
      return yield* Effect.fail(
        new StackRejection({
          code: "TargetUnknown",
          message: `No cached default branch for ${remote}. Pass --base <branch> or omit --local.`,
        }),
      );
    }
    const trackingRef = `${refPrefix}${targetBranch}`;
    yield* git.git(["check-ref-format", trackingRef]).pipe(
      Effect.mapError(
        (cause) =>
          new StackRejection({
            code: "InvalidTarget",
            message: `Invalid target ${remote}/${targetBranch}.`,
            cause,
          }),
      ),
    );
    const targetSha = github ? yield* github.targetSha(targetBranch) : null;
    const liveBase = targetSha ? yield* git.readRef(targetSha) : null;
    const comparisonSha = liveBase ?? (yield* git.readRef(trackingRef));
    if (!comparisonSha) {
      return yield* Effect.fail(
        new StackRejection({
          code: "TargetUnavailable",
          message: `No local commit for ${remote}/${targetBranch}. Fetch the target with Git before retrying status.`,
        }),
      );
    }
    return {
      remote,
      branch: targetBranch,
      sha: targetSha,
      comparisonSha,
      comparisonStale: targetSha !== null && comparisonSha !== targetSha,
    };
  });
}
