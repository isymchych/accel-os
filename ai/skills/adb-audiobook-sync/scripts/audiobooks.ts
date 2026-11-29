import { join, relative, sep } from "node:path";

import { Effect, FileSystem, Schema } from "effect";
import type { PlatformError } from "effect";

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

export const EntryNameSchema = Schema.NonEmptyString.check(
  Schema.makeFilter(
    (name) =>
      name !== "." &&
      name !== ".." &&
      !name.includes("/") &&
      !name.includes("\\") &&
      !name.includes("\0"),
    { expected: "a direct child name" },
  ),
).pipe(Schema.brand("EntryName"));

export type EntryName = typeof EntryNameSchema.Type;
export type AudiobookEntry<Name extends string = string> = { name: Name; kind: "dir" | "file" };
export type ManifestEntry = { path: string; bytes: number };
export type FileStats = { files: number; bytes: number };
type LocalRead<A> = Effect.Effect<A, PlatformError.PlatformError, FileSystem.FileSystem>;

export function isAudioFileName(fileName: string): boolean {
  const dotIndex = fileName.lastIndexOf(".");
  return dotIndex >= 0 && AUDIO_EXTENSIONS.has(fileName.slice(dotIndex).toLowerCase());
}

export function discoverAudiobookEntries(sourceDir: string): LocalRead<AudiobookEntry[]> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const audiobooks: AudiobookEntry[] = [];
    for (const entry of yield* fs.readDirectoryEntries(sourceDir)) {
      if (entry.type === "File" && isAudioFileName(entry.name)) {
        audiobooks.push({ name: entry.name, kind: "file" });
      } else if (
        entry.type === "Directory" &&
        (yield* containsAudioFile(join(sourceDir, entry.name)))
      ) {
        audiobooks.push({ name: entry.name, kind: "dir" });
      }
    }
    return audiobooks.sort((left, right) => left.name.localeCompare(right.name));
  });
}

function containsAudioFile(dir: string): LocalRead<boolean> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const entry of yield* fs.readDirectoryEntries(dir)) {
      if (entry.type === "Directory" && (yield* containsAudioFile(join(dir, entry.name)))) {
        return true;
      }
      if (entry.type === "File" && isAudioFileName(entry.name)) return true;
    }
    return false;
  });
}

export function localManifest(
  sourceDir: string,
  entry: AudiobookEntry<EntryName>,
): LocalRead<ManifestEntry[]> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = join(sourceDir, entry.name);
    if (entry.kind === "file") {
      return [{ path: entry.name, bytes: Number((yield* fs.stat(root)).size) }];
    }

    const manifest: ManifestEntry[] = [];
    function walk(dir: string): Effect.Effect<void, PlatformError.PlatformError> {
      return Effect.gen(function* () {
        for (const child of yield* fs.readDirectoryEntries(dir)) {
          const path = join(dir, child.name);
          if (child.type === "Directory") {
            yield* walk(path);
          } else if (child.type === "File") {
            manifest.push({
              path: relative(root, path).split(sep).join("/"),
              bytes: Number((yield* fs.stat(path)).size),
            });
          }
        }
      });
    }
    yield* walk(root);
    return manifest;
  });
}

export function manifestStats(manifest: readonly ManifestEntry[]): FileStats {
  return {
    files: manifest.length,
    bytes: manifest.reduce((sum, entry) => sum + entry.bytes, 0),
  };
}

export function manifestsEqual(
  left: readonly ManifestEntry[],
  right: readonly ManifestEntry[],
): boolean {
  const comparePaths = (a: ManifestEntry, b: ManifestEntry): number =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  const sortedLeft = left.toSorted(comparePaths);
  const sortedRight = right.toSorted(comparePaths);
  return (
    sortedLeft.length === sortedRight.length &&
    sortedLeft.every((entry, index) => {
      const other = sortedRight[index];
      return other !== undefined && entry.path === other.path && entry.bytes === other.bytes;
    })
  );
}
