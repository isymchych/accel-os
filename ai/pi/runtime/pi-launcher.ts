import { constants } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const supersededTools = "write,grep,find,ls";

interface PiLaunchOptions {
  discoverExtensions?: boolean;
}

export function buildPiArgs(
  accelOs: string,
  extensions: readonly string[],
  { discoverExtensions = false }: PiLaunchOptions = {},
): string[] {
  const prompt = path.join(accelOs, "ai", "SYSTEM.md");
  // An explicit empty append keeps Pi from discovering APPEND_SYSTEM.md.
  const args = ["--system-prompt", prompt, "--append-system-prompt", ""];
  if (!discoverExtensions) args.unshift("--no-extensions");
  for (const extension of extensions) {
    args.push(
      "--extension",
      extension.startsWith("builtin:")
        ? extension
        : path.join(accelOs, "ai", "pi", "extensions", extension, "index.ts"),
    );
  }
  args.push("--exclude-tools", supersededTools);
  return args;
}

async function hasSnip(): Promise<boolean> {
  const home = process.env["HOME"];
  if (home === undefined) return false;
  try {
    await access(path.join(home, ".local", "bin", "snip"), constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function launchPi(
  accelOs: string,
  preset: readonly string[],
  passthrough: readonly string[],
  options?: PiLaunchOptions,
): Promise<void> {
  // Isolate Pi and tools it launches from the workstation's global Git configuration.
  process.env["GIT_CONFIG_GLOBAL"] = path.join(accelOs, "ai", "pi", "gitconfig");

  const extensions =
    preset.includes("snip") && !(await hasSnip())
      ? preset.filter((name) => name !== "snip")
      : preset;
  const { main } = await import("@earendil-works/pi-coding-agent");
  await main([...buildPiArgs(accelOs, extensions, options), ...passthrough]);
}
