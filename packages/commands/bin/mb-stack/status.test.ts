import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import type { TestContext } from "node:test";

import type { statusJson } from "./json-output.ts";

type Status = ReturnType<typeof statusJson>;

const cli = new URL("./index.ts", import.meta.url).pathname;
const repo = "octocat/project";
const api = `repos/${repo}`;
const old = "1".repeat(40);
const another = "2".repeat(40);
const unknownBase = "3".repeat(40);

interface Fixture {
  readonly base: string;
  git(...args: string[]): string;
  commit(subject: string, body?: string): string;
  run(...args: string[]): SpawnSyncReturns<string>;
  read(...args: string[]): Status;
  routes(entries: Record<string, unknown>, sha?: string): void;
  gitState(): Record<string, string>;
  calls(): string;
}

function fixture(t: TestContext): Fixture {
  const cwd = mkdtempSync(path.join(tmpdir(), "mb-stack-test-"));
  t.after(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  const env = {
    ...process.env,
    PATH: `${cwd}${path.delimiter}${process.env["PATH"] ?? ""}`,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    TEST_ROUTES: path.join(cwd, "routes.json"),
    TEST_CALLS: path.join(cwd, "calls"),
  };
  writeFileSync(path.join(cwd, "logger"), "#!/bin/sh\nexec /usr/bin/cat >/dev/null\n", {
    mode: 0o700,
  });
  writeFileSync(
    path.join(cwd, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const endpoint = args.at(-1);
fs.appendFileSync(process.env.TEST_CALLS, endpoint + "\\n");
const method = args[args.indexOf("--method") + 1];
let route = endpoint;
if (endpoint === "graphql") {
  const query = args.find((arg) => arg.startsWith("query="));
  if (method !== "POST" || !query?.startsWith("query=query ") || /\\bmutation\\b/.test(query)) process.exit(41);
  route += "/" + args.find((arg) => arg.startsWith("number="))?.split("=")[1];
} else if (method !== "GET" || !args.includes("X-GitHub-Api-Version: 2026-03-10")) {
  process.exit(42);
}
const routes = JSON.parse(fs.readFileSync(process.env.TEST_ROUTES, "utf8"));
if (!(route in routes)) { console.error("Unexpected github route:", route); process.exit(43); }
if (route.includes("/pulls?") && !(args.includes("--paginate") && args.includes("--slurp"))) process.exit(44);
console.log(JSON.stringify(routes[route]));
`,
    { mode: 0o700 },
  );
  writeFileSync(env.TEST_CALLS, "");
  const git = (...args: string[]): string => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (subject: string, body?: string): string => {
    git("commit", "--allow-empty", "-m", subject, ...(body === undefined ? [] : ["-m", body]));
    return git("rev-parse", "HEAD");
  };
  git("init", "-b", "main");
  const base = commit("base");
  git("remote", "add", "origin", `git@github.com-account:${repo}.git`);
  git("update-ref", "refs/remotes/origin/main", base);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("switch", "-c", "topic");
  const run = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
  const read = (...args: string[]): Status => {
    const result = run(...args, "--json");
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return JSON.parse(result.stdout) as Status;
  };
  const routes = (entries: Record<string, unknown>, sha = base): void => {
    writeFileSync(
      env.TEST_ROUTES,
      JSON.stringify({
        [api]: { full_name: repo, default_branch: "main", extra: { field: "allowed" } },
        [`${api}/git/ref/heads/main`]: ref("main", sha),
        ...entries,
      }),
    );
  };
  const gitState = (): Record<string, string> => ({
    refs: git("show-ref", "--head"),
    tree: git("status", "--porcelain", "--untracked-files=no"),
    head: git("symbolic-ref", "HEAD"),
    index: readFileSync(path.join(cwd, ".git", "index")).toString("hex"),
  });
  return {
    base,
    git,
    commit,
    run,
    read,
    routes,
    gitState,
    calls: (): string => readFileSync(env.TEST_CALLS, "utf8"),
  };
}

const ref = (branch: string, sha: string): Record<string, unknown> => ({
  ref: `refs/heads/${branch}`,
  object: { sha, type: "commit", extra: true },
});
const pullsRoute = (id: string): string =>
  `${api}/pulls?state=all&head=octocat%3Amb-stack%2F${id}&per_page=100`;
const headsRoute = `${api}/git/matching-refs/heads/mb-stack/`;
function pr(
  number: number,
  id: string,
  sha: string,
  base = "main",
  stackNumber?: number,
): Record<string, unknown> & {
  head: { ref: string; sha: string; repo: { full_name: string; extra: boolean } };
} {
  return {
    number,
    title: `Remote title ${number}`,
    html_url: `https://github.com/${repo}/pull/${number}`,
    state: "open",
    draft: false,
    merged_at: null,
    head: { ref: `mb-stack/${id}`, sha, repo: { full_name: repo, extra: true } },
    base: { ref: base, extra: true },
    ...(stackNumber === undefined ? {} : { stack: { number: stackNumber, extra: true } }),
  };
}
const signals = (
  sha: string,
  baseRefName: string,
  values: Record<string, unknown> = {},
): Record<string, unknown> => ({
  data: {
    repository: {
      pullRequest: {
        headRefOid: sha,
        baseRefName,
        state: "OPEN",
        isDraft: false,
        reviewDecision: "APPROVED",
        mergeStateStatus: "CLEAN",
        mergeable: "MERGEABLE",
        statusCheckRollup: { state: "SUCCESS" },
        mergeQueueEntry: null,
        ...values,
      },
    },
  },
});

test("local status reads real Git history oldest-first internally, omits prose IDs, and stops at WIP", (t) => {
  const f = fixture(t);
  f.commit("bottom", "Stack-Id: alpha");
  f.commit("WIP middle", "Stack-Id: not-a-trailer\nSome prose");
  f.commit("polished top", "stack-id: gamma");
  f.git(
    "update-ref",
    "refs/remotes/origin/main",
    f.git("commit-tree", "HEAD^{tree}", "-p", f.base, "-m", "advanced base"),
  );
  const before = f.gitState();
  const status = f.read("s", "--local");
  assert.deepEqual(
    status.layers.map(({ number, subject, id, wip }) => [number, subject, id, wip]),
    [
      [3, "polished top", "gamma", "above-wip"],
      [2, "WIP middle", null, "wip"],
      [1, "bottom", "alpha", null],
    ],
  );
  assert.equal(status.needsRebase, true);
  assert.equal(f.calls(), "");
  assert.deepEqual(f.gitState(), before);
});

test("rejects duplicate, empty and SPR trailers and merge commits without GitHub reads", (t) => {
  const f = fixture(t);
  const bottom = f.commit("first", "Stack-Id: same");
  const cases = [
    ["Stack-Id: same", "DuplicateStackId"],
    ["Stack-Id: one\nStack-Id: two", "DuplicateStackId"],
    ["Stack-Id:", "InvalidStackId"],
    ["commit-id: abcdef01", "SprManagedHistory"],
  ] as const;
  const check = (expected: string): void => {
    const result = f.run("status", "--local", "--json");
    assert.notEqual(result.status, 0);
    assert.equal((JSON.parse(result.stdout) as { error: string }).error, expected);
  };
  for (const [message, tag] of cases) {
    f.commit("invalid layer", message);
    check(tag);
    f.git("reset", "--hard", bottom);
  }
  const side = f.git("commit-tree", "HEAD^{tree}", "-p", f.base, "-m", "side");
  f.git("merge", "--no-edit", side);
  check("NonLinearHistory");
  assert.equal(f.calls(), "");
});

test("remote status correlates mixed publication, PR signals and native stack membership without writes", (t) => {
  const f = fixture(t);
  const alpha = f.commit("local bottom", "Stack-Id: alpha");
  const localBeta = f.commit("local mid edit", "Stack-Id: beta");
  f.commit("interrupted branch publication", "Stack-Id: delta");
  f.commit("WIP at the top");
  f.commit("polished but not selected");
  const a = pr(101, "alpha", alpha, "main", 12);
  const b = pr(102, "beta", old, "mb-stack/alpha", 12);
  const merged = { ...pr(99, "gone", another, "main", 12), state: "closed", merged_at: "date" };
  const missing = pr(103, "missing", another, "mb-stack/beta", 12);
  f.routes({
    [headsRoute]: [
      ref("mb-stack/alpha", alpha),
      ref("mb-stack/beta", old),
      ref("mb-stack/delta", another),
    ],
    [pullsRoute("alpha")]: [[{ ...a, number: 44, state: "closed" }], [a]],
    [pullsRoute("beta")]: [
      [b, { ...b, number: 700, head: { ...b.head, repo: { full_name: "fork/project" } } }],
    ],
    [pullsRoute("delta")]: [[]],
    [`${api}/stacks/12`]: {
      number: 12,
      base: { ref: "main" },
      open: true,
      pull_requests: [merged, a, b, missing],
    },
    "graphql/101": signals(alpha, "main"),
    "graphql/102": signals(old, "mb-stack/alpha", {
      mergeable: "CONFLICTING",
      mergeStateStatus: "DIRTY",
      reviewDecision: "REVIEW_REQUIRED",
      statusCheckRollup: { state: "FAILURE" },
      mergeQueueEntry: null,
    }),
  });
  const before = f.gitState();
  const json = f.read("status");
  assert.deepEqual(json.target, {
    remote: "origin",
    branch: "main",
    sha: f.base,
    comparisonSha: f.base,
    comparisonStale: false,
  });
  assert.equal(json.needsRebase, false);
  const [top, wip, delta, beta, bottom] = json.layers;
  assert.ok(top && wip && delta && beta && bottom);
  assert.equal(top.wip, "above-wip");
  assert.equal(wip.publication, "unpublished");
  assert.equal(delta.publication, "branch-only");
  assert.equal(beta.publication, "modified");
  assert.equal(beta.publishedSha, null); // A fresh clone can inspect without publication refs.
  assert.equal(beta.pullRequest?.title, "Remote title 102");
  assert.deepEqual(beta.signals, {
    sha: old,
    ci: "failed",
    review: "pending",
    merge: "dirty",
    queued: false,
    conflicts: true,
  });
  assert.equal(bottom.publication, "published");
  assert.equal(bottom.signals?.review, "approved");
  assert.deepEqual(json.stacks, [
    { number: 12, base: "main", open: true, pullRequests: [99, 101, 102, 103] },
  ]);
  assert.deepEqual(
    json.missingLayers.map(({ number }) => number),
    [99, 103],
  );
  assert.deepEqual(
    json.issues.map((issue: { tag: string }) => issue.tag),
    ["PublishedCommitMissing"],
  );
  const human = f.run("st");
  const shortBeta = f.git("rev-parse", "--short", localBeta);
  const shortAlpha = f.git("rev-parse", "--short", alpha);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /topic → origin\/main · stack #12/u);
  assert.match(
    human.stdout,
    new RegExp(
      String.raw`◷ +Local changes +${shortBeta} +local mid edit\n +https://github\.com/octocat/project/pull/102`,
      "u",
    ),
  );
  assert.match(
    human.stdout,
    new RegExp(
      String.raw`✓ +Checks passed +${shortAlpha} +local bottom\n +https://github\.com/octocat/project/pull/101`,
      "u",
    ),
  );
  assert.doesNotMatch(human.stdout, /\/pull\/99\b/u);
  assert.match(
    human.stdout,
    /\(open\)[^\n]*\n +https:\/\/github\.com\/octocat\/project\/pull\/103/u,
  );
  assert.match(
    human.stdout,
    /PR https:\/\/github\.com\/octocat\/project\/pull\/103 .* no local layer/u,
  );
  assert.doesNotMatch(human.stdout, /#(?:99|101|102|103)\b/u);
  const detail = f.run("st", "--detail");
  assert.equal(detail.status, 0, detail.stderr);
  assert.match(
    detail.stdout,
    /\(merged\)[^\n]*\n +https:\/\/github\.com\/octocat\/project\/pull\/99/u,
  );
  assert.match(
    detail.stdout,
    new RegExp(
      String.raw`failed +pending +conflicts +modified +${shortBeta} +local mid edit\n +https://github\.com/octocat/project/pull/102`,
      "u",
    ),
  );
  assert.doesNotMatch(detail.stdout, /#(?:99|101|102|103)\b/u);
  assert.deepEqual(f.gitState(), before);
});

test("read-only status keeps stale comparisons, baseline mismatches and PR read races distinct", (t) => {
  const f = fixture(t);
  f.commit("local change", "Stack-Id: alpha");
  f.git("update-ref", "refs/mb-stack/published/alpha", f.base);
  f.routes(
    {
      [headsRoute]: [ref("mb-stack/alpha", another)],
      [pullsRoute("alpha")]: [[pr(101, "alpha", old)]],
      "graphql/101": signals(another, "main"),
    },
    unknownBase,
  );
  const status = f.read("status");
  assert.equal(status.target.comparisonStale, true);
  assert.equal(status.needsRebase, null);
  const [layer] = status.layers;
  assert.ok(layer);
  assert.equal(layer.publication, "inconsistent");
  assert.equal(layer.signals, null);
  assert.equal(layer.publishedSha, f.base);
  assert.deepEqual(
    status.issues.map(({ tag }: { tag: string }) => tag),
    ["RemoteSnapshotMismatch", "RemoteSnapshotMismatch", "PublicationBaselineMismatch"],
  );
});

test("malformed provider data is rejected instead of being treated as unpublished", (t) => {
  const f = fixture(t);
  f.commit("local change", "Stack-Id: alpha");
  f.routes({ [headsRoute]: [ref("mb-stack/alpha", "not-a-sha")], [pullsRoute("alpha")]: [[]] });
  const result = f.run("status", "--json");
  assert.notEqual(result.status, 0);
  assert.equal((JSON.parse(result.stdout) as { error: string }).error, "GitHubReadFailed");
});

test("remote status uses GitHub's default branch rather than cached origin/HEAD and accepts an override", (t) => {
  const f = fixture(t);
  const release = f.commit("release base");
  f.commit("local work");
  f.routes({
    [api]: { full_name: repo, default_branch: "release/stable" },
    [`${api}/git/ref/heads/release/stable`]: ref("release/stable", release),
  });
  const defaultStatus = f.read("status");
  assert.equal(defaultStatus.target.branch, "release/stable");
  assert.equal(defaultStatus.target.comparisonSha, release);
  assert.deepEqual(
    defaultStatus.layers.map(({ subject }) => subject),
    ["local work"],
  );
  const overridden = f.read("status", "--base", "main");
  assert.equal(overridden.target.branch, "main");
  assert.deepEqual(
    overridden.layers.map(({ subject }) => subject),
    ["local work", "release base"],
  );
});
