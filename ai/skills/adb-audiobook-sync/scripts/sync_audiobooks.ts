import { readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { parseArgs as parseNodeArgs } from "node:util";

import { runCommand } from "@accel-os/shared/process";

type Args = {
  sourceDir: string;
  names: string[];
  allAudiobooks: boolean;
  destination: string;
  replaceExisting: boolean;
};

type AudiobookEntry = { name: string; kind: "dir" | "file" };

type FileStats = {
  files: number;
  bytes: number;
};

type ManifestEntry = {
  path: string;
  bytes: number;
};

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

type DeviceRow = {
  serial: string;
  state: string;
  details: string;
};

type RemotePathState = "missing" | AudiobookEntry["kind"] | "other";

const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".m4a",
  ".m4b",
  ".aac",
  ".ogg",
  ".opus",
  ".flac",
  ".wav",
]);
const DEFAULT_DESTINATION = "/sdcard/Audiobooks";

function usage(): never {
  console.error(
    "Usage: sync_audiobooks.ts [--destination <path>] [--replace-existing] (--all-audiobooks <dir> | <dir> <folder-or-audio-file>...)",
  );
  process.exit(64);
}

export function parseArgs(argv: string[]): Args {
  const parsed = parseCliArgs(argv);
  if (parsed.values.help === true) usage();

  if (parsed.positionals.length === 0) usage();
  const [sourceDir, ...names] = parsed.positionals;
  if (!sourceDir) usage();
  if (parsed.values.destination === "") usage();
  if (parsed.values["all-audiobooks"] === true && names.length > 0) {
    console.error("ERR_USAGE: --all-audiobooks cannot be mixed with explicit entry names");
    process.exit(64);
  }
  if (parsed.values["all-audiobooks"] !== true && names.length === 0) {
    console.error("ERR_USAGE: expected folder or audio file names, or --all-audiobooks");
    process.exit(64);
  }

  return {
    sourceDir,
    names,
    allAudiobooks: parsed.values["all-audiobooks"] === true,
    destination: parsed.values.destination ?? DEFAULT_DESTINATION,
    replaceExisting: parsed.values["replace-existing"] === true,
  };
}

// oxlint-disable-next-line typescript/explicit-function-return-type -- Preserve Node's option-specific inferred return type.
function parseCliArgs(args: string[]) {
  try {
    return parseNodeArgs({
      args,
      allowPositionals: true,
      options: {
        "all-audiobooks": { type: "boolean" },
        destination: { type: "string" },
        help: { type: "boolean", short: "h" },
        "replace-existing": { type: "boolean" },
      },
    });
  } catch {
    return usage();
  }
}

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

export function validateEntryName(name: string): void {
  if (
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    console.error(`ERR_UNSAFE_ENTRY_NAME: expected direct child name: ${name}`);
    process.exit(64);
  }
}

export function manifestStats(manifest: ManifestEntry[]): FileStats {
  return {
    files: manifest.length,
    bytes: manifest.reduce((sum, entry) => sum + entry.bytes, 0),
  };
}

export function manifestsEqual(left: ManifestEntry[], right: ManifestEntry[]): boolean {
  const sortedLeft = sortManifest([...left]);
  const sortedRight = sortManifest([...right]);
  if (sortedLeft.length !== sortedRight.length) return false;
  return sortedLeft.every((entry, index) => {
    const other = sortedRight[index];
    return other !== undefined && entry.path === other.path && entry.bytes === other.bytes;
  });
}

export async function discoverAudiobookEntries(sourceDir: string): Promise<AudiobookEntry[]> {
  const audiobooks: AudiobookEntry[] = [];
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    if (entry.isFile() && isAudioFileName(entry.name)) {
      audiobooks.push({ name: entry.name, kind: "file" });
    } else if (entry.isDirectory() && (await containsAudioFile(join(sourceDir, entry.name)))) {
      audiobooks.push({ name: entry.name, kind: "dir" });
    }
  }

  return audiobooks.sort((left, right) => left.name.localeCompare(right.name));
}

async function containsAudioFile(dir: string): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await containsAudioFile(fullPath)) return true;
      continue;
    }
    if (entry.isFile() && isAudioFileName(entry.name)) return true;
  }
  return false;
}

function isAudioFileName(fileName: string): boolean {
  const dotIndex = fileName.lastIndexOf(".");
  return dotIndex >= 0 && AUDIO_EXTENSIONS.has(fileName.slice(dotIndex).toLowerCase());
}

async function localManifest(sourceDir: string, entry: AudiobookEntry): Promise<ManifestEntry[]> {
  const path = join(sourceDir, entry.name);
  if (entry.kind === "file") return [{ path: entry.name, bytes: (await stat(path)).size }];

  const manifest: ManifestEntry[] = [];

  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const child of entries) {
      const fullPath = join(current, child.name);
      if (child.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (!child.isFile()) continue;
      const fileStat = await stat(fullPath);
      manifest.push({
        path: normalizeRelativePath(relative(path, fullPath)),
        bytes: fileStat.size,
      });
    }
  }

  await walk(path);
  return sortManifest(manifest);
}

function normalizeRelativePath(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

function sortManifest(manifest: ManifestEntry[]): ManifestEntry[] {
  return manifest.sort((left, right) => left.path.localeCompare(right.path));
}

function parseDeviceRows(output: string): DeviceRow[] {
  return output
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial = "", state = "", ...details] = line.split(/\s+/u);
      return { serial, state, details: details.join(" ") };
    });
}

async function resolveAdbSerial(): Promise<string> {
  const devices = await runCommand("adb", ["devices", "-l"]);
  if (!devices.success) failCommand("adb devices -l", devices.stdout, devices.stderr, devices.code);

  console.log(devices.stdout);
  const rows = parseDeviceRows(devices.stdout);
  const unauthorized = rows.find((row) => row.state === "unauthorized");
  if (unauthorized) {
    console.error(
      `ERR_ADB_UNAUTHORIZED: ${unauthorized.serial} is unauthorized; unlock phone and accept USB debugging prompt`,
    );
    process.exit(65);
  }

  const ready = rows.filter((row) => row.state === "device");
  if (ready.length === 0) {
    console.error("ERR_ADB_NO_DEVICE: no adb device in state 'device'");
    process.exit(65);
  }
  if (ready.length > 1) {
    console.error(`ERR_ADB_MULTIPLE_DEVICES: expected one device, found ${ready.length}`);
    process.exit(65);
  }
  const [device] = ready;
  if (device === undefined) {
    console.error("ERR_ADB_NO_DEVICE: no adb device in state 'device'");
    process.exit(65);
  }
  return device.serial;
}

async function adbShell(serial: string, command: string): Promise<string> {
  const result = await runCommand("adb", ["-s", serial, "shell", command]);
  if (!result.success)
    failCommand(`adb -s ${serial} shell ${command}`, result.stdout, result.stderr, result.code);
  return result.stdout.replaceAll("\r", "").trim();
}

async function prepareDestination(serial: string, destination: string): Promise<void> {
  await adbShell(serial, `mkdir -p ${posixQuote(destination)}`);
}

function remoteEntryPath(destination: string, name: string): string {
  return `${destination.replace(/\/+$/u, "")}/${name}`;
}

async function remotePathState(
  serial: string,
  destination: string,
  name: string,
): Promise<RemotePathState> {
  const path = remoteEntryPath(destination, name);
  const quotedPath = posixQuote(path);
  const state = await adbShell(
    serial,
    `if [ -d ${quotedPath} ]; then echo dir; elif [ -f ${quotedPath} ]; then echo file; elif [ -e ${quotedPath} ]; then echo other; else echo missing; fi`,
  );
  if (state !== "missing" && state !== "dir" && state !== "file" && state !== "other") {
    console.error(`ERR_REMOTE_STATE: unexpected state for ${path}: ${state}`);
    process.exit(1);
  }
  return state;
}

async function pushEntry(
  serial: string,
  sourceDir: string,
  name: string,
  destination: string,
): Promise<PushSummary> {
  const localPath = join(sourceDir, name);
  const result = await runCommand("adb", [
    "-s",
    serial,
    "push",
    localPath,
    `${destination.replace(/\/+$/u, "")}/`,
  ]);
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
  if (!result.success)
    failCommand(`adb -s ${serial} push ${localPath}`, result.stdout, result.stderr, result.code);
  return parseAdbPushSummary(name, output);
}

async function phoneManifest(
  serial: string,
  destination: string,
  entry: AudiobookEntry,
): Promise<ManifestEntry[]> {
  const phonePath = remoteEntryPath(destination, entry.name);
  const quotedPath = posixQuote(phonePath);
  if (entry.kind === "file") {
    const size = await adbShell(
      serial,
      `if [ -f ${quotedPath} ]; then stat -c '%s' ${quotedPath}; fi`,
    );
    if (size === "") return [];
    return [{ path: entry.name, bytes: parsePhoneBytes(size) }];
  }
  const output = await adbShell(
    serial,
    `cd ${quotedPath} && find . -type f -exec stat -c '%n\t%s' {} \\;`,
  );
  if (output.length === 0) return [];
  return sortManifest(
    output.split("\n").map((line) => {
      const tabIndex = line.lastIndexOf("\t");
      if (tabIndex < 0) {
        console.error(`ERR_PHONE_MANIFEST: cannot parse line: ${line}`);
        process.exit(1);
      }
      const rawPath = line.slice(0, tabIndex);
      return {
        path: rawPath.replace(/^\.\//u, ""),
        bytes: parsePhoneBytes(line.slice(tabIndex + 1)),
      };
    }),
  );
}

function parsePhoneBytes(value: string): number {
  const bytes = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(bytes)) {
    console.error(`ERR_PHONE_MANIFEST: invalid byte count: ${value}`);
    process.exit(1);
  }
  return bytes;
}

function printPushSummaries(summaries: PushSummary[]): void {
  console.log("\n== PUSH SUMMARIES ==");
  if (summaries.length === 0) {
    console.log("none");
    return;
  }
  for (const summary of summaries) {
    const files = summary.filesPushed === null ? "unknown files" : `${summary.filesPushed} files`;
    const bytes = summary.bytes === null ? "unknown bytes" : `${summary.bytes} bytes`;
    const duration =
      summary.durationSeconds === null ? "unknown duration" : `${summary.durationSeconds}s`;
    console.log(`${summary.name}\t${files}\t${bytes}\t${duration}`);
  }
}

function printVerification(rows: VerificationRow[]): void {
  console.log("\n== VERIFY ==");
  console.log("entry\tfiles_local\tfiles_phone\tbytes_local\tbytes_phone\tstatus");
  for (const row of rows) {
    console.log(
      `${row.name}\t${row.local.files}\t${row.phone.files}\t${row.local.bytes}\t${row.phone.bytes}\t${row.status}`,
    );
  }
}

function failCommand(command: string, stdout: string, stderr: string, code: number): never {
  console.error(`ERR_COMMAND: ${command} exited with status ${code}`);
  if (stderr) console.error(stderr);
  if (stdout) console.error(stdout);
  process.exit(1);
}

async function resolveEntries(args: Args): Promise<AudiobookEntry[]> {
  if (!args.allAudiobooks) {
    return Promise.all(
      args.names.map(async (name): Promise<AudiobookEntry> => {
        validateEntryName(name);
        const path = join(args.sourceDir, name);
        const info = await stat(path);
        if (info.isDirectory()) return { name, kind: "dir" };
        if (info.isFile() && isAudioFileName(name)) return { name, kind: "file" };
        console.error(`ERR_LOCAL_ENTRY: expected a folder or supported audio file: ${path}`);
        return process.exit(66);
      }),
    );
  }

  const entries = await discoverAudiobookEntries(args.sourceDir);
  if (entries.length === 0) {
    console.error(`ERR_EMPTY_TRANSFER_SET: no audiobook entries found in ${args.sourceDir}`);
    process.exit(67);
  }
  for (const { name } of entries) validateEntryName(name);
  return entries;
}

async function syncEntry(
  serial: string,
  sourceDir: string,
  entry: AudiobookEntry,
  destination: string,
  replaceExisting: boolean,
  pushSummaries: PushSummary[],
): Promise<VerificationRow> {
  const { name, kind } = entry;
  const local = await localManifest(sourceDir, entry);
  const localStats = manifestStats(local);
  const state = await remotePathState(serial, destination, name);
  if (state !== "missing") {
    const phone = state === kind ? await phoneManifest(serial, destination, entry) : [];
    const phoneStats = manifestStats(phone);
    if (state === kind && manifestsEqual(local, phone)) {
      return { name, local: localStats, phone: phoneStats, status: "OK_ALREADY_PRESENT" };
    }
    if (!replaceExisting) {
      return { name, local: localStats, phone: phoneStats, status: "DIFF_PRESENT" };
    }
    await adbShell(serial, `rm -rf ${posixQuote(remoteEntryPath(destination, name))}`);
  }

  pushSummaries.push(await pushEntry(serial, sourceDir, name, destination));
  const phone = await phoneManifest(serial, destination, entry);
  const successStatus = state === "missing" ? "OK_PUSHED" : "OK_REPLACED";
  const status = manifestsEqual(local, phone) ? successStatus : "DIFF_AFTER_PUSH";
  return { name, local: localStats, phone: manifestStats(phone), status };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const entries = await resolveEntries(args);

  console.log("selected audiobook entries");
  for (const { name } of entries) console.log(`- ${name}`);

  const serial = await resolveAdbSerial();
  await prepareDestination(serial, args.destination);

  const pushSummaries: PushSummary[] = [];
  const verificationRows: VerificationRow[] = [];
  for (const entry of entries) {
    verificationRows.push(
      await syncEntry(
        serial,
        args.sourceDir,
        entry,
        args.destination,
        args.replaceExisting,
        pushSummaries,
      ),
    );
  }

  printPushSummaries(pushSummaries);
  printVerification(verificationRows);

  const finalStatus = verificationRows.every((row) => row.status.startsWith("OK_"))
    ? "ALL_OK"
    : "HAS_DIFF";
  console.log(`FINAL_STATUS=${finalStatus}`);
  process.exit(finalStatus === "ALL_OK" ? 0 : 1);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`ERR_INTERNAL: ${message}`);
    process.exit(1);
  }
}

export type { Args, FileStats, ManifestEntry, PushSummary, VerificationRow, VerificationStatus };
export { AUDIO_EXTENSIONS, DEFAULT_DESTINATION };
