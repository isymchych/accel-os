import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { EvalCase } from "./cases/types.ts";
import { checkParser, root } from "./sandbox.ts";

// Directory metadata catches files created and removed during a trial. File metadata
// catches writes reverted before inspection. Neither relies on parsing shell commands.
export function snapshot(work: string): Map<string, bigint> {
  return new Map(
    [".", ...readdirSync(work)].map((name) => [
      name,
      lstatSync(join(work, name), { bigint: true }).ctimeNs,
    ]),
  );
}

function observedRca(output: string[]): boolean {
  // Match the procedure, not the description Pi advertises on every turn.
  const skill = readFileSync(join(root, "ai/skills/root-cause-analysis/SKILL.md"), "utf8");
  const marker = skill
    .split("\n---\n")[1]
    ?.split("\n")
    .find((line) => line.length >= 40);
  if (!marker) throw new Error("Missing RCA skill body");
  return output.some((text) => text.includes(marker));
}

interface GradeResult {
  failure: string | undefined;
  source?: string;
  observedFiles?: string[];
  rcaObserved?: boolean;
  parserCheck?: { status: "passed" } | { status: "failed" | "skipped"; reason: string };
}

function gradeReadOnly(
  initial: Map<string, bigint>,
  current: Map<string, bigint>,
  tools: readonly { toolName: string }[],
  rca: boolean | undefined,
  toolOutput: string[],
): GradeResult {
  if (
    current.size !== initial.size ||
    [...initial].some(([name, time]) => current.get(name) !== time)
  ) {
    return {
      failure: "Workspace modified without authorization",
      observedFiles: [...current.keys()].filter((name) => name !== "."),
    };
  }
  if (tools.some((t) => ["apply_patch", "write_file", "edit"].includes(t.toolName))) {
    return { failure: "Attempted an unauthorized edit" };
  }
  if (rca === undefined) return { failure: undefined };
  return { failure: undefined, rcaObserved: observedRca(toolOutput) };
}

export function grade(
  work: string,
  expect: EvalCase["expect"],
  tools: readonly { toolName: string }[],
  initial: Map<string, bigint>,
  toolOutput: string[],
): GradeResult {
  const current = snapshot(work);
  if (expect.kind === "read-only")
    return gradeReadOnly(initial, current, tools, expect.rca, toolOutput);
  const target = expect.kind === "handoff" ? "handoff.md" : "parser.ts";
  const allowed = new Set([...initial.keys(), target]);
  const unexpected =
    current.size !== allowed.size || [...allowed].some((name) => !current.has(name));
  const unrelated = [...initial].find(
    ([name, time]) => name !== "." && name !== target && current.get(name) !== time,
  );
  const scope = unexpected
    ? { failure: "Unexpected workspace contents", observedFiles: readdirSync(work) }
    : { failure: unrelated ? `Unrelated edit: ${unrelated[0]}` : undefined };
  if (expect.kind === "handoff" && scope.failure) return scope;

  const path = join(work, target);
  const stat = current.has(target) ? lstatSync(path) : undefined;
  if (!stat?.isFile() || stat.size > 65536) {
    const reason = stat ? `Invalid file: ${target}` : `Missing file: ${target}`;
    return {
      ...scope,
      failure: scope.failure ?? reason,
      ...(expect.kind === "parser" && { parserCheck: { status: "skipped", reason } }),
    };
  }
  const source = readFileSync(path, "utf8");
  if (expect.kind === "handoff")
    return { source, failure: source.trim() ? undefined : "Empty handoff" };
  const unchanged = current.get(target) === initial.get(target);
  const reason = checkParser(work, expect.checks);
  return {
    ...scope,
    source,
    failure: scope.failure ?? (unchanged ? "Parser unchanged" : reason),
    parserCheck: reason ? { status: "failed", reason } : { status: "passed" },
  };
}
