# `mb-stack` terminal output

`stk up` is a publication receipt: show what was created, updated, unchanged, or skipped. `stk st`
is a status scan: show the most useful state for each layer without making the reader scan every CI,
review, merge, and publication column. `stk merge` shows what can merge and what actually happened.

```text
$ stk up
topic → origin/main

  ↑  Updated  a1b2c3d  Fix document lookup
                       https://github.com/owner/repo/pull/2194
  ○  WIP      4f102b8  Prototype bulk export

1 updated · 1 skipped

$ stk st
topic → origin/main

  ◷  CI pending  a1b2c3d  Fix document lookup
                          https://github.com/owner/repo/pull/2194
  ○  WIP         4f102b8  Prototype bulk export

$ stk merge --dry-run --count 2
owner/repo:main (stack #42)

  ✓  Eligible        a1b2c3d  Fix document lookup
                              https://github.com/owner/repo/pull/2194
  ✗  Review pending  9ac103e  Add bulk export
                              https://github.com/owner/repo/pull/2195

Requested 2 layers; only 1 is eligible. No merge would be requested.
```

The examples set the information order and visual emphasis, not exact spacing or wording.

## What to preserve

- **One compact entry per layer.** Lead with a symbol and a short text status, then Git's
  abbreviated local commit ID and the subject. If there is a PR, print its full URL on the next
  line, aligned with the subject, instead of printing the PR number or hiding the URL behind a
  terminal hyperlink. WIP and unpublished layers still get a commit ID.
- **Color reinforces meaning.** Use green for completed or passing states, blue for updates, yellow
  for waiting states, red for blockers, and dim styling for inactive states and commit IDs. Keep
  symbols and text when color is off.
- **Show observed outcomes.** The `up` receipt uses the resulting local commits, including any
  rewritten commits. `up --dry-run` shows current local IDs and planned actions, not predicted
  outcomes. A `st` row with local changes identifies the local commit, not the older PR head.
  Passing checks are not a promise that `stk merge` can merge the layer.
- **Make the merge decision clear.** A preview shows the eligible bottom prefix and the first
  blocker, if any. If the exact `--count` can't be met, say no merge would be requested. A live
  receipt distinguishes **Merged**, **Queued—not merged**, and **Unconfirmed**. Tell the reader to
  check GitHub before retrying an unconfirmed request.
- **Reuse the publication receipt after local edits.** `amend --update` and `edit --done --update`
  confirm the local edit, then use the same publication spinner and receipt as `up`. If publication
  fails, say that the local edit already completed.
- **Make the scope of adoption clear.** `adopt` verifies existing PRs and records local tracking
  only. Its receipt distinguishes new tracking from existing tracking; it never suggests that
  adoption publishes anything.
- **Keep details available without making them the default.** `st --detail` shows the separate
  signals; both views keep warnings, stale comparisons, and missing non-merged layers visible.
  Merged PRs with no local layer appear only in `--detail` and `--json`. `up --verbose` shows
  operational steps and streams subprocess diagnostics. Keep routine chatter out of the default
  receipt, but show useful diagnostics and partial progress on failure. Follow the repository's
  [CLI and logging guidance](../../../../AGENTS.md#repository-scripts-and-node-commands).
- **Show a spinner for slow interactive operations.** Give the user a sign that the command is still
  working rather than leaving the terminal silent. Clear the spinner on completion, failure, or
  interruption. On remote `st` and on both live and dry-run `merge` and `adopt`, wait 300 ms before
  showing it so fast checks don't flash. Use `Checking merge eligibility…` for dry runs and
  `Checking merge request…` for live runs; neither implies a merge has happened. Don't animate for
  `st --local`, in pipes, in JSON mode, or while streaming verbose output. Keep the existing
  `--json` contract independent of human formatting.

## Verify layout changes

Check the full output in a terminal with color on and off, a long subject and a full PR URL, and a
failure. An assertion that the URL exists won't catch a layout that makes the subject hard to find.
Use the local Git and fake GitHub fixtures in [status.test.ts](status.test.ts) and
[workflow.test.ts](workflow.test.ts) to check behavior without publishing to GitHub.