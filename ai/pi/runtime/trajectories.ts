/** Summarize recorded Pi events in file order, including all branches, without replaying sessions. */
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { Type } from "typebox";
import { Value } from "typebox/value";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    limit: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
if (values.help) {
  console.log(`Usage: pnpm exec node ai/pi/runtime/trajectories.ts [--limit N] [file.jsonl | directory]
Defaults to ai/pi/sessions recursively. Limit selects the N most recently modified files.
Counts recorded events across all branches, not unique work across forks.
Tokens cover assistant messages only. Tool bytes count UTF-8 text, excluding images and details.
Each errored result counts once by diagnostic text, including errors surfaced by Codemode.
Failure sessions count distinct files per category. Command failures include expected nonzero exits.
Repeated Srcwalk hints reset at each compaction and file boundary.`);
  process.exit(0);
}
const limit = values.limit === undefined ? undefined : Number(values.limit);
if (
  positionals.length > 1 ||
  (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
) {
  throw new Error("Expected at most one path and a positive integer limit. See --help.");
}

async function sessionFiles(path: string): Promise<string[]> {
  if ((await stat(path)).isFile()) return [path];
  const entries = await readdir(path, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => join(entry.parentPath, entry.name));
  if (files.length === 0) throw new Error("No session JSONL files found");
  if (limit === undefined || limit >= files.length) return files;
  const dated = await Promise.all(
    files.map(async (file) => ({ file, time: (await stat(file)).mtimeMs })),
  );
  return dated
    .sort((a, b) => b.time - a.time)
    .slice(0, limit)
    .map(({ file }) => file);
}

const tokens = Type.Integer({ minimum: 0 });
const truncatedDetails = Type.Object({
  truncation: Type.Object({ truncated: Type.Literal(true) }),
});
const readDetails = Type.Object({
  targets: Type.Array(Type.Object({ truncated: Type.Optional(Type.Boolean()) })),
});
const usage = Type.Object({ input: tokens, output: tokens, cacheRead: tokens, cacheWrite: tokens });
const assistant = Type.Object({
  model: Type.String(),
  usage,
  content: Type.Array(Type.Object({ type: Type.String() })),
});
const result = Type.Object({
  toolName: Type.String(),
  isError: Type.Boolean(),
  content: Type.Array(Type.Object({ type: Type.String(), text: Type.Optional(Type.String()) })),
  details: Type.Optional(Type.Unknown()),
});
const entry = Type.Object({
  type: Type.String(),
  message: Type.Optional(Type.Object({ role: Type.String() })),
});

const totals = {
  userMessages: 0,
  compactions: 0,
  srcwalkHints: 0,
  repeatedHints: 0,
  skippedLines: 0,
};
const models = new Map<
  string,
  {
    messages: number;
    toolCalls: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  }
>();
const tools = new Map<
  string,
  { results: number; errors: number; textBytes: number; truncated: number }
>();

const failures = {
  incompatibleArguments: { occurrences: 0, sessions: 0 },
  patchContextMismatch: { occurrences: 0, sessions: 0 },
  commandTimeout: { occurrences: 0, sessions: 0 },
  scriptSyntaxOrTypeError: { occurrences: 0, sessions: 0 },
  otherCommandFailure: { occurrences: 0, sessions: 0 },
  unclassified: { occurrences: 0, sessions: 0 },
};
type Failure = keyof typeof failures;

function isSrcwalkArgumentError(text: string): boolean {
  return (
    /^srcwalk_\w+ .*(only when kind|cannot be combined|requires detailed|apply only to direct callers)/u.test(
      text,
    ) ||
    /^(error|hint): .*does not (support|accept a comma-separated)/mu.test(text) ||
    /^error: .*supports (.*not --(filter|as)|--scope and --budget only)/mu.test(text) ||
    /^error: unexpected argument/mu.test(text)
  );
}

function classifyFailure(tool: string, output: string): Failure {
  let text = output;
  // Codemode may emit unrelated tool output before the script exception.
  if (tool === "codemode") {
    const exception = /^Script error:\s*(.*)/msu.exec(output)?.[1];
    if (!exception) return "unclassified";
    if (/^(SyntaxError|TypeError):/u.test(exception)) return "scriptSyntaxOrTypeError";
    text = exception.replace(/^Error:\s*/u, "");
  }
  if (text.startsWith("Validation failed for tool ")) return "incompatibleArguments";
  if (
    tool === "apply_patch" ||
    (tool === "codemode" && text.startsWith("apply_patch preflight failed"))
  ) {
    return text.includes("Failed to find expected lines in ")
      ? "patchContextMismatch"
      : "unclassified";
  }
  if (tool.startsWith("srcwalk_") || (tool === "codemode" && text.startsWith("srcwalk"))) {
    if (isSrcwalkArgumentError(text)) return "incompatibleArguments";
    return text.startsWith("srcwalk command failed") ? "otherCommandFailure" : "unclassified";
  }
  if (tool === "bash" || tool === "codemode") {
    if (/^Command timed out after \d+(?:\.\d+)? seconds/mu.test(text)) return "commandTimeout";
    if (/^Command exited with code \d+/mu.test(text)) return "otherCommandFailure";
  }
  return "unclassified";
}

async function analyze(file: string): Promise<void> {
  const hints = new Set<string>();
  const seenFailures = new Set<Failure>();
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      totals.skippedLines += 1;
      continue;
    }
    if (!Value.Check(entry, event) || (event.type === "message" && !event.message)) {
      totals.skippedLines += 1;
      continue;
    }
    if (event.type === "compaction") {
      totals.compactions += 1;
      hints.clear();
    }
    if (event.type !== "message") continue;
    const message = event.message;
    if (message?.role === "user") totals.userMessages += 1;
    if (message?.role === "assistant") {
      if (!Value.Check(assistant, message)) {
        totals.skippedLines += 1;
        continue;
      }
      const stats = models.get(message.model) ?? {
        messages: 0,
        toolCalls: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      };
      stats.messages += 1;
      stats.toolCalls += message.content.filter((block) => block.type === "toolCall").length;
      stats.input += message.usage.input;
      stats.output += message.usage.output;
      stats.cacheRead += message.usage.cacheRead;
      stats.cacheWrite += message.usage.cacheWrite;
      models.set(message.model, stats);
    }
    if (message?.role === "toolResult") recordResult(message, hints, seenFailures);
  }
  for (const failure of seenFailures) failures[failure].sessions += 1;
}

function recordResult(message: unknown, hints: Set<string>, seenFailures: Set<Failure>): void {
  if (!Value.Check(result, message)) {
    totals.skippedLines += 1;
    return;
  }
  const stats = tools.get(message.toolName) ?? {
    results: 0,
    errors: 0,
    textBytes: 0,
    truncated: 0,
  };
  stats.results += 1;
  if (message.isError) {
    stats.errors += 1;
    const text = message.content.map((block) => block.text).join("\n");
    const failure = classifyFailure(message.toolName, text);
    failures[failure].occurrences += 1;
    seenFailures.add(failure);
  }
  if (
    Value.Check(truncatedDetails, message.details) ||
    (message.toolName === "read" &&
      Value.Check(readDetails, message.details) &&
      message.details.targets.some((target) => target.truncated))
  )
    stats.truncated += 1;
  for (const block of message.content) {
    if (block.type !== "text" || !block.text) continue;
    stats.textBytes += Buffer.byteLength(block.text);
    if (
      message.toolName === "bash" &&
      block.text.startsWith("Hint: for code exploration, prefer srcwalk tools here:")
    ) {
      totals.srcwalkHints += 1;
      if (hints.has(block.text)) totals.repeatedHints += 1;
      hints.add(block.text);
    }
  }
  tools.set(message.toolName, stats);
}

const files = await sessionFiles(positionals[0] ?? join(import.meta.dirname, "../sessions"));
for (const file of files) await analyze(file);
console.log(
  JSON.stringify(
    {
      files: files.length,
      ...totals,
      failures,
      models: Object.fromEntries(models),
      tools: Object.fromEntries(tools),
    },
    null,
    2,
  ),
);
