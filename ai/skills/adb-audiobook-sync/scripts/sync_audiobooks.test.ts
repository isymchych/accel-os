import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEFAULT_DESTINATION,
  discoverAudiobookEntries,
  manifestsEqual,
  manifestStats,
  parseAdbPushSummary,
  parseArgs,
  posixQuote,
  validateEntryName,
} from "./sync_audiobooks.ts";

test("parseArgs accepts explicit folder and file names", () => {
  assert.deepEqual(parseArgs(["/books", "One", "Two.mp3"]), {
    sourceDir: "/books",
    names: ["One", "Two.mp3"],
    allAudiobooks: false,
    destination: DEFAULT_DESTINATION,
    replaceExisting: false,
  });
});

test("parseArgs accepts --all-audiobooks and custom destination", () => {
  assert.deepEqual(parseArgs(["--destination", "/sdcard/Books", "--all-audiobooks", "/books"]), {
    sourceDir: "/books",
    names: [],
    allAudiobooks: true,
    destination: "/sdcard/Books",
    replaceExisting: false,
  });
});

test("parseArgs accepts the standard --option=value form", () => {
  assert.deepEqual(parseArgs(["--destination=/sdcard/Books", "--all-audiobooks", "/books"]), {
    sourceDir: "/books",
    names: [],
    allAudiobooks: true,
    destination: "/sdcard/Books",
    replaceExisting: false,
  });
});

test("parseArgs accepts --replace-existing", () => {
  assert.deepEqual(parseArgs(["--replace-existing", "/books", "Book"]), {
    sourceDir: "/books",
    names: ["Book"],
    allAudiobooks: false,
    destination: DEFAULT_DESTINATION,
    replaceExisting: true,
  });
});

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

test("validateEntryName allows only direct child names", () => {
  validateEntryName("Book: Part 1.mp3");
  const originalExit = process.exit.bind(process);
  const originalError = console.error.bind(console);
  try {
    process.exit = (code?: string | number | null): never => {
      throw new Error(`process.exit ${String(code)}`);
    };
    console.error = (): void => {};
    assert.throws(() => {
      validateEntryName("../Book.mp3");
    }, /process\.exit 64/u);
  } finally {
    process.exit = originalExit;
    console.error = originalError;
  }
});

test("discovery finds loose audio and folders containing nested audio", async () => {
  const root = join(tmpdir(), `adb-audiobook-sync-${process.pid}-${Date.now()}`);
  await mkdir(join(root, "Book A", "Disc 1"), { recursive: true });
  await mkdir(join(root, "Book B"), { recursive: true });
  await mkdir(join(root, "Movie"), { recursive: true });
  await writeFile(join(root, "Book A", "Disc 1", "chapter.MP3"), "audio");
  await writeFile(join(root, "Book B", "cover.jpg"), "image");
  await writeFile(join(root, "Movie", "video.mkv"), "video");
  await writeFile(join(root, "Окрема книга.M4B"), "audio");
  await writeFile(join(root, "cover.jpg"), "image");

  try {
    assert.deepEqual(await discoverAudiobookEntries(root), [
      { name: "Book A", kind: "dir" },
      { name: "Окрема книга.M4B", kind: "file" },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
