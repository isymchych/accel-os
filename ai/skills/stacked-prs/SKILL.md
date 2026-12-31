---
name: stacked-prs
description:
  Use when splitting work into stacked GitHub PRs, preparing a branch for incremental review,
  publishing or merging all or part of a stack, or addressing feedback on a PR in a stack. Covers
  mb-stack, not git-spr migration.
---

# Stacked pull requests

## Split work for review

Work on one local branch with one commit per PR. Split by what a reviewer can evaluate
independently, not by file or technical layer. Keep a behavior change and its tests together. Don't
split a small, cohesive change just to create a stack.

Put prerequisites at the bottom, then their consumers. For example, separate a behavior-preserving
refactor from a new feature when the refactor is useful on its own. Each commit should preserve
existing functionality without relying on later commits. Verify the affected behavior at the layer
that introduces it, not just at the tip.

Write each commit for the reviewer: `mb-stack` uses its subject as the initial PR title and its body
as the description. Explain what this layer changes and why, rather than repeating the whole stack's
rationale. Later updates preserve edits made to the title and description on GitHub.

## Inspect before editing

Run `mb-stack status --json`; add `--local` if GitHub access is unavailable. Confirm the repository,
target and layer numbers before acting. Layer 1 is the bottom even though status lists newest first.
Check publication state separately from checks and review, which apply to the published head. Use
the same `--base` and `--remote` overrides throughout when the destination is not the default. If
the work is managed by `git-spr`, keep using SPR. Do not adopt or republish it with `mb-stack`.

## Address review feedback

Fix the layer that introduced the behavior. Before staging anything, inspect `git diff --cached`:
`mb-stack amend` consumes the entire index. If unrelated changes are staged, stop and ask how to
proceed rather than including or unstaging them.

Stage only the intended changes and run `mb-stack amend N --json`. When the change requires the
earlier working tree, use `mb-stack edit N --json`, amend there, and finish with
`mb-stack edit --done --json`. Preserve `Stack-Id` trailers. Don't reorder, drop or retarget
published layers to clear an error. If Git stops on a conflict, inspect its state before continuing
or aborting.

## Publish and merge only with authorization

Authorization to edit locally is not authorization to publish or merge. `amend -u` and
`edit --done -u` publish as well as edit. Approval to publish is not approval to merge.

- Preview publication with `mb-stack update --dry-run --json`. Inspect planned rewrites, pushes and
  PRs before the authorized `mb-stack update --json`. Use `-c N` for a requested bottom prefix;
  publication stops at the first `WIP` commit. Don't widen a rejected selection automatically.
- In a fresh clone, inspect the exact published tip and use `mb-stack adopt --dry-run --json` before
  explicitly adopting it with `mb-stack adopt --json`. Adoption records local refs; it does not
  publish or legitimize a divergent head. If adoption or update reports a mismatch, investigate
  rather than force-pushing, editing publication refs or recreating PRs.
- Before an authorized merge, run `mb-stack merge -c N --dry-run --json` and confirm the entire
  intended prefix, not just its top PR. Use an explicit count when issuing the merge. Don't treat
  `pending` or `queued` as merged and don't blindly resubmit an unconfirmed request. Check GitHub
  and `mb-stack status --json`; after a confirmed merge, `update` reconciles local history and can
  publish remaining edits, so preview it and keep its write authorization separate.