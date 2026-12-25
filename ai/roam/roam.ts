import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const runtime = fileURLToPath(new URL("./runtime", import.meta.url));
// Roam stores the vault key beside the instance, so both belong under runtime/.
const instance = `${runtime}/instance`;
const cli = fileURLToPath(new URL("./node_modules/.bin/pi-roam", import.meta.url));
const args = process.argv.slice(2);
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: fileURLToPath(new URL("../gitconfig", import.meta.url)),
};

function run(command: string, commandArgs: string[], capture = false): SpawnSyncReturns<string> {
  const result = spawnSync(command, commandArgs, {
    env,
    encoding: "utf8",
    stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${command} stopped by ${result.signal}`);
  return result;
}

function openRoam(forceLogin: boolean): number {
  const start = run(cli, ["--dir", instance, "start"], true);
  if (start.status !== 0) return start.status ?? 1;

  const port = start.stdout.match(/^Pi Roam on .+, port (\d+)(?:\.|$)/mu)?.[1];
  if (!port) throw new Error("could not read Roam's port; run roam status");

  const profile = `${runtime}/chromium`;
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const bootstrapped = `${profile}/.roam-bootstrapped`;
  const redirect = `${profile}/.roam-login.html`;
  const origin = `http://127.0.0.1:${port}`;

  const login = forceLogin || !existsSync(bootstrapped);
  let url = origin;
  if (login) {
    const ownerLink = start.stdout.match(
      /http:\/\/127\.0\.0\.1:\d+\/_pi-roam\/sign-in\/owner\/#[a-zA-Z0-9_-]+/u,
    )?.[0];
    if (!ownerLink?.startsWith(`${origin}/`)) throw new Error("could not read Roam's sign-in link");
    // Keep the one-time token out of terminal output and Chromium's process arguments.
    writeFileSync(
      redirect,
      `<meta charset="utf-8"><script>location.replace(${JSON.stringify(ownerLink)})</script>`,
      { mode: 0o600 },
    );
    url = pathToFileURL(redirect).href;
  } else {
    rmSync(redirect, { force: true });
  }

  const { status } = run("chromium", [`--user-data-dir=${profile}`, `--app=${url}`]);
  if (status === 0 && login) writeFileSync(bootstrapped, "", { mode: 0o600 });
  return status ?? 1;
}

try {
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const login = args.length === 1 && args[0] === "login";
  process.exitCode =
    args.length === 0 || login
      ? openRoam(login)
      : (run(cli, ["--dir", instance, ...args]).status ?? 1);
} catch (error) {
  console.error(`roam: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
