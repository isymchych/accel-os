import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Option, Runtime, Schema } from "effect";
import { Argument, CliConfig, CliError, Command, Flag, GlobalFlag } from "effect/cli";

import { cases as suite } from "./cases/index.ts";
import type { EvalCase } from "./cases/types.ts";
import { grade, snapshot } from "./grade.ts";
import piPackage from "./node_modules/@earendil-works/pi-coding-agent/package.json" with { type: "json" };
import { executePi, makeInference, type Respond } from "./pi.ts";
import { config, fixtures, makeFixture, model, root, thinking } from "./sandbox.ts";

const runs = join(import.meta.dirname, ".runs");

function fingerprint(...paths: string[]): string {
  const hash = createHash("sha256");
  for (const path of paths)
    hash.update(path.slice(root.length)).update("\0").update(readFileSync(path));
  return hash.digest("hex");
}

function sources(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sources(path));
    else if (entry.isFile() && /\.(ts|md)$/u.test(path)) files.push(path);
  }
  return files.sort();
}

function metadata(): Record<string, string> {
  return {
    model: `openai-codex/${model}`,
    thinking,
    pi: piPackage.version,
    instructions: fingerprint(
      join(root, "ai/SYSTEM.md"),
      ...sources(join(root, "ai/skills")),
      ...sources(join(root, "ai/prompts")),
    ),
    runtime: fingerprint(
      join(config, "settings.json"),
      join(config, "runtime/launcher-args.ts"),
      join(config, "runtime/pi-launcher.ts"),
      ...sources(join(config, "extensions")),
      ...sources(join(config, "shared")),
      ...["grade", "pi", "sandbox", "inference"].map((name) =>
        join(import.meta.dirname, `${name}.ts`),
      ),
    ),
  };
}

export const runCases = Effect.fnUntraced(function* (
  cases: EvalCase[],
  respond: Respond,
  directory: string = runs,
) {
  const id = randomUUID();
  const path = join(directory, `${id}.json`);
  const configuration = yield* Effect.try(metadata);
  const results: { id: string; status: string }[] = [];
  yield* Effect.try(() => mkdirSync(directory, { recursive: true, mode: 0o700 }));
  yield* Console.log(`Run ${id}`);
  for (const test of cases) {
    const started = Date.now();
    const fixture = yield* Effect.try(() =>
      fingerprint(...test.files.map((file) => join(fixtures, file))),
    );
    const version = createHash("sha256")
      .update(JSON.stringify([test, fixture]))
      .digest("hex");
    const result = yield* Effect.gen(function* () {
      const { work, temp } = yield* makeFixture(test.files);
      const initial = yield* Effect.try(() => snapshot(work));
      const executed = yield* executePi(work, temp, test.prompt, respond);
      if ("failure" in executed) return { ...executed, status: "ERROR" };
      const { toolOutput, ...trace } = executed;
      const checks = yield* Effect.try(() =>
        grade(work, test.expect, trace.tools, initial, toolOutput),
      );
      const status = checks.failure ? "FAIL" : test.review.length ? "REVIEW" : "PASS";
      return { ...trace, ...checks, status };
    }).pipe(
      Effect.scoped,
      Effect.catch((error) => Effect.succeed({ status: "ERROR", failure: diagnostic(error) })),
    );
    const durationMs = Date.now() - started;
    const entry = { ...test, fixture, version, ...result, durationMs };
    results.push(entry);
    yield* Effect.try(() => {
      writeFileSync(path, JSON.stringify({ configuration, results }, null, 2) + "\n", {
        mode: 0o600,
      });
    });
    yield* Console.log(`${result.status} ${test.id} | ${durationMs}ms | ${usage(result)}`);
    if (result.failure) yield* Console.log(result.failure);
    if ("parserCheck" in result) yield* Console.log(parserEvidence(result.parserCheck));
    if ("rcaObserved" in result && test.expect.kind === "read-only") {
      const routing = routingEvidence(test.expect.rca, result.rcaObserved);
      if (routing) yield* Console.log(routing);
    }
    if (result.status === "ERROR") break;
  }
  yield* Console.log(`Evidence and review criteria: ${path}`);
  return results.some((r) => r.status === "FAIL" || r.status === "ERROR");
});

const runSchema = Schema.Struct({
  configuration: Schema.Record(Schema.String, Schema.String),
  results: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      version: Schema.String,
      status: Schema.Literals(["PASS", "FAIL", "REVIEW", "ERROR"]),
      durationMs: Schema.Number,
      requests: Schema.optionalKey(Schema.Number),
      tokens: Schema.optionalKey(Schema.Number),
      tokenUsage: Schema.optionalKey(
        Schema.Struct({
          input: Schema.Number,
          output: Schema.Number,
          cacheRead: Schema.Number,
          cacheWrite: Schema.Number,
        }),
      ),
      failure: Schema.optionalKey(Schema.String),
      parserCheck: Schema.optionalKey(
        Schema.Union([
          Schema.Struct({ status: Schema.Literal("passed") }),
          Schema.Struct({
            status: Schema.Literals(["failed", "skipped"]),
            reason: Schema.String,
          }),
        ]),
      ),
      tools: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ toolName: Schema.String, isError: Schema.optionalKey(Schema.Boolean) }),
        ),
      ),
      expect: Schema.optionalKey(Schema.Struct({ rca: Schema.optionalKey(Schema.Boolean) })),
      rcaObserved: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
const decodeRun = Schema.decodeUnknownSync(Schema.fromJsonString(runSchema));

function load(id: string): typeof runSchema.Type {
  if (!/^[a-f0-9-]{36}$/u.test(id)) throw new Error("Expected a saved run ID");
  return decodeRun(readFileSync(join(runs, `${id}.json`), "utf8"));
}

type SavedResult = (typeof runSchema.Type)["results"][number];

function usage(
  result: Pick<SavedResult, "requests" | "tokens" | "tokenUsage"> & { status: string },
): string {
  const { requests, tokens, tokenUsage } = result;
  const breakdown = tokenUsage
    ? ` [input ${tokenUsage.input}, output ${tokenUsage.output}, cache read ${tokenUsage.cacheRead}, cache write ${tokenUsage.cacheWrite}]`
    : "";
  const partial = tokens !== undefined && result.status === "ERROR" ? " (partial)" : "";
  return `${requests ?? "?"} requests | ${tokens ?? "?"} tokens${partial}${breakdown}`;
}

function routingEvidence(
  expected: boolean | undefined,
  observed: boolean | undefined,
): string | undefined {
  if (expected === undefined) return undefined;
  const observation = observed === undefined ? "unknown" : observed ? "observed" : "not observed";
  return `RCA: ${expected ? "expected" : "not expected"}, ${observation}`;
}

function parserEvidence(check: NonNullable<SavedResult["parserCheck"]>): string {
  return `Parser checks: ${check.status}${"reason" in check ? ` — ${check.reason}` : ""}`;
}

function showResult(label: string, result: SavedResult): void {
  console.log(`  ${label}: ${result.status} | ${result.durationMs}ms | ${usage(result)}`);
  const routing = routingEvidence(result.expect?.rca, result.rcaObserved);
  if (routing) console.log(`    ${routing}`);
  if (result.failure) console.log(`    Failure: ${result.failure}`);
  if (result.parserCheck) console.log(`    ${parserEvidence(result.parserCheck)}`);
  const tools = result.tools?.map(({ toolName, isError }) =>
    isError === undefined ? `${toolName} (unfinished)` : isError ? `${toolName} (error)` : toolName,
  );
  console.log(`    Tools: ${tools ? tools.join(" → ") || "none" : "unknown"}`);
}

function compare(before: string, after: string): void {
  const a = load(before);
  const b = load(after);
  for (const key of new Set([...Object.keys(a.configuration), ...Object.keys(b.configuration)])) {
    if (a.configuration[key] !== b.configuration[key]) console.warn(`Changed: ${key}`);
  }
  for (const id of new Set([...a.results, ...b.results].map((r) => r.id))) {
    const left = a.results.find((r) => r.id === id);
    const right = b.results.find((r) => r.id === id);
    if (left && right && left.version !== right.version) console.warn(`Changed case: ${id}`);
    console.log(`${id}:`);
    if (left) showResult("Baseline", left);
    else console.log("  Baseline: missing");
    if (right) showResult("Candidate", right);
    else console.log("  Candidate: missing");
  }
}

const evaluate = Effect.fnUntraced(function* (selector: string | undefined, live: boolean) {
  if (live && selector === undefined)
    yield* Effect.fail(new Error("Select a case, group, or all before using --run"));
  const selected = suite.filter(
    (c) =>
      selector === undefined ||
      selector === "all" ||
      c.id === selector ||
      c.id.split(".")[0] === selector,
  );
  if (!selected.length) yield* Effect.fail(new Error(`Unknown selection: ${selector}`));
  yield* Console.log(selected.map((c) => c.id).join("\n"));
  yield* Console.log(
    `${selected.length} trial${selected.length === 1 ? "" : "s"} · openai-codex/${model} · ${thinking}`,
  );
  if (!live) {
    yield* Console.log("Preview only. Use just eval-ai <case|group|all> --run for live inference.");
    return;
  }
  const respond = yield* makeInference;
  if (yield* runCases(selected, respond)) process.exitCode = 1;
}, Effect.scoped);

const command = Command.make(
  "eval-ai",
  {
    selector: Argument.String("case|group|all").pipe(Argument.optional),
    live: Flag.Boolean("run").pipe(Flag.withoutNegation, Flag.withDefault(false)),
  },
  ({ selector, live }) => evaluate(Option.getOrUndefined(selector), live),
).pipe(
  Command.withSubcommands([
    Command.make(
      "compare",
      { baseline: Argument.String("baseline"), candidate: Argument.String("candidate") },
      ({ baseline, candidate }) =>
        Effect.try(() => {
          compare(baseline, candidate);
        }),
    ),
  ]),
);

function diagnostic(error: unknown): string {
  if (error instanceof Error && error.name === "UnknownError" && error.cause !== undefined) {
    return diagnostic(error.cause);
  }
  return error instanceof Error ? error.message : String(error);
}

if (import.meta.main) {
  NodeRuntime.runMain(
    Command.run(command, { version: "unversioned" }).pipe(
      Effect.tapError((error) =>
        CliError.isCliError(error) ? Effect.void : Console.error(diagnostic(error)),
      ),
      Effect.provide(CliConfig.layer({ builtIns: [GlobalFlag.Help] })),
      Effect.provide(NodeServices.layer),
    ),
    {
      disableErrorReporting: true,
      teardown: (exit) => {
        Runtime.defaultTeardown(exit, (code) => {
          // Scopes (including credential writes) have settled. A provider socket
          // awaiting its peer's close handshake must not keep the CLI alive.
          process.stdout.write("", () => {
            process.stderr.write("", () => {
              process.exit(code === 0 ? process.exitCode : code);
            });
          });
        });
      },
    },
  );
}
