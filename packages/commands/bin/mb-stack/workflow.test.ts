import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import type { TestContext } from "node:test";

import type { mergeJson } from "./json-output.ts";

type MergeResult = ReturnType<typeof mergeJson>;

const cli = new URL("./index.ts", import.meta.url).pathname;

interface FakePull {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  mergedSha?: string;
  hideMergeSha?: boolean;
  closedHead?: string;
  review?: "REVIEW_REQUIRED" | "APPROVED";
  queued?: boolean;
}

interface FakeState {
  pulls: FakePull[];
  stack: number[];
  writes: string[];
  lag?: number;
  close?: boolean;
  failBeforeCreate?: boolean;
  loseReceipt?: boolean;
  failStackWrite?: boolean;
  merge?: {
    result: "merged" | "pending" | "enqueued" | "failed" | "rejected";
    existing?: boolean;
    stale?: boolean;
    reads?: number;
    request?: { number: number; sha: string; merge_action: string; bypass_rules: boolean };
  };
}

const fakeGithub = `
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const args = process.argv.slice(2);
const endpoint = args.at(-1).replace(/^repos\\/octocat\\/project/, "");
const method = args[args.indexOf("--method") + 1];
if (endpoint !== "graphql" && !args.includes("X-GitHub-Api-Version: 2026-03-10")) process.exit(40);
const file = process.env.TEST_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const git = (...args) => execFileSync(process.env.TEST_GIT, ["--git-dir", process.env.TEST_BARE, ...args], {encoding: "utf8"}).trim();
const refs = Object.fromEntries(git("for-each-ref", "--format=%(refname:strip=2) %(objectname)", "refs/heads").split("\\n").map(s => s.split(" ")));
const ref = (b, sha = refs[b]) => ({ref: "refs/heads/" + b, object: {sha}});
const pull = p => ({
  number: p.number, title: p.title, html_url: "https://example.invalid/" + p.number,
  draft: false, state: p.mergedSha ? "closed" : "open", merged_at: p.mergedSha ? "date" : null,
  merge_commit_sha: p.hideMergeSha ? null : p.mergedSha ?? null,
  head: {ref: p.head, sha: p.closedHead ?? refs[p.head], repo: {full_name: "octocat/project"}},
  base: {ref: p.base}, stack: state.stack.includes(p.number) ? {number: 11} : null
});
const save = () => {
  const temp = file + "." + process.pid;
  fs.writeFileSync(temp, JSON.stringify(state));
  fs.renameSync(temp, file);
};
const out = obj => console.log(JSON.stringify(obj));
const pending = (sha) => ({
  status: "pending", details: {
    uuid: "11111111-2222-3333-4444-555555555555",
    expected_head_sha: sha, message: "Merge request is in progress."
  }
});
if (method === "GET") {
  if (endpoint === "") {
    const respond = () => out({full_name: "octocat/project", default_branch: "main"});
    if (process.env.TEST_REPOSITORY_GATE) {
      const gate = require("node:net").createConnection(process.env.TEST_REPOSITORY_GATE);
      gate.once("data", () => {
        gate.end();
        respond();
      });
    } else respond();
  }
  else if (endpoint === "/git/ref/heads/main") out(ref("main"));
  else if (endpoint === "/git/matching-refs/heads/mb-stack/") {
    if (state.lag > 0 && state.pulls.length > 0) {
      state.lag--;
      save();
      return out([]);
    }
    out(Object.keys(refs).filter(b => b.startsWith("mb-stack/")).map(b => ref(b)));
  } else if (endpoint.startsWith("/pulls?")) {
    const head = new URLSearchParams(endpoint.split("?")[1]).get("head").split(":")[1];
    out([state.pulls.filter(p => p.head === head).map(pull)]);
  } else if (endpoint === "/stacks/11") {
    out({number: 11, base: {ref: "main"}, open: !state.close, pull_requests: state.stack.map(n => pull(state.pulls.find(p => p.number === n)))});
  } else if (/^\\/pulls\\/\\d+$/.test(endpoint)) {
    out(pull(state.pulls.find(p => p.number === Number(endpoint.split("/")[2]))));
  } else if (state.merge?.request && endpoint === "/pulls/" + state.merge.request.number + "/merge-async/11111111-2222-3333-4444-555555555555") {
    const {result, request, reads = 0} = state.merge;
    state.merge.reads = reads + 1;
    save();
    if (reads === 0 || result === "pending") out(pending(request.sha));
    else if (result === "merged") out({status: "merged", details: {message: "Merged.", sha: refs.main}});
    else out({status: result, details: {message: result === "failed" ? "A rule blocked the merge." : "Enqueued."}});
  } else process.exit(41);
} else if (method === "POST" && endpoint === "graphql") {
  const p = state.pulls.find(p => args.includes("number=" + p.number));
  if (!p) process.exit(49);
  if (p.mergedSha && args.some(arg => arg.includes("mergeCommit { oid }"))) {
    return out({data: {repository: {pullRequest: {
      number: p.number, headRefOid: p.closedHead, state: "MERGED", mergeCommit: {oid: p.mergedSha}
    }}}});
  }
  out({data: {repository: {pullRequest: {
    headRefOid: refs[p.head], baseRefName: p.base, state: "OPEN", isDraft: false,
    reviewDecision: p.review ?? null, mergeStateStatus: p.review === "REVIEW_REQUIRED" ? "BLOCKED" : "CLEAN",
    mergeable: "MERGEABLE", statusCheckRollup: null, mergeQueueEntry: p.queued ? {id: "queue-entry"} : null
  }}}});
} else if (method === "PUT" && /^\\/pulls\\/\\d+\\/merge-async$/.test(endpoint)) {
  const number = Number(endpoint.split("/")[2]);
  const p = state.pulls.find(p => p.number === number);
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!p || input.sha !== refs[p.head] || !state.merge || state.merge.request || !args.includes("--include")) process.exit(50);
  state.writes.push(endpoint);
  state.merge.request = {...input, number};
  save();
  if (state.merge.result === "rejected") {
    console.log("HTTP/2.0 400 Bad Request\\r\\n\\r\\n");
    out({message: "The pull request cannot be merged."});
    process.exitCode = 1;
  } else {
    console.log("HTTP/2.0 " + (state.merge.existing ? "409 Conflict" : "202 Accepted") + "\\r\\n\\r\\n");
    out(pending(state.merge.stale ? refs.main : input.sha));
    if (state.merge.existing) process.exitCode = 1;
  }
} else if (method === "POST") {
  if (!args.includes("--input") || args[args.indexOf("--input") + 1] !== "-") process.exit(42);
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  state.writes.push(endpoint);
  if (endpoint === "/pulls") {
    if (state.failBeforeCreate) { save(); process.exit(43); }
    if (!refs[input.head] || !refs[input.base] || state.pulls.some(p => p.head === input.head)) process.exit(44);
    const number = state.pulls.length + 1;
    state.pulls.push({...input, number});
    const lose = state.loseReceipt;
    state.loseReceipt = false;
    save();
    if (lose) {
      console.error("Lost the PR creation receipt.");
      process.exit(45);
    }
    out({number});
  } else if (endpoint === "/stacks" || endpoint === "/stacks/11/add") {
    if (state.failStackWrite) {
      save();
      console.error("Could not send the stack write.");
      process.exit(46);
    }
    if ((endpoint === "/stacks" && state.stack.length) ||
        input.pull_requests.some(n => state.stack.includes(n))) process.exit(46);
    state.stack.push(...input.pull_requests);
    state.lag = 1;
    save();
    out({number: 11});
  } else process.exit(47);
} else process.exit(48);
`;

interface GitState {
  readonly local: string;
  readonly remote: string;
  readonly status: string;
  readonly index: string;
  readonly objects: readonly string[];
  readonly remoteObjects: readonly string[];
}

interface WorkflowFixture {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly base: string;
  git(...args: string[]): string;
  remote(...args: string[]): string;
  commit(file: string, text: string, subject: string, body?: string): string;
  run(...args: string[]): SpawnSyncReturns<string>;
  success(...args: string[]): string;
  failure(tag: string, ...args: string[]): void;
  state(): FakeState;
  save(state: FakeState): void;
  gitState(): GitState;
}

function fixture(t: TestContext): WorkflowFixture {
  const root = mkdtempSync(path.join(tmpdir(), "mb-stack-workflow-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const cwd = path.join(root, "work");
  const bare = path.join(root, "remote.git");
  const statePath = path.join(root, "state.json");
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(cwd);
  const env = {
    ...process.env,
    PATH: `${root}:${process.env["PATH"] ?? ""}`,
    TERM: "xterm",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    TEST_GIT: realGit,
    TEST_BARE: bare,
    TEST_STATE: statePath,
  };
  writeFileSync(path.join(root, "logger"), "#!/bin/sh\nexec /usr/bin/cat >/dev/null\n", {
    mode: 0o700,
  });
  writeFileSync(
    path.join(root, "git"),
    `#!/bin/sh
if [ "$1 $2" = "remote get-url" ]; then
  printf '%s\\n' 'git@github.com:octocat/project.git'
  exit
fi
exec "$TEST_GIT" "$@"
`,
    { mode: 0o700 },
  );
  writeFileSync(path.join(root, "gh"), `#!${process.execPath}\n${fakeGithub}`, { mode: 0o700 });
  const state = (): FakeState => JSON.parse(readFileSync(statePath, "utf8")) as FakeState;
  const save = (next: FakeState): void => {
    writeFileSync(statePath, JSON.stringify(next));
  };
  save({ pulls: [], stack: [], writes: [] });
  const git = (...args: string[]): string => {
    const result = spawnSync(realGit, args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const remote = (...args: string[]): string => git("--git-dir", bare, ...args);
  const commit = (file: string, text: string, subject: string, body?: string): string => {
    writeFileSync(path.join(cwd, file), text);
    git("add", "--", file);
    git("commit", "-m", subject, ...(body === undefined ? [] : ["-m", body]));
    return git("rev-parse", "HEAD");
  };
  git("init", "-b", "main");
  remote("init", "--bare", "-b", "main");
  const base = commit("base", "base\n", "base");
  git("remote", "add", "origin", bare);
  git("push", "origin", "main");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("switch", "-c", "topic");
  const run = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
  const success = (...args: string[]): string => {
    const result = run(...args);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  const failure = (tag: string, ...args: string[]): void => {
    const result = run(...args, "--json");
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    const actual: unknown = JSON.parse(result.stdout);
    assert.ok(typeof actual === "object" && actual !== null && "error" in actual);
    assert.equal(actual.error, tag, result.stdout);
  };
  const byName = (a: string, b: string): number => a.localeCompare(b);
  const gitState = (): GitState => ({
    local: git("show-ref", "--head"),
    remote: remote("show-ref"),
    status: git("status", "--porcelain"),
    index: readFileSync(path.join(cwd, ".git/index")).toString("hex"),
    objects: readdirSync(path.join(cwd, ".git/objects"), {
      recursive: true,
      encoding: "utf8",
    }).sort(byName),
    remoteObjects: readdirSync(path.join(bare, "objects"), {
      recursive: true,
      encoding: "utf8",
    }).sort(byName),
  });
  return { cwd, env, base, git, remote, commit, run, success, failure, state, save, gitState };
}

test("update refuses mixed staged and unstaged changes without touching either", (t) => {
  const f = fixture(t);
  f.commit("one", "one\n", "first");
  writeFileSync(path.join(f.cwd, "base"), "staged edit\n");
  f.git("add", "base");
  writeFileSync(path.join(f.cwd, "one"), "uncommitted\n");
  const before = f.gitState();
  f.failure("DirtyWorkingTree", "up");
  assert.deepEqual(f.gitState(), before);
  assert.deepEqual(f.state().writes, []);
});

test("preview is read-only; publication assigns IDs, obeys WIP, and retries without changing PR text", (t) => {
  const f = fixture(t);
  f.commit("one", "one\n", "first", "Description.\n\nReviewed-by: Person");
  f.commit("two", "two\n", "second");
  f.commit("three", "three\n", "WIP: third");
  f.commit("four", "four\n", "fourth");
  writeFileSync(path.join(f.cwd, "base"), "earlier stash\n");
  f.git("stash", "push", "-m", "earlier stash");
  const stashes = f.git("stash", "list");
  writeFileSync(path.join(f.cwd, "one"), "uncommitted\n");
  f.git("add", "one");
  writeFileSync(path.join(f.cwd, "untracked"), "untracked\n");
  const staged = f.git("diff", "--cached");
  const prior = f.gitState();
  const preview = f.success("up", "--dry-run");
  assert.match(preview, /ASSIGN .*1, 2/u);
  assert.match(preview, /CREATE .*first .*push head.*create PR/u);
  assert.match(preview, /SKIP .*fourth/u);
  assert.deepEqual(f.gitState(), prior);
  assert.deepEqual(f.state().writes, []);
  const publication: unknown = JSON.parse(f.success("u", "--json"));
  assert.partialDeepStrictEqual(publication, {
    dryRun: false,
    target: { branch: "topic" },
  });
  assert.equal(f.git("diff", "--cached"), staged);
  assert.equal(f.git("diff"), "");
  assert.equal(f.git("stash", "list"), stashes);
  assert.equal(readFileSync(path.join(f.cwd, "untracked"), "utf8"), "untracked\n");
  const ids = f
    .git(
      "log",
      "--reverse",
      "--format=%(trailers:key=Stack-Id,valueonly,separator=,)",
      `${f.base}..HEAD`,
    )
    .split("\n");
  assert.match(ids[0] ?? "", /^[a-f0-9]{24}$/u);
  assert.match(ids[1] ?? "", /^[a-f0-9]{24}$/u);
  assert.notEqual(ids[0], ids[1]);
  const first = f.state();
  assert.deepEqual(first.stack, [1, 2]);
  assert.deepEqual(first.writes, ["/pulls", "/pulls", "/stacks"]);
  assert.equal(first.pulls[0]?.body, "Description.\n\nReviewed-by: Person");
  assert.equal(first.pulls[1]?.body, "");
  assert.equal(first.pulls[1].base, first.pulls[0].head);
  assert.equal(
    f.git("rev-parse", `refs/mb-stack/published/${ids[1]}`),
    f.git("rev-parse", "HEAD~2"),
  );
  assert.equal(f.git("for-each-ref", "--format=%(refname:short)", "refs/heads"), "main\ntopic");
  const published = f.gitState();
  assert.match(f.success("update"), /2 unchanged · 2 skipped/u);
  assert.deepEqual(f.gitState(), published);
  f.save({
    ...first,
    pulls: first.pulls.map((pr) => ({ ...pr, title: "Edited title", body: "Edited body" })),
  });
  const remoteEdited = f.state();
  writeFileSync(path.join(f.cwd, "one"), "local edit\n");
  f.git("add", "one");
  const amended: unknown = JSON.parse(f.success("a", "1", "-u", "--json"));
  assert.partialDeepStrictEqual(amended, {
    action: "amended",
    layer: 1,
    subject: "first",
    publication: { dryRun: false },
  });
  assert.deepEqual(f.state(), remoteEdited);
  assert.equal(f.remote("show", `refs/heads/mb-stack/${ids[0]}:one`), "local edit");
});

test("resumes from an interrupted push and a lost PR receipt, then extends the same stack", (t) => {
  const f = fixture(t);
  f.commit("a", "a", "A", "Stack-Id: alpha");
  f.commit("b", "b", "B", "Stack-Id: beta");
  f.save({ ...f.state(), failBeforeCreate: true });
  f.failure("RemoteSnapshotMismatch", "update");
  assert.equal(f.remote("rev-parse", "refs/heads/mb-stack/beta"), f.git("rev-parse", "HEAD"));
  assert.equal(f.git("for-each-ref", "refs/mb-stack/published"), "");
  f.save({ ...f.state(), failBeforeCreate: false, loseReceipt: true, failStackWrite: true });
  const refused = f.run("update");
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(
    refused.stderr,
    /Waiting for GitHub to confirm the exact ordered stack membership\./u,
  );
  assert.match(refused.stderr, /Could not send the stack write\./u);
  assert.doesNotMatch(refused.stderr, /Lost the PR creation receipt\./u);
  assert.match(refused.stderr, /Completed:\n.*Recovered PR #1/u);
  f.save({ ...f.state(), failStackWrite: false });
  f.success("update");
  assert.deepEqual(f.state().stack, [1, 2]);
  assert.equal(f.state().pulls.length, 2);
  f.commit("c", "c", "C", "Stack-Id: gamma");
  f.success("update");
  assert.deepEqual(f.state().stack, [1, 2, 3]);
  assert.deepEqual(f.state().writes, [
    "/pulls",
    "/pulls",
    "/pulls",
    "/stacks",
    "/stacks",
    "/pulls",
    "/stacks/11/add",
  ]);
});

test("refuses missing baselines, missing local layers, and partial updates that strand descendants", (t) => {
  const f = fixture(t);
  f.commit("a", "a", "A", "Stack-Id: alpha");
  const b = f.commit("b", "b", "B", "Stack-Id: beta");
  f.git("push", "origin", "HEAD:refs/heads/mb-stack/beta");
  const untrusted = f.gitState();
  f.failure("MissingPublicationBaseline", "update");
  assert.deepEqual(f.gitState(), untrusted);
  f.remote("update-ref", "-d", "refs/heads/mb-stack/beta");
  f.success("up");
  writeFileSync(path.join(f.cwd, "a"), "edited");
  f.git("add", "a");
  f.success("amend", "1");
  const edited = f.gitState();
  f.failure("PartialUpdate", "up", "-c", "1", "--dry-run");
  f.failure("PartialUpdate", "up", "-c", "1");
  assert.deepEqual(f.gitState(), edited);
  f.git("reset", "--hard", `${b}^`);
  f.failure("PublishedCommitMissing", "update");
  assert.deepEqual(f.state().writes, ["/pulls", "/pulls", "/stacks"]);
});

test("divergence stops before writes, and one racing lease rejects the complete push", (t) => {
  const f = fixture(t);
  const a = f.commit("a", "a", "A", "Stack-Id: alpha");
  const b = f.commit("b", "b", "B", "Stack-Id: beta");
  f.success("up");
  f.remote("update-ref", "refs/heads/mb-stack/beta", a);
  const divergence = f.gitState();
  f.failure("RemoteDiverged", "up");
  assert.deepEqual(f.gitState(), divergence);
  f.remote("update-ref", "refs/heads/mb-stack/beta", b);
  writeFileSync(path.join(f.cwd, "a"), "edit");
  f.git("add", "a");
  f.success("amend", "1");
  writeFileSync(
    path.join(f.cwd, ".git/hooks/pre-push"),
    `#!/bin/sh
exec "$TEST_GIT" --git-dir "$TEST_BARE" update-ref refs/heads/mb-stack/beta ${a} ${b}
`,
    { mode: 0o700 },
  );
  f.failure("PushUnconfirmed", "up");
  assert.equal(f.remote("rev-parse", "refs/heads/mb-stack/alpha"), a);
  assert.equal(f.remote("rev-parse", "refs/heads/mb-stack/beta"), a);
  assert.deepEqual(f.state().writes, ["/pulls", "/pulls", "/stacks"]);
});

test("reconciles a verified GitHub squash and replay, preserving unpublished edits and metadata", (t) => {
  const f = fixture(t);
  const a = f.commit("a", "a", "A", "Stack-Id: alpha");
  f.commit("b", "b", "B", "Stack-Id: beta");
  f.commit("c", "c", "C", "Stack-Id: gamma");
  f.success("up");
  f.git("switch", "--detach", f.base);
  f.commit("drift", "upstream", "unrelated upstream change");
  f.git("cherry-pick", "-n", a);
  f.git("commit", "-m", "Squash A");
  const merged = f.git("rev-parse", "HEAD");
  f.git("cherry-pick", "topic~1", "topic");
  f.git(
    "push",
    "origin",
    `${merged}:refs/heads/main`,
    "+HEAD~1:refs/heads/mb-stack/beta",
    "+HEAD:refs/heads/mb-stack/gamma",
    ":refs/heads/mb-stack/alpha",
  );
  f.git("switch", "topic");
  const prior = f.state();
  f.save({
    ...prior,
    pulls: prior.pulls.map((pr) =>
      pr.number === 1
        ? { ...pr, mergedSha: merged, hideMergeSha: true, closedHead: a }
        : pr.number === 2
          ? { ...pr, base: "main" }
          : pr,
    ),
  });
  writeFileSync(path.join(f.cwd, "a"), "unpublished edit to merged layer");
  f.git("add", "a");
  const oldLocal = f.git("rev-parse", "HEAD");
  f.success("amend", "1");
  f.failure("MergedLayerModified", "up");
  f.git("reset", "--hard", oldLocal);
  writeFileSync(path.join(f.cwd, "b"), "unpublished edit");
  f.git("add", "b");
  f.success("amend", "2");
  const before = f.gitState();
  assert.match(f.success("up", "--dry-run"), /MERGED .*A/u);
  assert.deepEqual(f.gitState(), before);
  f.success("up", "--nr");
  assert.equal(f.git("rev-parse", "HEAD~2"), merged);
  assert.equal(f.git("show", "HEAD~1:b"), "unpublished edit");
  assert.equal(f.git("show", "HEAD:drift"), "upstream");
  assert.equal(f.remote("rev-parse", "refs/heads/mb-stack/gamma"), f.git("rev-parse", "HEAD"));
  assert.deepEqual(f.state().writes, prior.writes);
  assert.match(f.success("up"), /Already up to date/u);
});

test("edit starts, aborts, and finishes a Git-owned rebase without losing identity or publishing", (t) => {
  const f = fixture(t);
  const a = f.commit("a", "a", "same subject", "Stack-Id: alpha");
  const b = f.commit("b", "b", "same subject", "Stack-Id: beta");
  f.failure("LayerRequired", "edit");
  f.failure("NothingStaged", "amend", "1");
  f.success("e", "1");
  assert.equal(f.git("rev-parse", "HEAD"), a);
  assert.equal(f.git("branch", "--show-current"), "");
  f.success("e", "--abort");
  assert.equal(f.git("rev-parse", "HEAD"), b);
  f.success("edit", "1");
  f.git("commit", "--amend", "-m", "missing identity");
  f.failure("IdentityChanged", "edit", "--done");
  f.git("commit", "--amend", "-m", "new message", "-m", "Stack-Id: alpha");
  f.success("edit", "--done");
  assert.equal(f.git("branch", "--show-current"), "topic");
  assert.match(f.git("show", "-s", "--format=%B", "HEAD^"), /new message\n\nStack-Id: alpha/u);
  assert.match(f.git("show", "-s", "--format=%B", "HEAD"), /Stack-Id: beta/u);
  assert.deepEqual(f.state().writes, []);
});

test("fetches an unavailable target only on real update; --nr skips the ordinary rebase", (t) => {
  const f = fixture(t);
  f.commit("topic", "topic", "topic", "Stack-Id: alpha");
  const target = f.remote(
    "commit-tree",
    `${f.base}^{tree}`,
    "-p",
    f.base,
    "-m",
    "advance remote target",
  );
  f.remote("update-ref", "refs/heads/main", target);
  const before = f.gitState();
  f.failure("TargetUnavailable", "up", "--dry-run");
  assert.deepEqual(f.gitState(), before);
  f.success("up", "--nr");
  assert.equal(f.git("rev-parse", "HEAD^"), f.base);
  assert.deepEqual(f.state().writes, ["/pulls"]);
  writeFileSync(path.join(f.cwd, "topic"), "unstaged edit\n");
  const unstaged = f.git("diff");
  f.success("up");
  assert.equal(f.git("diff"), unstaged);
  assert.equal(f.git("diff", "--cached"), "");
  assert.equal(f.git("stash", "list"), "");
  assert.equal(f.git("rev-parse", "HEAD^"), target);
  assert.equal(f.remote("rev-parse", "refs/heads/mb-stack/alpha"), f.git("rev-parse", "HEAD"));
  assert.deepEqual(f.state().writes, ["/pulls"]);
});

test("edit leaves replay conflicts to Git and publishes only on successful --done -u", (t) => {
  const f = fixture(t);
  f.commit("shared", "bottom\n", "bottom", "Stack-Id: alpha");
  f.commit("shared", "top\n", "top", "Stack-Id: beta");
  f.success("edit", "1");
  writeFileSync(path.join(f.cwd, "shared"), "edited bottom\n");
  f.git("commit", "-am", "bottom edited", "--amend", "-m", "Stack-Id: alpha");
  f.failure("RebaseFailed", "edit", "--done", "-u");
  assert.deepEqual(f.state().writes, []);
  assert.match(f.git("status", "--short"), /UU shared/u);
  writeFileSync(path.join(f.cwd, "shared"), "resolved top\n");
  f.git("add", "shared");
  const receipt = f.success("edit", "--done", "-u");
  assert.match(receipt, /^Edit finished\.\ntopic → origin\/main/u);
  assert.match(receipt, /\+ +Created +[0-9a-f]+ +bottom edited\n +https:\/\/example\.invalid\/1/u);
  assert.match(receipt, /\b2 created\b/u);
  assert.equal(f.git("branch", "--show-current"), "topic");
  assert.equal(f.remote("show", "refs/heads/mb-stack/alpha:shared"), "edited bottom");
  assert.equal(f.remote("show", "refs/heads/mb-stack/beta:shared"), "resolved top");
  assert.deepEqual(f.state().stack, [1, 2]);
});

function runInTerminal(
  f: WorkflowFixture,
  args: readonly string[],
  onOutput: (transcript: string, send: (input: string) => void) => void,
): Promise<string> {
  const quote = (arg: string): string => `'${arg.replaceAll("'", "'\\''")}'`;
  const cmd = `exec ${[process.execPath, cli, ...args].map(quote).join(" ")}`;
  return new Promise((resolve, reject) => {
    const child = spawn("script", ["-qefc", cmd, "/dev/null"], {
      cwd: f.cwd,
      env: f.env,
      timeout: 10_000,
    });
    let transcript = "";
    child.on("error", reject);
    child.stdout.on("data", (chunk: Buffer) => {
      transcript += chunk.toString();
      onOutput(transcript, (input) => {
        child.stdin.write(input);
      });
    });
    child.on("close", (code, signal) => {
      if (code === 0) resolve(transcript);
      else reject(new Error(`Terminal command exited with ${signal ?? code}\n${transcript}`));
    });
  });
}

test("interactive edit distinguishes identically titled layers and accepts the highlighted layer", async (t) => {
  const f = fixture(t);
  const bottom = f.commit("a", "a", "same subject");
  const top = f.commit("b", "b", "same subject");
  f.git("config", "core.abbrev", "9");
  const bottomShort = f.git("rev-parse", "--short", bottom);
  const topShort = f.git("rev-parse", "--short", top);
  let selected = false;
  const output = await runInTerminal(f, ["edit"], (transcript, send) => {
    if (!selected && transcript.includes("Select a stack layer")) {
      selected = true;
      send("\n");
    }
  });
  assert.ok(output.includes(`2  ${topShort}  same subject`), output);
  assert.ok(output.includes(`1  ${bottomShort}  same subject`), output);
  assert.match(output, /Stopped at layer 2/u);
  assert.equal(f.git("rev-parse", "HEAD"), top);
  f.success("edit", "--abort");
});

test("interactive merge preview clears its spinner before printing the receipt", async (t) => {
  const f = fixture(t);
  f.commit("a", "a", "A", "Stack-Id: alpha");
  f.success("up");
  const gatePath = path.join(path.dirname(f.cwd), "merge-gate.sock");
  const spinner = Promise.withResolvers<undefined>();
  let connection: Socket | undefined;
  const gate = createServer((socket) => {
    connection = socket;
    void spinner.promise.then(() => socket.end("continue"));
  });
  t.after(() => {
    connection?.destroy();
    gate.close();
  });
  gate.listen(gatePath);
  await once(gate, "listening");

  // Release the GitHub response only after the CLI has actually drawn the spinner.
  const label = "Checking merge eligibility…";
  const output = await runInTerminal(
    { ...f, env: { ...f.env, TEST_REPOSITORY_GATE: gatePath } },
    ["merge", "--dry-run"],
    (transcript) => {
      if (transcript.includes(label)) spinner.resolve(undefined);
    },
  );
  const lastFrame = output.lastIndexOf(label);
  const lastClear = output.lastIndexOf("\r\x1b[2K");
  assert.ok(lastFrame >= 0 && lastClear > lastFrame, output);
  assert.ok(output.indexOf("octocat/project:main") > lastClear, output);
  assert.match(output, /Would request merge for 1 layer\./u);
});

test("merge previews the eligible bottom prefix and submits only its pinned top", (t) => {
  const f = fixture(t);
  f.commit("a", "a", "A", "Stack-Id: alpha");
  const b = f.commit("b", "b", "B", "Stack-Id: beta");
  f.commit("c", "c", "C", "Stack-Id: gamma");
  f.commit("d", "d", "D", "Stack-Id: delta");
  f.success("up");
  const state = f.state();
  assert.ok(state.pulls[2]);
  state.pulls[2].review = "REVIEW_REQUIRED";
  state.merge = { result: "merged" };
  f.save(state);
  const before = f.gitState();
  const preview = JSON.parse(f.success("merge", "--dry-run", "--json")) as MergeResult;
  assert.deepEqual(
    preview.layers.map(({ pullRequest }) => pullRequest),
    [1, 2],
  );
  assert.deepEqual(preview.blocker, { layer: 3, pullRequest: 3, reason: "review pending" });
  const explicit = JSON.parse(f.success("merge", "-c", "1", "--dry-run", "--json")) as MergeResult;
  assert.equal(explicit.layers.length, 1);
  const blockedPreview = f.success("merge", "-c", "3", "--dry-run");
  const rows = blockedPreview.split("\n").filter((line) => line.startsWith("  "));
  assert.deepEqual(
    rows.map((line) => line.trim().replace(/ +/gu, " ")),
    [
      `✓ Eligible ${f.git("rev-parse", "--short", "HEAD~3")} A`,
      "https://example.invalid/1",
      `✓ Eligible ${f.git("rev-parse", "--short", "HEAD~2")} B`,
      "https://example.invalid/2",
      `✗ Review pending ${f.git("rev-parse", "--short", "HEAD~1")} C`,
      "https://example.invalid/3",
    ],
  );
  for (const [index, row] of rows.entries()) {
    if (index % 2 === 0)
      assert.equal(rows[index + 1]?.indexOf("https://"), row.lastIndexOf(" ") + 1);
  }
  assert.match(
    blockedPreview,
    /Requested 3 layers; only 2 are eligible\. No merge would be requested\./u,
  );
  const refused = f.run("merge", "-c", "3", "--base", "main", "--remote", "origin");
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, "");
  assert.match(
    refused.stderr,
    /Not merging: Layer 3: review pending\. Requested 3; 2 eligible\.\nNo merge was requested\. Add --dry-run to the same command to preview the request\./u,
  );
  f.failure("MergeNotEligible", "merge", "-c", "3");
  assert.deepEqual(f.state().writes, state.writes);
  assert.deepEqual(f.gitState(), before);
  const result = JSON.parse(f.success("merge", "--json")) as MergeResult;
  assert.equal(result.outcome, "merged");
  assert.deepEqual(f.state().merge?.request, {
    number: 2,
    sha: b,
    merge_action: "default",
    bypass_rules: false,
  });
  assert.equal(f.state().merge?.reads, 2);
  assert.deepEqual(f.gitState(), before);
});

test("merge distinguishes pending, queued, conflicting and rejected requests", (t) => {
  const f = fixture(t);
  f.commit("a", "a", "A", "Stack-Id: alpha");
  f.success("up");
  const state = f.state();
  f.save({ ...state, merge: { result: "pending" } });
  const pending = JSON.parse(f.success("merge", "--json")) as MergeResult;
  assert.equal(pending.outcome, "pending");
  assert.equal(pending.requestId, "11111111-2222-3333-4444-555555555555");
  assert.equal(f.state().writes.filter((write) => write.endsWith("/merge-async")).length, 1);

  f.save({ ...state, merge: { result: "enqueued", existing: true } });
  const queued = JSON.parse(f.success("merge", "--json")) as MergeResult;
  assert.equal(queued.outcome, "queued");
  assert.equal(queued.mergeSha, null);
  f.save({ ...state, merge: { result: "enqueued", existing: true } });
  assert.match(f.success("merge"), /◷ +Queued—not merged/u);
  const pr = state.pulls[0];
  assert.ok(pr);
  f.save({ ...state, pulls: [{ ...pr, queued: true }] });
  assert.match(f.success("status"), /◷ +Queued/u);
  f.failure("MergeNotEligible", "merge");

  f.save({ ...state, merge: { result: "enqueued", existing: true, stale: true } });
  f.failure("MergeRequestConflict", "merge");
  assert.equal(f.state().merge?.reads, undefined);
  f.save({ ...state, merge: { result: "failed" } });
  f.failure("MergeRejected", "merge");
  f.save({ ...state, merge: { result: "rejected" } });
  f.failure("MergeRejected", "merge");
});

test("adoption is read-only in preview, refuses local edits, and records exact heads as a baseline", (t) => {
  const f = fixture(t);
  f.commit("a", "a", "A", "Stack-Id: alpha");
  const b = f.commit("b", "b", "B", "Stack-Id: beta");
  f.success("up");
  const state = f.state();
  for (const ref of f.git("for-each-ref", "--format=%(refname)", "refs/mb-stack").split("\n"))
    f.git("update-ref", "-d", ref);
  f.failure("MissingPublicationBaseline", "up", "--dry-run");
  f.failure("MissingPublicationBaseline", "merge", "--dry-run");
  writeFileSync(path.join(f.cwd, "b"), "unpublished\n");
  f.git("add", "b");
  f.success("amend", "2");
  const edited = f.gitState();
  f.failure("AdoptionMismatch", "adopt");
  assert.deepEqual(f.gitState(), edited);
  f.git("reset", "--hard", b);
  const before = f.gitState();
  const preview = JSON.parse(f.success("adopt", "--dry-run", "--json")) as {
    layers: readonly { pullRequest: number }[];
  };
  assert.deepEqual(
    preview.layers.map((layer: { pullRequest: number }) => layer.pullRequest),
    [1, 2],
  );
  assert.deepEqual(f.gitState(), before);
  const receipt = f.success("adopt");
  const short = f.git("rev-parse", "--short", "HEAD");
  assert.ok(receipt.includes(`✓  Tracked locally  ${short}  B\n`), receipt);
  assert.match(receipt, / B\n {2,}https:\/\/example\.invalid\/2\n/u);
  assert.match(receipt, /it does not publish/u);
  assert.equal(f.git("rev-parse", "refs/mb-stack/published/beta"), b);
  assert.equal(
    f.git("for-each-ref", "--format=%(refname)", "refs/mb-stack/work").split("\n").length,
    2,
  );
  assert.match(f.success("up"), /Already up to date/u);
  assert.deepEqual(f.state(), state);
});
