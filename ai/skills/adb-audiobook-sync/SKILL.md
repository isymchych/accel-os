---
name: adb-audiobook-sync
description:
  Sync local audiobook folders and standalone audio files to an Android phone over adb and verify
  integrity. Use when a user wants audiobook transfer to /sdcard/Audiobooks, when MTP is unreliable,
  or when transfer correctness must be confirmed with local-vs-phone file and byte checks.
disable-model-invocation: true
---

# Adb Audiobook Sync

Use adb as the primary transfer path for Android audiobook sync. Prefer deterministic transfer +
verification over best-effort copy.

## Available scripts

- Resolve helper paths relative to `dirname(SKILL.md)`, not the current working directory.
- Prefer the helper scripts below when available; use the raw adb workflow as fallback when helpers
  fail or are unavailable.
- `scripts/list_audiobooks.ts` — Lists direct child audiobook entries: standalone audio files and
  folders containing audio. Discovery uses file extensions, so candidates can include music.
- `scripts/sync_audiobooks.ts` — Syncs explicitly named entries, or the computed set with
  `--all-audiobooks`, then verifies exact relative file paths and byte sizes.

Examples:

```bash
node <skill-dir>/scripts/list_audiobooks.ts <local-dir>
node <skill-dir>/scripts/sync_audiobooks.ts <local-dir> "<folder>" "Standalone Book.mp3"
node <skill-dir>/scripts/sync_audiobooks.ts --all-audiobooks <local-dir>
node <skill-dir>/scripts/sync_audiobooks.ts --replace-existing <local-dir> "Standalone Book.mp3"
```

Use `--all-audiobooks` only when the user explicitly asks to sync the computed audiobook-looking
set. Use `--replace-existing` only when the user explicitly approves replacing existing phone
entries.

## Workflow

1. Build transfer set

- Identify local audiobook folders and standalone audio files to copy.
- Use explicit entry names from user intent or computed set difference.
- Use `scripts/list_audiobooks.ts` or `scripts/sync_audiobooks.ts --all-audiobooks` for computed
  audiobook-looking sets.
- Keep names exact; preserve Unicode and spaces.
- Treat selected entries as direct child names only; reject path separators, empty names, `.`, and
  `..`.

2. Verify adb readiness

- Run `adb devices -l`.
- If device is `unauthorized`, stop and ask user to unlock phone and accept USB debugging prompt.
- Continue only when device state is `device`.

3. Prepare destination

- Ensure destination exists: `adb shell 'mkdir -p /sdcard/Audiobooks'`.

4. Classify existing phone entries

- For each selected entry, inspect `/sdcard/Audiobooks/<name>` before transfer.
- If the phone entry is missing, push it.
- If the phone entry has the same type and its manifest matches local files, skip transfer and mark
  `OK_ALREADY_PRESENT`.
- If the phone entry is present and differs, do not modify it by default; mark `DIFF_PRESENT` and
  tell the user to rerun with `--replace-existing` if replacement is desired.
- With `--replace-existing`, remove only the exact selected destination path, then push the local
  entry.

5. Transfer entries

- Push each folder or file individually so failures are isolated. Standalone files go directly into
  `/sdcard/Audiobooks/` without creating a subfolder:

```bash
adb push "<local-folder-or-file>" "/sdcard/Audiobooks/"
```

- Record adb summary output (`files pushed`, `bytes`, `duration`).
- Do not claim success from process exit alone.

6. Verify integrity per entry

- For a standalone file, confirm the exact destination is a regular file and compare its byte size
  with the local file (`stat -c '%s'` on both sides).
- For a folder, compare local and phone manifests:
  - relative file path
  - byte size
- Print aggregate file count and total bytes for readability; totals alone do not verify a folder.
- Folder manifest, local:

```bash
find "<local-folder>" -type f -exec stat -c '%n\t%s' {} \;
```

- Folder manifest, phone:

```bash
adb shell "cd '/sdcard/Audiobooks/<folder>' && find . -type f -exec stat -c '%n\t%s' {} \\;"
```

- Mark entries `OK_PUSHED`, `OK_ALREADY_PRESENT`, or `OK_REPLACED` only when verification matches.

7. Handle mismatches

- If any entry differs, report the mismatch for that entry.
- For `DIFF_PRESENT`, do not retry automatically because stale phone files require an explicit
  replacement decision.
- For `DIFF_AFTER_PUSH`, ask user to keep screen unlocked and USB stable, then retry only the failed
  entries.

## Output Contract

Return:

- entries transferred
- entries skipped or replaced
- adb push summaries
- verification table (`files local/phone`, `bytes local/phone`,
  `OK_PUSHED|OK_ALREADY_PRESENT|OK_REPLACED|DIFF_PRESENT|DIFF_AFTER_PUSH`)
- final status: `ALL_OK` or `HAS_DIFF`

## Anti-Patterns

- Do not treat destination presence as proof of successful transfer.
- Do not overwrite or delete existing phone entries unless the user explicitly approves
  `--replace-existing`.
- Do not trust MTP-only success when correctness matters.
- Do not skip verification after large transfers.
- Do not bulk-retry all entries when only a subset failed.