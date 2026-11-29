import { join } from "node:path";

import { Console, Effect, FileSystem, Schema, SchemaTransformation, Stream } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { CliFailure, runMain } from "../../lib/cli.ts";
import {
  discoverAudiobookEntries,
  EntryNameSchema,
  isAudioFileName,
  localManifest,
  manifestsEqual,
  manifestStats,
} from "./audiobooks.ts";
import type { AudiobookEntry, EntryName, FileStats, ManifestEntry } from "./audiobooks.ts";

type SelectedEntry = AudiobookEntry<EntryName>;
type PushSummary = {
  name: string;
  output: string;
  filesPushed: number | null;
  bytes: number | null;
  durationSeconds: number | null;
};
type VerificationStatus =
  | "OK_PUSHED"
  | "OK_ALREADY_PRESENT"
  | "OK_REPLACED"
  | "DIFF_PRESENT"
  | "DIFF_AFTER_PUSH";
type VerificationRow = {
  name: string;
  local: FileStats;
  phone: FileStats;
  status: VerificationStatus;
};
type SyncResult = { row: VerificationRow; push?: PushSummary };

const DEFAULT_DESTINATION = "/sdcard/Audiobooks";

const decodeRemoteState = Schema.decodeUnknownEffect(
  Schema.Literals(["missing", "dir", "file", "other"]),
);
const decodeEntryName = Schema.decodeUnknownEffect(EntryNameSchema);
const decodePhoneBytes = Schema.decodeUnknownEffect(
  Schema.String.check(Schema.isPattern(/^\d+$/u)).pipe(
    Schema.decodeTo(
      Schema.Natural.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
      SchemaTransformation.numberFromString,
    ),
  ),
);

export function posixQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function parseAdbPushSummary(name: string, output: string): PushSummary {
  const match = output.match(
    /:\s*(\d+) files? pushed(?:,\s*\d+ skipped)?\.\s*[^(]*\((\d+) bytes in ([0-9.]+)s\)/u,
  );
  return {
    name,
    output,
    filesPushed: match?.[1] === undefined ? null : Number(match[1]),
    bytes: match?.[2] === undefined ? null : Number(match[2]),
    durationSeconds: match?.[3] === undefined ? null : Number(match[3]),
  };
}

// Drain both pipes while the process runs; adb may write push summaries to either one.
const adb = Effect.fnUntraced(function* (args: readonly string[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("adb", args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
  );
  const [stdout, stderr] = yield* Effect.all(
    [collectText(child.stdout), collectText(child.stderr)],
    { concurrency: 2 },
  );
  const code = yield* child.exitCode;
  if (code !== 0) {
    const diagnostic = [
      `ERR_COMMAND: adb ${args.join(" ")} exited with status ${code}`,
      stderr,
      stdout,
    ]
      .filter(Boolean)
      .join("\n");
    return yield* Effect.fail(new CliFailure(1, diagnostic));
  }
  return { stdout, stderr };
}, Effect.scoped);

function collectText<E, R>(stream: Stream.Stream<Uint8Array, E, R>): Effect.Effect<string, E, R> {
  return stream.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.map((text) => text.trimEnd()),
  );
}

const resolveAdbSerial = Effect.gen(function* () {
  const { stdout } = yield* adb(["devices", "-l"]);
  yield* Console.log(stdout);
  const rows = stdout
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial = "", state = ""] = line.split(/\s+/u);
      return { serial, state };
    });
  const unauthorized = rows.find(({ state }) => state === "unauthorized");
  if (unauthorized) {
    return yield* Effect.fail(
      new CliFailure(
        65,
        `ERR_ADB_UNAUTHORIZED: ${unauthorized.serial} is unauthorized; unlock phone and accept USB debugging prompt`,
      ),
    );
  }
  const ready = rows.filter(({ state }) => state === "device");
  const [device] = ready;
  if (!device) {
    return yield* Effect.fail(
      new CliFailure(65, "ERR_ADB_NO_DEVICE: no adb device in state 'device'"),
    );
  }
  if (ready.length > 1) {
    return yield* Effect.fail(
      new CliFailure(65, `ERR_ADB_MULTIPLE_DEVICES: expected one device, found ${ready.length}`),
    );
  }
  return device.serial;
});

const adbShell = Effect.fnUntraced(function* (serial: string, command: string) {
  const { stdout } = yield* adb(["-s", serial, "shell", command]);
  return stdout.replaceAll("\r", "").trim();
});

const remotePathState = Effect.fnUntraced(function* (serial: string, path: string) {
  const quoted = posixQuote(path);
  const state = yield* adbShell(
    serial,
    `if [ -d ${quoted} ]; then echo dir; elif [ -f ${quoted} ]; then echo file; elif [ -e ${quoted} ]; then echo other; else echo missing; fi`,
  );
  return yield* decodeRemoteState(state).pipe(
    Effect.mapError(
      () => new CliFailure(1, `ERR_REMOTE_STATE: unexpected state for ${path}: ${state}`),
    ),
  );
});

const pushEntry = Effect.fnUntraced(function* (
  serial: string,
  sourceDir: string,
  name: EntryName,
  destinationPrefix: string,
) {
  const { stdout, stderr } = yield* adb([
    "-s",
    serial,
    "push",
    join(sourceDir, name),
    destinationPrefix,
  ]);
  return parseAdbPushSummary(name, [stdout, stderr].filter(Boolean).join("\n"));
});

function parsePhoneBytes(value: string): Effect.Effect<number, CliFailure> {
  return decodePhoneBytes(value).pipe(
    Effect.mapError(() => new CliFailure(1, `ERR_PHONE_MANIFEST: invalid byte count: ${value}`)),
  );
}

const phoneManifest = Effect.fnUntraced(function* (
  serial: string,
  path: string,
  entry: SelectedEntry,
) {
  const quoted = posixQuote(path);
  if (entry.kind === "file") {
    const size = yield* adbShell(serial, `if [ -f ${quoted} ]; then stat -c '%s' ${quoted}; fi`);
    return size === "" ? [] : [{ path: entry.name, bytes: yield* parsePhoneBytes(size) }];
  }
  const output = yield* adbShell(
    serial,
    `cd ${quoted} && find . -type f -exec stat -c '%n\t%s' {} \\;`,
  );
  if (output === "") return [];
  const manifest: ManifestEntry[] = [];
  for (const line of output.split("\n")) {
    const tab = line.lastIndexOf("\t");
    if (tab < 0) {
      return yield* Effect.fail(
        new CliFailure(1, `ERR_PHONE_MANIFEST: cannot parse line: ${line}`),
      );
    }
    manifest.push({
      path: line.slice(0, tab).replace(/^\.\//u, ""),
      bytes: yield* parsePhoneBytes(line.slice(tab + 1)),
    });
  }
  return manifest;
});

function validateEntryName(name: string): Effect.Effect<EntryName, CliFailure> {
  return decodeEntryName(name).pipe(
    Effect.mapError(
      () => new CliFailure(64, `ERR_UNSAFE_ENTRY_NAME: expected direct child name: ${name}`),
    ),
  );
}

const resolveEntries = Effect.fnUntraced(function* ({
  sourceDir,
  all,
  names,
}: {
  sourceDir: string;
  all: boolean;
  names: readonly string[];
}) {
  if (all) {
    const entries = yield* discoverAudiobookEntries(sourceDir);
    if (entries.length === 0) {
      return yield* Effect.fail(
        new CliFailure(67, `ERR_EMPTY_TRANSFER_SET: no audiobook entries found in ${sourceDir}`),
      );
    }
    return yield* Effect.forEach(entries, ({ name, kind }) =>
      validateEntryName(name).pipe(
        Effect.map((validated): SelectedEntry => ({ name: validated, kind })),
      ),
    );
  }

  const validatedNames = yield* Effect.forEach(names, validateEntryName);
  const fs = yield* FileSystem.FileSystem;
  return yield* Effect.forEach(validatedNames, (name) =>
    Effect.gen(function* () {
      const path = join(sourceDir, name);
      const { type } = yield* fs.stat(path);
      if (type === "Directory") return { name, kind: "dir" } satisfies SelectedEntry;
      if (type === "File" && isAudioFileName(name))
        return { name, kind: "file" } satisfies SelectedEntry;
      return yield* Effect.fail(
        new CliFailure(66, `ERR_LOCAL_ENTRY: expected a folder or supported audio file: ${path}`),
      );
    }),
  );
});

// Inspect the existing entry before deciding whether any mutation is allowed.
// After a push, base the outcome on a fresh phone manifest, not adb's exit status.
const syncEntry = Effect.fnUntraced(function* (
  serial: string,
  sourceDir: string,
  entry: SelectedEntry,
  destinationPrefix: string,
  replaceExisting: boolean,
) {
  const { name, kind } = entry;
  const path = `${destinationPrefix}${name}`;
  const local = yield* localManifest(sourceDir, entry);
  const localStats = manifestStats(local);
  const state = yield* remotePathState(serial, path);
  if (state !== "missing") {
    const phone = state === kind ? yield* phoneManifest(serial, path, entry) : [];
    const phoneStats = manifestStats(phone);
    if (state === kind && manifestsEqual(local, phone)) {
      return {
        row: { name, local: localStats, phone: phoneStats, status: "OK_ALREADY_PRESENT" },
      } satisfies SyncResult;
    }
    if (!replaceExisting) {
      return {
        row: { name, local: localStats, phone: phoneStats, status: "DIFF_PRESENT" },
      } satisfies SyncResult;
    }
    yield* adbShell(serial, `rm -rf ${posixQuote(path)}`);
  }

  const push = yield* pushEntry(serial, sourceDir, name, destinationPrefix);
  const phone = yield* phoneManifest(serial, path, entry);
  const successStatus = state === "missing" ? "OK_PUSHED" : "OK_REPLACED";
  const status = manifestsEqual(local, phone) ? successStatus : "DIFF_AFTER_PUSH";
  return {
    push,
    row: { name, local: localStats, phone: manifestStats(phone), status },
  } satisfies SyncResult;
});

function printResults(results: readonly SyncResult[]): Effect.Effect<void> {
  return Effect.gen(function* () {
    yield* Console.log("\n== PUSH SUMMARIES ==");
    const summaries = results.flatMap(({ push }) => (push ? [push] : []));
    if (summaries.length === 0) yield* Console.log("none");
    for (const summary of summaries) {
      const files = summary.filesPushed === null ? "unknown files" : `${summary.filesPushed} files`;
      const bytes = summary.bytes === null ? "unknown bytes" : `${summary.bytes} bytes`;
      const duration =
        summary.durationSeconds === null ? "unknown duration" : `${summary.durationSeconds}s`;
      yield* Console.log(`${summary.name}\t${files}\t${bytes}\t${duration}`);
    }

    yield* Console.log("\n== VERIFY ==");
    yield* Console.log("entry\tfiles_local\tfiles_phone\tbytes_local\tbytes_phone\tstatus");
    for (const {
      row: { name, local, phone, status },
    } of results) {
      yield* Console.log(
        `${name}\t${local.files}\t${phone.files}\t${local.bytes}\t${phone.bytes}\t${status}`,
      );
    }
  });
}

const command = Command.make(
  "sync_audiobooks.ts",
  {
    sourceDir: Argument.String("dir").pipe(Argument.withSchema(Schema.NonEmptyString)),
    names: Argument.String("entry").pipe(Argument.variadic()),
    all: Flag.Boolean("all-audiobooks").pipe(
      Flag.withDescription("Sync all discovered audiobook entries"),
      Flag.withDefault(false),
    ),
    destination: Flag.String("destination").pipe(
      Flag.withSchema(Schema.NonEmptyString),
      Flag.withDefault(DEFAULT_DESTINATION),
    ),
    replaceExisting: Flag.Boolean("replace-existing").pipe(
      Flag.withDescription("Delete and replace differing selected entries on the phone"),
      Flag.withDefault(false),
    ),
  },
  Effect.fnUntraced(function* ({ sourceDir, names, all, destination, replaceExisting }) {
    const entries = yield* resolveEntries({ sourceDir, all, names });
    yield* Console.log("selected audiobook entries");
    for (const { name } of entries) yield* Console.log(`- ${name}`);

    const serial = yield* resolveAdbSerial;
    yield* adbShell(serial, `mkdir -p ${posixQuote(destination)}`);
    const destinationPrefix = `${destination.replace(/\/+$/u, "")}/`;
    const results = yield* Effect.forEach(entries, (entry) =>
      syncEntry(serial, sourceDir, entry, destinationPrefix, replaceExisting),
    );

    yield* printResults(results);
    const allOk = results.every(({ row }) => row.status.startsWith("OK_"));
    yield* Console.log(`FINAL_STATUS=${allOk ? "ALL_OK" : "HAS_DIFF"}`);
    if (!allOk) yield* Effect.fail(new CliFailure(1, ""));
  }),
).pipe(
  Command.validate(({ all, names }) => {
    if (all && names.length > 0) {
      return Effect.fail(
        new CliError.ValidationError({
          message: "ERR_USAGE: --all-audiobooks cannot be mixed with explicit entry names",
        }),
      );
    }
    if (!all && names.length === 0) {
      return Effect.fail(
        new CliError.ValidationError({
          message: "ERR_USAGE: expected folder or audio file names, or --all-audiobooks",
        }),
      );
    }
    return Effect.void;
  }),
  Command.withDescription(
    "Sync selected audiobook entries over adb and verify paths and byte sizes",
  ),
);

if (import.meta.main) runMain(Command.run(command, { version: "unversioned" }));
