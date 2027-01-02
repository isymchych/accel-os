import { existsSync } from "node:fs";

import { Effect } from "effect";

import { StackRejection } from "./errors.ts";
import { readCommand } from "./process.ts";
import type { SubprocessEffect } from "./process.ts";
import { isCommitSha, isStackId } from "./stack.ts";
import type { CommitSha, LocalLayer, StackId } from "./stack.ts";

export interface GitClient {
  readonly git: (
    args: readonly string[],
    options?: Parameters<typeof readCommand>[4],
  ) => SubprocessEffect<string>;
  readonly test: (args: readonly string[], exit?: number) => SubprocessEffect<boolean>;
  readonly readRef: (ref: string) => SubprocessEffect<CommitSha | null>;
  readonly symbolicRef: (ref: string) => SubprocessEffect<string | null>;
}

export interface LocalHistory {
  readonly mergeBase: CommitSha;
  readonly needsRebase: boolean;
  readonly layers: readonly LocalLayer[];
}

export function createGitClient(cwd: string): GitClient {
  const git: GitClient["git"] = (args, options) =>
    readCommand("git", args, cwd, undefined, options).pipe(Effect.map((stdout) => stdout ?? ""));
  const readRef: GitClient["readRef"] = (ref) =>
    readCommand(
      "git",
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
      cwd,
      1,
    ).pipe(
      Effect.flatMap((stdout) => {
        const sha = stdout?.trim() ?? null;
        return sha === null || isCommitSha(sha)
          ? Effect.succeed(sha)
          : Effect.fail(
              new StackRejection({
                code: "InvalidGitOutput",
                message: `Git returned an invalid commit SHA for ${ref}.`,
              }),
            );
      }),
    );
  const symbolicRef: GitClient["symbolicRef"] = (ref) =>
    readCommand("git", ["symbolic-ref", "--quiet", ref], cwd, 1).pipe(
      Effect.map((stdout) => stdout?.trim() ?? null),
    );
  return {
    git,
    test: (args, exit = 1) =>
      readCommand("git", args, cwd, exit).pipe(Effect.map((stdout) => stdout !== null)),
    readRef,
    symbolicRef,
  };
}

export const publishedRef = (id: StackId): string => `refs/mb-stack/published/${id}`;

export function currentBranch(git: GitClient): SubprocessEffect<string> {
  return Effect.gen(function* () {
    const branch = yield* git.symbolicRef("HEAD");
    if (!branch?.startsWith("refs/heads/")) {
      return yield* Effect.fail(
        new StackRejection({
          code: "DetachedHead",
          message: "Switch to the local stack branch first.",
        }),
      );
    }
    return branch;
  });
}

export function requireIdle(git: GitClient): SubprocessEffect<void> {
  return Effect.gen(function* () {
    const paths = yield* git.git([
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "rebase-merge",
      "--git-path",
      "rebase-apply",
      "--git-path",
      "sequencer",
      "--git-path",
      "MERGE_HEAD",
      "--git-path",
      "CHERRY_PICK_HEAD",
      "--git-path",
      "REVERT_HEAD",
    ]);
    if (paths.trimEnd().split("\n").some(existsSync)) {
      yield* Effect.fail(
        new StackRejection({
          code: "GitOperationInProgress",
          message: "Finish or abort the in-progress Git operation first.",
        }),
      );
    }
  });
}

export function requireClean(git: GitClient, allowStaged = false): SubprocessEffect<void> {
  return Effect.gen(function* () {
    const clean = yield* git.test(["diff", "--quiet", "--ignore-submodules=none", "--"]);
    if (
      !clean ||
      (!allowStaged &&
        !(yield* git.test(["diff", "--cached", "--quiet", "--ignore-submodules=none", "--"])))
    ) {
      yield* Effect.fail(
        new StackRejection({
          code: "DirtyWorkingTree",
          message: allowStaged
            ? "Stage or set aside unstaged changes before amending."
            : "Commit or set aside tracked changes first.",
        }),
      );
    }
  });
}

export const rebaseConfig = ["-c", "rebase.autoStash=false", "-c", "rebase.updateRefs=false"];

export function replay(
  git: GitClient,
  upstream: string,
  onto: string,
  todo?: string,
  editMarker?: string,
): SubprocessEffect<string> {
  return git
    .git(
      [
        ...rebaseConfig,
        "rebase",
        "--merge",
        "--no-autosquash",
        "--reapply-cherry-picks",
        "--empty=keep",
        "--no-rebase-merges",
        "--no-fork-point",
        ...(todo === undefined ? [] : ["--interactive"]),
        "--onto",
        onto,
        upstream,
      ],
      todo === undefined
        ? undefined
        : {
            env: {
              MB_STACK_TODO: todo,
              MB_STACK_EDIT: editMarker ?? "",
              GIT_SEQUENCE_EDITOR: `sh -c 'printf "%s" "$MB_STACK_TODO" > "$1" && { test -z "$MB_STACK_EDIT" || printf "%s" "$MB_STACK_EDIT" > "\${1%/*}/mb-stack-edit"; }' mb-stack`,
            },
          },
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new StackRejection({
            code: "RebaseFailed",
            message:
              "Git could not complete the rebase. If it stopped, inspect git status and continue or abort with Git.",
            cause,
          }),
      ),
    );
}

export interface RefEdit {
  readonly ref: string;
  readonly next: CommitSha | null;
  readonly previous: CommitSha | null;
}

export function updateRefs(
  git: GitClient,
  edits: readonly RefEdit[],
  checks: readonly { readonly ref: string; readonly sha: CommitSha }[] = [],
): SubprocessEffect<void> {
  if (!edits.length) return Effect.void;
  return git
    .git(["update-ref", "--stdin"], {
      input: [
        ...checks.map(({ ref, sha }) => `verify ${ref} ${sha}\n`),
        ...edits.map(({ ref, next, previous }) =>
          next
            ? `update ${ref} ${next} ${previous ?? "0".repeat(40)}\n`
            : `delete ${ref} ${previous ?? "0".repeat(40)}\n`,
        ),
      ].join(""),
    })
    .pipe(Effect.asVoid);
}

export function inspectHistory(git: GitClient, baseSha: CommitSha): SubprocessEffect<LocalHistory> {
  return Effect.gen(function* () {
    const head = yield* git.readRef("HEAD");
    if (!head) {
      return yield* Effect.fail(
        new StackRejection({ code: "UnbornHead", message: "HEAD has no commit." }),
      );
    }
    const mergeBase = yield* git.git(["merge-base", "--all", baseSha, head]).pipe(
      Effect.mapError(
        (cause) =>
          new StackRejection({
            code: "NonLinearHistory",
            message:
              "Cannot find a common base with the target. Check for unrelated or shallow history.",
            cause,
          }),
      ),
      Effect.flatMap((raw) => {
        const sha = raw.trim();
        return isCommitSha(sha)
          ? Effect.succeed(sha)
          : Effect.fail(
              new StackRejection({
                code: "NonLinearHistory",
                message: "The local range must have a single merge base with the target.",
              }),
            );
      }),
    );
    const raw = yield* git.git([
      "log",
      "-z",
      "--reverse",
      "--topo-order",
      "--format=%H%x00%P%x00%s%x00%(trailers:key=Stack-Id,unfold,separator=%x1f)%x00%(trailers:key=commit-id,unfold)%x00%h",
      `${baseSha}..${head}`,
      "--",
    ]);
    const commits = yield* decodeHistory(raw);
    const layers = yield* readLayers(commits, mergeBase);
    return {
      mergeBase,
      needsRebase: layers.length > 0 && mergeBase !== baseSha,
      layers,
    };
  });
}

interface HistoryCommit {
  readonly sha: CommitSha;
  readonly shortSha: string;
  readonly parents: readonly CommitSha[];
  readonly subject: string;
  readonly stackIds: readonly string[];
  readonly hasSprId: boolean;
}

function invalidHistory(message: string): StackRejection {
  return new StackRejection({ code: "InvalidGitOutput", message });
}

// Git emits six NUL-terminated fields per commit in the order requested above.
function decodeHistory(raw: string): Effect.Effect<readonly HistoryCommit[], StackRejection> {
  return Effect.gen(function* () {
    if (!raw) return [];
    const fields = raw.split("\0");
    if (fields.pop() !== "" || fields.length % 6 !== 0) {
      return yield* invalidHistory("Git returned an incomplete commit record.");
    }
    const commits: HistoryCommit[] = [];
    for (let i = 0; i < fields.length; i += 6) {
      const [sha, parentField, subject, trailers, spr, shortSha] = fields.slice(i, i + 6);
      if (
        !isCommitSha(sha) ||
        parentField === undefined ||
        subject === undefined ||
        trailers === undefined ||
        spr === undefined
      ) {
        return yield* invalidHistory("Git returned an invalid commit record.");
      }
      const parents = parentField === "" ? [] : parentField.split(" ");
      if (!parents.every(isCommitSha)) {
        return yield* invalidHistory(`Git returned invalid parent commit IDs for ${sha}.`);
      }
      if (!shortSha || !sha.startsWith(shortSha)) {
        return yield* invalidHistory(`Git returned an invalid abbreviation for ${sha}.`);
      }
      commits.push({
        sha,
        shortSha,
        parents,
        subject,
        stackIds: trailers
          ? trailers.split("\x1f").map((line) => line.replace(/^Stack-Id:\s*/iu, ""))
          : [],
        hasSprId: spr !== "",
      });
    }
    return commits;
  });
}

function readLayers(
  commits: readonly HistoryCommit[],
  mergeBase: CommitSha,
): Effect.Effect<readonly LocalLayer[], StackRejection> {
  return Effect.gen(function* () {
    const layers: LocalLayer[] = [];
    const ids = new Set<StackId>();
    let parent = mergeBase;
    let wip = false;
    for (const { sha, shortSha, parents, subject, stackIds, hasSprId } of commits) {
      if (parents.length !== 1 || parents[0] !== parent) {
        return yield* Effect.fail(
          new StackRejection({
            code: "NonLinearHistory",
            message:
              "The local range must be a linear chain of commits from the target's merge base.",
          }),
        );
      }
      if (hasSprId) {
        return yield* Effect.fail(
          new StackRejection({
            code: "SprManagedHistory",
            message: `Commit ${sha} has an SPR commit-id trailer. Continue using SPR for this stack.`,
          }),
        );
      }
      if (stackIds.length > 1) {
        return yield* Effect.fail(
          new StackRejection({
            code: "DuplicateStackId",
            message: `Duplicate Stack-Id trailer or value at commit ${sha}.`,
          }),
        );
      }
      const id = stackIds[0] ?? null;
      if (id !== null && !isStackId(id)) {
        return yield* Effect.fail(
          new StackRejection({
            code: "InvalidStackId",
            message: `Commit ${sha} has an invalid Stack-Id trailer.`,
          }),
        );
      }
      if (id !== null) {
        if (ids.has(id)) {
          return yield* new StackRejection({
            code: "DuplicateStackId",
            message: `Duplicate Stack-Id trailer or value at commit ${sha}.`,
          });
        }
        ids.add(id);
      }
      const startsWip = subject.startsWith("WIP");
      layers.push({
        number: layers.length + 1,
        sha,
        shortSha,
        subject,
        id,
        wip: wip ? "above-wip" : startsWip ? "wip" : null,
      });
      wip ||= startsWip;
      parent = sha;
    }
    return layers;
  });
}
