import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const script = new URL("./prune-stale-branches.ts", import.meta.url);
const confirm = ["--confirm-delete", "DELETE_STALE_BRANCHES"];

test("pruning lists all candidates and deletes only in confirmed delete mode", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "prune-skill-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pushes = join(root, "pushes");
  await writeFile(pushes, "");
  await writeFile(
    join(root, "git"),
    `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
switch (args[0]) {
  case "fetch":
  case "show-ref": break;
  case "rev-list": console.log(args.at(-1) === "origin/trunk...origin/old-ahead" ? "1 1" : "1 0"); break;
  case "push": appendFileSync(process.env.PUSHES, args.join(" ") + "\\n"); break;
  default: process.exitCode = 9;
}
`,
    { mode: 0o755 },
  );
  await writeFile(
    join(root, "gh"),
    `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "repo") {
  console.log("owner/repo");
} else if (args.includes("branch=spr/open")) {
  console.log(JSON.stringify({ data: { repository: { pullRequests: {
    nodes: [{ state: "OPEN", closedAt: null, mergedAt: null, headRepositoryOwner: { login: "owner" } }],
    pageInfo: { hasNextPage: false, endCursor: null },
  } } } }));
} else if (args.includes("branch=spr/unknown")) {
  console.log('{"data":null}');
} else if (args.includes("cursor=next") && process.env.BAD_PAGE === "true") {
  console.log('{"data":null}');
} else {
  const secondPage = args.includes("cursor=next");
  const names = secondPage ? ["old-two"] : ["old-one", "old-ahead", "trunk"];
  const nodes = names.map((name) => ({
    name,
    target: { pushedDate: "2000-01-01T00:00:00Z", oid: "ignored" },
  }));
  if (!secondPage) {
    nodes.push({ name: "spr/open", target: null }, { name: "spr/unknown", target: null });
  }
  console.log(JSON.stringify({ data: { repository: { refs: {
    nodes, pageInfo: { hasNextPage: !secondPage, endCursor: secondPage ? null : "next" },
  } } } }));
}
`,
    { mode: 0o755 },
  );

  function run(args: string[], badPage = false): SpawnSyncReturns<string> {
    const result = spawnSync(process.execPath, [script.pathname, "--main", "trunk", ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: root, PUSHES: pushes, BAD_PAGE: String(badPage) },
      timeout: 10_000,
    });
    assert.ifError(result.error);
    return result;
  }

  const dryRun = run(["--dry-run", ...confirm]);
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.match(
    dryRun.stdout,
    /Candidates to delete \(2\):[\s\S]*Would delete: old-one[\s\S]*Would delete: old-two/u,
  );
  assert.match(dryRun.stdout, /Skipped: old-ahead \([^\n]*reason ahead_of_main\)/u);
  assert.match(dryRun.stdout, /Skipped: trunk \([^\n]*reason main_branch\)/u);
  assert.match(dryRun.stdout, /Skipped: spr\/open \(last push unknown, reason spr_pr_open\)/u);
  assert.match(
    dryRun.stdout,
    /Skipped: spr\/unknown \(last push unknown, reason pr_lookup_failed\)/u,
  );
  assert.equal(await readFile(pushes, "utf8"), "");

  for (const args of [[], ["--confirm-delete", "wrong"]]) {
    const refused = run(args);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Refusing delete without explicit confirmation token/u);
  }
  assert.equal(await readFile(pushes, "utf8"), "");

  const invalidResponse = run(confirm, true);
  assert.equal(invalidResponse.status, 1);
  assert.match(invalidResponse.stderr, /Failed to parse GraphQL response/u);
  assert.equal(await readFile(pushes, "utf8"), "");

  const confirmed = run(confirm);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(confirmed.stdout, dryRun.stdout);
  assert.equal(
    await readFile(pushes, "utf8"),
    "push origin --delete old-one\npush origin --delete old-two\n",
  );
});
