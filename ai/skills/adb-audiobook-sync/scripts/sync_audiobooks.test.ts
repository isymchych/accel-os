import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";

import {
  discoverAudiobookEntries,
  manifestsEqual,
  manifestStats,
  EntryNameSchema,
} from "./audiobooks.ts";
import { parseAdbPushSummary, posixQuote } from "./sync_audiobooks.ts";

test("posixQuote preserves spaces, unicode, and single quotes", () => {
  assert.equal(posixQuote("/sdcard/Audiobooks/Джо's book"), "'/sdcard/Audiobooks/Джо'\\''s book'");
});

test("parseAdbPushSummary extracts stable adb summary values", () => {
  assert.deepEqual(
    parseAdbPushSummary(
      "Book",
      "Book/: 42 files pushed, 0 skipped. 25.4 MB/s (1064916912 bytes in 40.035s)",
    ),
    {
      name: "Book",
      output: "Book/: 42 files pushed, 0 skipped. 25.4 MB/s (1064916912 bytes in 40.035s)",
      filesPushed: 42,
      bytes: 1_064_916_912,
      durationSeconds: 40.035,
    },
  );
});

test("parseAdbPushSummary accepts single-file output", () => {
  const summary = parseAdbPushSummary(
    "Book.mp3",
    "Book.mp3: 1 file pushed. 1 MB/s (20 bytes in 0.002s)",
  );
  assert.equal(summary.filesPushed, 1);
  assert.equal(summary.bytes, 20);
});

test("manifestsEqual compares exact relative paths and byte sizes", () => {
  assert.equal(
    manifestsEqual(
      [
        { path: "02.mp3", bytes: 20 },
        { path: "01.mp3", bytes: 10 },
      ],
      [
        { path: "01.mp3", bytes: 10 },
        { path: "renamed.mp3", bytes: 20 },
      ],
    ),
    false,
  );
  assert.equal(
    manifestsEqual(
      [
        { path: "01.mp3", bytes: 10 },
        { path: "02.mp3", bytes: 20 },
      ],
      [
        { path: "01.mp3", bytes: 10 },
        { path: "02.mp3", bytes: 20 },
      ],
    ),
    true,
  );
});

test("manifestStats keeps readable aggregate totals", () => {
  assert.deepEqual(
    manifestStats([
      { path: "01.mp3", bytes: 10 },
      { path: "02.mp3", bytes: 20 },
    ]),
    { files: 2, bytes: 30 },
  );
});

test("entry schema allows only direct child names", () => {
  const isEntryName = Schema.is(EntryNameSchema);
  assert.ok(isEntryName("Book: Part 1.mp3"));
  for (const name of ["", ".", "..", "../Book.mp3", "dir\\Book.mp3", "name\0"]) {
    assert.ok(!isEntryName(name));
  }
});

async function makeFixture(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "adb-audiobook-sync-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("discovery finds loose audio and folders containing nested audio", async (t) => {
  const root = await makeFixture(t);
  await mkdir(join(root, "Book A", "Disc 1"), { recursive: true });
  await mkdir(join(root, "Book B"), { recursive: true });
  await mkdir(join(root, "Movie"), { recursive: true });
  await writeFile(join(root, "Book A", "Disc 1", "chapter.MP3"), "audio");
  await writeFile(join(root, "Book B", "cover.jpg"), "image");
  await writeFile(join(root, "Movie", "video.mkv"), "video");
  await writeFile(join(root, "Окрема книга.M4B"), "audio");
  await writeFile(join(root, "cover.jpg"), "image");

  assert.deepEqual(
    await Effect.runPromise(
      discoverAudiobookEntries(root).pipe(Effect.provide(NodeServices.layer)),
    ),
    [
      { name: "Book A", kind: "dir" },
      { name: "Окрема книга.M4B", kind: "file" },
    ],
  );

  const result = runScript("list_audiobooks", ["--json", root]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    dir: root,
    folders: ["Book A"],
    files: ["Окрема книга.M4B"],
  });
  const plain = runScript("list_audiobooks", [root]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout, "Book A\nОкрема книга.M4B\n");
});

function runScript(
  script: "list_audiobooks" | "sync_audiobooks",
  args: string[],
  env = process.env,
): SpawnSyncReturns<string> {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, `${script}.ts`), ...args], {
    encoding: "utf8",
    env,
    timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
}

async function fakeAdb(t: TestContext): Promise<{
  sourceDir: string;
  calls: () => Promise<string[][]>;
  run: (
    args: string[],
    phone: "missing" | "file" | "dir",
    manifest: string,
  ) => SpawnSyncReturns<string>;
}> {
  const root = await makeFixture(t);
  const sourceDir = join(root, "books");
  const log = join(root, "calls");
  await mkdir(sourceDir);
  await writeFile(join(sourceDir, "Book One.mp3"), "audio");
  await writeFile(log, "");
  await writeFile(
    join(root, "adb"),
    `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
const [first, serial, action, command] = args;
if (first === "devices" && serial === "-l") {
  console.log("List of devices attached\\nserial\\tdevice");
} else if (first === "-s" && serial === "serial" && action === "push") {
  console.error("Book One.mp3: 1 file pushed. 1 MB/s (5 bytes in 0.002s)");
} else if (first === "-s" && serial === "serial" && action === "shell") {
  if (command.startsWith("if [ -d ")) console.log(process.env.PHONE_STATE);
  else if (command.startsWith("if [ -f ") || command.startsWith("cd ")) console.log(process.env.PHONE_MANIFEST);
  else if (!command.startsWith("mkdir -p ") && !command.startsWith("rm -rf ")) process.exitCode = 2;
} else {
  process.exitCode = 2;
}
`,
    { mode: 0o755 },
  );
  return {
    sourceDir,
    calls: async () =>
      (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
    run: (args, phone, manifest) =>
      runScript("sync_audiobooks", args, {
        ...process.env,
        PATH: root,
        CALLS: log,
        PHONE_STATE: phone,
        PHONE_MANIFEST: manifest,
      }),
  };
}

test("help succeeds and invalid selection fails without calling adb", async (t) => {
  const adb = await fakeAdb(t);
  const help = adb.run(["-h"], "missing", "5");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--replace-existing/u);
  const cases = [
    { args: [], diagnostic: /Missing required argument/u },
    { args: [adb.sourceDir], diagnostic: /expected folder or audio file names/u, showsHelp: true },
    {
      args: ["--all-audiobooks", adb.sourceDir, "Book One.mp3"],
      diagnostic: /cannot be mixed with explicit entry names/u,
      showsHelp: true,
    },
    { args: [adb.sourceDir, "../Book One.mp3"], diagnostic: /ERR_UNSAFE_ENTRY_NAME/u },
    {
      args: ["--wizard", adb.sourceDir, "Book One.mp3"],
      diagnostic: /Unrecognized flag: --wizard/u,
    },
  ];
  for (const { args, diagnostic, showsHelp } of cases) {
    const result = adb.run(args, "missing", "5");
    assert.equal(result.status, 64, result.stderr);
    assert.match(result.stderr, diagnostic);
    if (showsHelp) assert.match(result.stdout, /--replace-existing/u);
  }
  assert.deepEqual(await adb.calls(), []);
});

test("differing phone entry is neither removed nor pushed by default", async (t) => {
  const adb = await fakeAdb(t);
  const result = adb.run([adb.sourceDir, "Book One.mp3"], "file", "4");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /Book One\.mp3\t1\t1\t5\t4\tDIFF_PRESENT/u);
  assert.match(result.stdout, /FINAL_STATUS=HAS_DIFF/u);
  const calls = await adb.calls();
  assert.ok(!calls.some((args) => args[2] === "push" || args[3]?.startsWith("rm ")));
});

test("replacement deletes only the selected path and verifies after pushing", async (t) => {
  const adb = await fakeAdb(t);
  const result = adb.run(
    ["--destination=/sdcard/Books", "--replace-existing", "--all-audiobooks", adb.sourceDir],
    "file",
    "4",
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /Book One\.mp3\t1 files\t5 bytes\t0\.002s/u);
  assert.match(result.stdout, /Book One\.mp3\t1\t1\t5\t4\tDIFF_AFTER_PUSH/u);
  assert.match(result.stdout, /FINAL_STATUS=HAS_DIFF/u);
  const calls = await adb.calls();
  assert.deepEqual(
    calls.filter((args) => args[2] === "push" || args[3]?.startsWith("rm ")),
    [
      ["-s", "serial", "shell", "rm -rf '/sdcard/Books/Book One.mp3'"],
      ["-s", "serial", "push", join(adb.sourceDir, "Book One.mp3"), "/sdcard/Books/"],
    ],
  );
  assert.match(calls.at(-1)?.[3] ?? "", /stat -c '%s' '\/sdcard\/Books\/Book One\.mp3'/u);
});

test("folder verification requires matching relative paths, not just totals", async (t) => {
  const adb = await fakeAdb(t);
  await mkdir(join(adb.sourceDir, "Folder", "Disc"), { recursive: true });
  await writeFile(join(adb.sourceDir, "Folder", "Disc", "track.mp3"), "audio");

  const mismatch = adb.run(
    [adb.sourceDir, "Folder", "Book One.mp3"],
    "dir",
    "./Disc/renamed.mp3\t5",
  );
  assert.equal(mismatch.status, 1, mismatch.stderr);
  assert.match(mismatch.stdout, /Folder\t1\t1\t5\t5\tDIFF_PRESENT/u);
  assert.match(mismatch.stdout, /Book One\.mp3\t1\t0\t5\t0\tDIFF_PRESENT/u);

  const match = adb.run([adb.sourceDir, "Folder"], "dir", "./Disc/track.mp3\t5");
  assert.equal(match.status, 0, match.stderr);
  assert.match(match.stdout, /Folder\t1\t1\t5\t5\tOK_ALREADY_PRESENT/u);
  assert.match(match.stdout, /FINAL_STATUS=ALL_OK/u);
});
