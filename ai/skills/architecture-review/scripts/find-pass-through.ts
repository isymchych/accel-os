import { Console, Effect, FileSystem } from "effect";
import { Command } from "effect/cli";

import { runMain, withUsageDiagnostic } from "../../lib/cli.ts";
import { reviewCommand, runReviewDiff } from "./review_mode.ts";

type Finding = {
  file: string;
  line: number;
  wrapperName: string;
  delegateCall: string;
};

const command = reviewCommand(
  "find-pass-through.ts",
  Effect.fnUntraced(function* (mode) {
    const changed = yield* runReviewDiff(mode, ["--name-only", "--diff-filter=ACMR"]);
    const files = changed
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (files.length === 0) {
      yield* Console.log("No changed files.");
      return;
    }

    const fs = yield* FileSystem.FileSystem;
    const findings: Finding[] = [];
    for (const file of files) {
      if (!/\.(tsx?|jsx?|rs)$/u.test(file)) continue;
      const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
      if (text === null) continue;
      findings.push(
        ...(file.endsWith(".rs")
          ? findRustPassThrough(file, text)
          : findTsJsPassThrough(file, text)),
      );
    }

    if (findings.length === 0) {
      yield* Console.log("No likely pass-through wrappers found in changed files.");
      return;
    }
    yield* Console.log("Likely pass-through wrappers:");
    for (const finding of findings) {
      yield* Console.log(
        `${finding.file}:${finding.line} ${finding.wrapperName} -> ${finding.delegateCall}`,
      );
    }
  }),
).pipe(Command.withDescription("Find likely pass-through wrappers in changed files"));

if (import.meta.main) {
  runMain(Command.run(command, { version: "unversioned" }).pipe(withUsageDiagnostic));
}

function findTsJsPassThrough(path: string, text: string): Finding[] {
  const collectedFindings: Finding[] = [];

  const functionRe =
    /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)\s*\{\s*return\s+([A-Za-z_$][A-Za-z0-9_$.]*)\(([^)]*)\);?\s*\}/gu;

  const arrowRe =
    /(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>\s*([A-Za-z_$][A-Za-z0-9_$.]*)\(([^)]*)\);?/gu;

  for (const match of text.matchAll(functionRe)) {
    const finding = toTsJsFinding(path, text, match);
    if (finding) collectedFindings.push(finding);
  }
  for (const match of text.matchAll(arrowRe)) {
    const finding = toTsJsFinding(path, text, match);
    if (finding) collectedFindings.push(finding);
  }

  return collectedFindings;
}

function toTsJsFinding(path: string, text: string, match: RegExpMatchArray): Finding | null {
  const wrapperName = match[1];
  const rawWrapperParams = match[2];
  const delegateCall = match[3];
  const rawDelegateArgs = match[4];

  if (
    wrapperName === undefined ||
    rawWrapperParams === undefined ||
    delegateCall === undefined ||
    rawDelegateArgs === undefined
  )
    return null;

  const wrapperParams = parseTsParams(rawWrapperParams);
  const delegateArgs = parseCallArgs(rawDelegateArgs);

  if (wrapperName === delegateCall) return null;
  if (!sameArgs(wrapperParams, delegateArgs)) return null;

  const line = getLineNumber(text, match.index ?? 0);
  return { file: path, line, wrapperName, delegateCall };
}

function findRustPassThrough(path: string, text: string): Finding[] {
  const collectedFindings: Finding[] = [];
  const fnRe =
    /(?:pub\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:->\s*[^{]+)?\{\s*(?:return\s+)?([A-Za-z_][A-Za-z0-9_:]*)\(([^)]*)\);?\s*\}/gu;

  for (const match of text.matchAll(fnRe)) {
    const wrapperName = match[1];
    const delegateCall = match[3];
    const rawWrapperParams = match[2];
    const rawDelegateArgs = match[4];

    if (
      wrapperName === undefined ||
      rawWrapperParams === undefined ||
      delegateCall === undefined ||
      rawDelegateArgs === undefined
    )
      continue;

    const wrapperParams = parseRustParams(rawWrapperParams);
    const delegateArgs = parseCallArgs(rawDelegateArgs);

    if (wrapperName === delegateCall) continue;
    if (!sameArgs(wrapperParams, delegateArgs)) continue;

    const line = getLineNumber(text, match.index);
    collectedFindings.push({ file: path, line, wrapperName, delegateCall });
  }

  return collectedFindings;
}

function parseTsParams(rawParams: string): string[] {
  return rawParams
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => entry.replace(/^\.{3}/u, ""))
    .map((entry) => entry.replace(/\?.*$/u, ""))
    .map((entry) => entry.replace(/:.+$/u, ""))
    .map((entry) => entry.replace(/\s*=.+$/u, ""))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function parseRustParams(rawParams: string): string[] {
  return rawParams
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => entry.replace(/^mut\s+/u, ""))
    .map((entry) => entry.split(":")[0]?.trim() ?? "")
    .filter((entry) => entry !== "");
}

function parseCallArgs(rawArgs: string): string[] {
  return rawArgs
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => entry.replace(/^\.{3}/u, ""))
    .filter((entry) => /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(entry));
}

function sameArgs(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function getLineNumber(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}
