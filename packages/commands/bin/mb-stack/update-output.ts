import { clean, formatRows, formatShortSha, formatTitle, pullUrl } from "./output.ts";
import type { RowState } from "./output.ts";
import { publicationSkip } from "./update.ts";
import type { SkipReason, UpdateResult } from "./update.ts";

interface Display {
  readonly color: boolean;
  readonly verbose: boolean;
}

export function formatUpdateReceipt(result: UpdateResult, display: Display): string {
  const { target, plan } = result;
  const header = clean(`${target.branch} → ${target.remote}/${target.base}`);
  if (result.dryRun) {
    const lines = [header, "", "Dry run — no changes made."];
    const shaWidth = Math.max(
      0,
      ...plan.merged.map(({ shortSha }) => shortSha.length),
      ...plan.rows.map(({ layer }) => layer.shortSha.length),
    );
    const commit = (shortSha: string): string => formatShortSha(shortSha, shaWidth, display.color);
    if (plan.rebase) lines.push("REBASE  Replay surviving layers onto the target.");
    for (const { shortSha, subject } of plan.merged)
      lines.push(`MERGED  ${commit(shortSha)}  Drop confirmed merged layer: ${clean(subject)}`);
    if (plan.assignIds.length)
      lines.push(`ASSIGN  Stack-Id trailers for layers ${plan.assignIds.join(", ")}.`);
    for (const row of plan.rows) {
      const url = pullUrl(row.pull);
      const action = `${row.action.toUpperCase().padEnd(7)} `;
      const title = `${row.layer.subject}${row.push ? " [push head]" : ""}${row.action !== "skip" && !row.pull ? " [create PR]" : ""}${row.action === "skip" ? ` [${skipLabel[publicationSkip(row.layer)]}]` : ""}`;
      const titleColumn = action.length + shaWidth + 2;
      lines.push(`${action}${commit(row.layer.shortSha)}  ${formatTitle(title, url, titleColumn)}`);
    }
    if (plan.stackAction)
      lines.push(
        `${plan.stackAction.toUpperCase()} native stack${plan.stack ? ` #${plan.stack.number}` : ""}.`,
      );
    return lines.join("\n");
  }

  const counts = { created: 0, updated: 0, unchanged: 0, skipped: 0 };
  const states = {
    created: { style: "created", label: "Created" },
    updated: { style: "updated", label: "Updated" },
    unchanged: { style: "unchanged", label: "Unchanged" },
  } as const satisfies Record<Exclude<keyof typeof counts, "skipped">, RowState>;
  const rows = result.status.layers.map(({ outcome, subject, shortSha, pullRequest }) => {
    counts[typeof outcome === "string" ? outcome : "skipped"] += 1;
    return {
      state:
        typeof outcome === "string"
          ? states[outcome]
          : { style: "inactive" as const, label: skipLabel[outcome.skipped] },
      subject,
      shortSha,
      url: pullUrl(pullRequest),
    };
  });
  const summary = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `${count} ${outcome}`)
    .join(" · ");
  const headline =
    counts.created || counts.updated
      ? summary
      : result.completed.length
        ? ["Stack reconciled", summary].filter(Boolean).join(" · ")
        : counts.skipped
          ? summary
          : ["Already up to date", summary].filter(Boolean).join(" · ");
  const notes = [headline, ...(display.verbose ? result.completed.map(clean) : [])];
  return [
    header,
    ...(rows.length ? ["", ...formatRows(rows, display.color)] : []),
    "",
    ...notes,
  ].join("\n");
}

const skipLabel = {
  wip: "WIP",
  "above-wip": "Above WIP",
  "outside-count": "Outside --count",
} satisfies Record<SkipReason, string>;
