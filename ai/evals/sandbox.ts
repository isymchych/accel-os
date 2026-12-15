import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { Effect, FileSystem } from "effect";

import { parseLauncherArgs } from "../pi/runtime/launcher-args.ts";
import { buildPiArgs } from "../pi/runtime/pi-launcher.ts";
import settings from "../pi/settings.json" with { type: "json" };
import type { ParserCheck } from "./cases/types.ts";

export const root = resolve(import.meta.dirname, "../..");
export const config = join(root, "ai/pi");
export const fixtures = join(import.meta.dirname, "fixtures");
export const model = settings.defaultModel;
export const { transport } = settings;
export const thinking =
  new Map(Object.entries(settings.modelThinkingLevels)).get(
    `${settings.defaultProvider}/${model}`,
  ) ?? settings.defaultThinkingLevel;

function sandbox(work: string, writable: boolean): string[] {
  return [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    "--clearenv",
    "--setenv",
    "HOME",
    "/home/pi",
    "--setenv",
    "PATH",
    "/runtime:/usr/bin",
    "--ro-bind",
    "/usr",
    "/usr",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib",
    "/lib64",
    "--ro-bind",
    process.execPath,
    "/runtime/node",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--dir",
    "/home/pi",
    writable ? "--bind" : "--ro-bind",
    work,
    "/work",
    "--chdir",
    "/work",
  ];
}

export async function piArgs(work: string, temp: string, prompt: string): Promise<string[]> {
  if (settings.defaultProvider !== "openai-codex") throw new Error("Expected openai-codex");
  const launcher = await buildPiArgs("/app", parseLauncherArgs([]).codeNavigation);
  // Do not load integrations that advertise external access or need host-only binaries.
  const args = launcher.filter((arg, index) => {
    const extension = arg === "--extension" ? launcher[index + 1] : arg;
    return !extension?.match(/^builtin:mcp$|\/(snip|openai-codex)\/index\.ts$/u);
  });
  writeFileSync(
    join(temp, "settings.json"),
    JSON.stringify({
      ...settings,
      retry: { enabled: false },
    }),
  );
  const resources = [
    "node_modules/.pnpm",
    "packages/shared",
    "ai/SYSTEM.md",
    "ai/pi/node_modules",
    "ai/pi/extensions",
    "ai/pi/shared",
    "ai/pi/package.json",
    "ai/pi/runtime",
    "ai/skills",
    "ai/prompts",
    "ai/evals/node_modules",
    "ai/evals/package.json",
    "ai/evals/inference.ts",
  ];
  return [
    ...sandbox(work, true),
    ...resources.flatMap((path) => ["--ro-bind", join(root, path), `/app/${path}`]),
    "--ro-bind",
    join(temp, "settings.json"),
    "/profile/settings.json",
    "--symlink",
    "/app/ai/skills",
    "/profile/skills",
    "--symlink",
    "/app/ai/prompts",
    "/profile/prompts",
    "--setenv",
    "PI_CODING_AGENT_DIR",
    "/profile",
    "--setenv",
    "ACCEL_OS",
    "/app",
    "--setenv",
    "GIT_CONFIG_GLOBAL",
    "/dev/null",
    "--",
    "node",
    "/app/ai/pi/node_modules/@earendil-works/pi-coding-agent/dist/cli.js",
    ...args,
    "--extension",
    "/app/ai/evals/inference.ts",
    "--offline",
    "--mode",
    "json",
    "--no-session",
    "--provider",
    "openai-codex",
    "--model",
    model,
    "--thinking",
    thinking,
    prompt,
  ];
}

// Never import agent-written code on the host. A distinct sandbox gets no Pi
// resources, writable fixture, network, or inference channel.
export function checkParser(work: string, examples: ParserCheck[]): string | undefined {
  const timeoutSeconds = 5;
  const checks = `
    import assert from "node:assert/strict";
    console.log("started");
    const { parseTags } = await import("./parser.ts");
    for (const c of ${JSON.stringify(examples)}) {
      if ("throws" in c) assert.throws(() => parseTags(c.input), {message:c.throws});
      else assert.deepEqual(parseTags(c.input), c.expected);
    }
    console.log("passed");
  `;
  const result = spawnSync(
    "/usr/bin/bwrap",
    [...sandbox(work, false), "--", "node", "--input-type=module", "-e", checks],
    {
      encoding: "utf8",
      timeout: timeoutSeconds * 1000,
      env: {},
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const started = result.stdout?.startsWith("started\n");
  if (result.error) {
    if (started && "code" in result.error && result.error.code === "ETIMEDOUT")
      return `Parser checks timed out after ${timeoutSeconds} seconds`;
    throw result.error;
  }
  if (!started) throw new Error(`Parser sandbox failed: ${result.stderr}`);
  if (result.status !== 0 || !result.stdout.endsWith("passed\n")) {
    return result.stderr.slice(0, 600) || "Parser checks did not complete";
  }
  return undefined;
}

export const makeFixture = Effect.fnUntraced(function* (files: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "pi-eval-" });
  const work = join(temp, "work");
  yield* fs.makeDirectory(work);
  for (const file of files) yield* fs.copyFile(join(fixtures, file), join(work, basename(file)));
  return { work, temp };
});
