import { existsSync, readFileSync } from "node:fs";
import process from "node:process";

import { Effect } from "effect";
import type { Terminal } from "effect";
import { Prompt } from "effect/cli";

import { resolveComparisonTarget } from "./destination.ts";
import type { TargetOptions } from "./destination.ts";
import { StackRejection } from "./errors.ts";
import {
  currentBranch,
  createGitClient,
  inspectHistory,
  rebaseConfig,
  replay,
  requireClean,
  requireIdle,
} from "./git.ts";
import type { GitClient, LocalHistory } from "./git.ts";
import { clean } from "./output.ts";
import type { SubprocessEffect, SubprocessEnvironment } from "./process.ts";
import type { CommitSha, LocalLayer } from "./stack.ts";

interface EditOptions extends TargetOptions {
  readonly layer: number | null;
  readonly json: boolean;
}

type LocalEffect<A> = Effect.Effect<
  A,
  Effect.Error<SubprocessEffect<never>> | Terminal.QuitError,
  SubprocessEnvironment | Prompt.Environment
>;

export type EditResult =
  | { readonly action: "editing" | "amended"; readonly layer: number; readonly subject: string }
  | { readonly action: "aborted" | "finished"; readonly layer?: never };

function select(layers: readonly LocalLayer[], options: EditOptions): LocalEffect<LocalLayer> {
  return Effect.gen(function* () {
    if (!layers.length)
      return yield* Effect.fail(
        new StackRejection({ code: "NoLayers", message: "No local layers to edit." }),
      );
    if (options.layer !== null) {
      const layer = layers[options.layer - 1];
      return (
        layer ??
        (yield* Effect.fail(
          new StackRejection({
            code: "InvalidLayer",
            message: `Select a layer from 1 to ${layers.length}, numbered from the bottom.`,
          }),
        ))
      );
    }
    if (options.json || !process.stdin.isTTY || !process.stdout.isTTY) {
      return yield* Effect.fail(
        new StackRejection({
          code: "LayerRequired",
          message: "Pass a layer number when running non-interactively.",
        }),
      );
    }
    return yield* Prompt.run(
      Prompt.Select({
        message: "Select a stack layer (1 is the bottom):",
        choices: [...layers].reverse().map((layer) => ({
          title: `${layer.number}  ${layer.shortSha}  ${clean(layer.subject)}`,
          value: layer,
        })),
      }),
    );
  });
}

function prepare(
  git: GitClient,
  options: EditOptions,
  allowStaged: boolean,
): LocalEffect<LocalHistory & { readonly layer: LocalLayer; readonly base: CommitSha }> {
  return Effect.gen(function* () {
    yield* requireIdle(git);
    const branch = yield* currentBranch(git);
    yield* requireClean(git, allowStaged);
    const target = yield* resolveComparisonTarget(git, options, null, undefined);
    const history = yield* inspectHistory(git, target.comparisonSha);
    const layer = yield* select(history.layers, options);
    if (
      (yield* currentBranch(git)) !== branch ||
      (yield* git.readRef("HEAD")) !== history.layers.at(-1)?.sha
    ) {
      return yield* Effect.fail(
        new StackRejection({
          code: "LocalHeadMoved",
          message: "The local branch changed during selection; retry.",
        }),
      );
    }
    return { ...history, layer, base: target.comparisonSha };
  });
}

export function amend(cwd: string, options: EditOptions): LocalEffect<EditResult> {
  return Effect.gen(function* () {
    const git = createGitClient(cwd);
    const { layer, layers, base } = yield* prepare(git, options, true);
    if (yield* git.test(["diff", "--cached", "--quiet", "--ignore-submodules=none", "--"])) {
      return yield* Effect.fail(
        new StackRejection({ code: "NothingStaged", message: "Stage the changes to amend first." }),
      );
    }
    yield* git.git(["commit", `--fixup=${layer.sha}`]);
    const fixup = (yield* git.readRef("HEAD")) ?? "";
    const todo = layers
      .slice(layer.number - 1)
      .map(({ sha }) => `pick ${sha}\n${sha === layer.sha ? `fixup ${fixup}\n` : ""}`)
      .join("");
    const parent = `${layer.sha}^`;
    // Target by SHA, not by the subject matching used for an ambiguous autosquash todo.
    yield* replay(git, parent, parent, todo);
    const rewritten = yield* inspectHistory(git, base);
    if (
      rewritten.layers.length !== layers.length ||
      layers.some(({ id }, i) => rewritten.layers[i]?.id !== id)
    ) {
      return yield* Effect.fail(
        new StackRejection({
          code: "IdentityChanged",
          message:
            "The amend changed the stack's layer count or identity. Inspect the history before publishing.",
        }),
      );
    }
    return { action: "amended", layer: layer.number, subject: layer.subject };
  });
}

export function edit(
  cwd: string,
  options: EditOptions & { readonly done: boolean; readonly abort: boolean },
): LocalEffect<EditResult> {
  return Effect.gen(function* () {
    const git = createGitClient(cwd);
    if (
      (options.done && options.abort) ||
      ((options.done || options.abort) && options.layer !== null)
    ) {
      return yield* Effect.fail(
        new StackRejection({
          code: "InvalidEditOptions",
          message: "Use a layer number to start an edit, or use exactly one of --done and --abort.",
        }),
      );
    }
    if (options.done || options.abort) {
      const dir = (yield* git.git([
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "rebase-merge",
      ])).trimEnd();
      const marker = `${dir}/mb-stack-edit`;
      if (!existsSync(marker))
        return yield* Effect.fail(
          new StackRejection({
            code: "NoStackEdit",
            message: "No mb-stack edit is in progress. Use Git to manage an unrelated rebase.",
          }),
        );
      if (options.abort) {
        yield* git.git([...rebaseConfig, "rebase", "--abort"]);
        return { action: "aborted" };
      }
      const original = yield* Effect.try({
        try: () => readFileSync(marker, "utf8"),
        catch: () =>
          new StackRejection({
            code: "NoStackEdit",
            message: "Could not read the current mb-stack edit marker.",
          }),
      });
      if ((yield* git.readRef("REBASE_HEAD")) === original && existsSync(`${dir}/amend`)) {
        const parent = yield* git.readRef(`${original}^`);
        if (!parent)
          return yield* Effect.fail(
            new StackRejection({
              code: "NoStackEdit",
              message: "Could not find the edit's original parent.",
            }),
          );
        const before = yield* git.git([
          "show",
          "-s",
          "--format=%(trailers:key=Stack-Id,valueonly,unfold)",
          original,
        ]);
        const edited = yield* inspectHistory(git, parent);
        if (edited.layers.length !== 1 || (edited.layers[0]?.id ?? "") !== before.trim()) {
          return yield* Effect.fail(
            new StackRejection({
              code: "IdentityChanged",
              message:
                "Keep the selected layer as one commit with its original Stack-Id before continuing.",
            }),
          );
        }
      }
      yield* git
        .git([...rebaseConfig, "rebase", "--continue"], { env: { GIT_EDITOR: "true" } })
        .pipe(
          Effect.mapError(
            (cause) =>
              new StackRejection({
                code: "RebaseFailed",
                message:
                  "The edit rebase did not finish. Resolve and stage conflicts, then use edit --done or git rebase --continue; use edit --abort to discard the rebase.",
                cause,
              }),
          ),
        );
      return { action: "finished" };
    }
    const { layer, layers } = yield* prepare(git, options, false);
    const todo = layers
      .slice(layer.number - 1)
      .map(({ sha }) => `${sha === layer.sha ? "edit" : "pick"} ${sha}\n`)
      .join("");
    const parent = `${layer.sha}^`;
    yield* replay(git, parent, parent, todo, layer.sha);
    return { action: "editing", layer: layer.number, subject: layer.subject };
  });
}
