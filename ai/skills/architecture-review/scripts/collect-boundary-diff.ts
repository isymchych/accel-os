import { Console, Effect } from "effect";
import { Command } from "effect/cli";

import { runMain, withUsageDiagnostic } from "../../lib/cli.ts";
import { reviewCommand, runReviewDiff } from "./review_mode.ts";

type BoundaryFinding = {
  file: string;
  change: "added" | "removed";
  kind: "export" | "entrypoint";
  line: string;
};

const command = reviewCommand(
  "collect-boundary-diff.ts",
  Effect.fnUntraced(function* (mode) {
    const diff = yield* runReviewDiff(mode, ["--unified=0"]);
    if (diff === "") {
      yield* Console.log("No diff.");
      return;
    }

    const findings = collectBoundaryFindings(diff);
    if (findings.length === 0) {
      yield* Console.log("No boundary-level interface changes detected.");
      return;
    }

    yield* Console.log("Boundary changes:");
    for (const [file, entries] of Map.groupBy(findings, (finding) => finding.file)) {
      yield* Console.log(`\n${file}`);
      for (const entry of entries) {
        const marker = entry.change === "added" ? "+" : "-";
        yield* Console.log(`  ${marker} [${entry.kind}] ${entry.line}`);
      }
    }
  }),
).pipe(Command.withDescription("Summarize boundary-level interface changes in a Git diff"));

if (import.meta.main) {
  runMain(Command.run(command, { version: "unversioned" }).pipe(withUsageDiagnostic));
}

function collectBoundaryFindings(diffText: string): BoundaryFinding[] {
  const lines = diffText.split("\n");
  const collectedFindings: BoundaryFinding[] = [];
  let currentFile = "";

  for (const line of lines) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice("+++ b/".length).trim();
      continue;
    }
    if (!line.startsWith("+") && !line.startsWith("-")) continue;
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (currentFile === "" || currentFile === "/dev/null") continue;

    const change: "added" | "removed" = line.startsWith("+") ? "added" : "removed";
    const content = line.slice(1).trim();
    if (content === "") continue;

    if (isBoundaryExport(content)) {
      collectedFindings.push({ file: currentFile, change, kind: "export", line: content });
      continue;
    }

    if (isEntrypointChange(currentFile, content)) {
      collectedFindings.push({ file: currentFile, change, kind: "entrypoint", line: content });
    }
  }

  return collectedFindings;
}

function isBoundaryExport(content: string): boolean {
  if (/^export\s+/u.test(content)) return true;
  if (/^export\s*\{/u.test(content)) return true;
  if (/^module\.exports\s*=/u.test(content)) return true;
  if (/^exports\.[A-Za-z0-9_$]+\s*=/u.test(content)) return true;
  if (/^pub(\([^)]*\))?\s+/u.test(content)) return true;
  return false;
}

function isEntrypointChange(file: string, content: string): boolean {
  if (file.endsWith("package.json")) {
    return /"(exports|main|module|types)"\s*:/u.test(content);
  }

  const entrypointSuffixes = [
    "index.ts",
    "index.tsx",
    "index.js",
    "index.jsx",
    "mod.rs",
    "lib.rs",
    "main.rs",
  ];
  return entrypointSuffixes.some((suffix) => file.endsWith(suffix));
}
