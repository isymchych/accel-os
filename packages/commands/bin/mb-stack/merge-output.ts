import type { MergeResult } from "./merge.ts";
import { clean, formatRows, pullUrl } from "./output.ts";
import type { OutputRow, RowState } from "./output.ts";

const states = {
  preview: { style: "passed", label: "Eligible" },
  merged: { style: "passed", label: "Merged" },
  queued: { style: "pending", label: "Queued—not merged" },
  pending: { style: "pending", label: "Unconfirmed" },
} as const satisfies Record<MergeResult["outcome"], RowState>;

function layerCount(count: number): string {
  return `${count} ${count === 1 ? "layer" : "layers"}`;
}

export function formatMergeReceipt(result: MergeResult, color: boolean): string {
  const target = `${clean(result.repository)}:${clean(result.base)}`;
  const stack = result.stackNumber === null ? "" : ` (stack #${result.stackNumber})`;
  const lines = [`${target}${stack}`];
  const rows = result.layers.map<OutputRow>(({ layer, pull }) => ({
    state: states[result.outcome],
    shortSha: layer.shortSha,
    subject: layer.subject,
    url: pullUrl(pull),
  }));
  if (result.outcome === "preview" && result.blocker) {
    const { layer, pull, reason } = result.blocker;
    rows.push({
      state: { style: "blocked", label: reason.charAt(0).toUpperCase() + reason.slice(1) },
      shortSha: layer.shortSha,
      subject: layer.subject,
      url: pullUrl(pull),
    });
  }
  const entries = formatRows(rows, color);
  if (entries.length) lines.push("", ...entries);
  lines.push("");
  if (result.outcome === "preview") {
    const eligible = result.layers.length;
    if (result.eligible) {
      lines.push(`Would request merge for ${layerCount(eligible)}.`);
    } else {
      const { requestedCount } = result;
      const reason =
        requestedCount === null
          ? "No eligible layers."
          : `Requested ${layerCount(requestedCount)}; only ${eligible} ${eligible === 1 ? "is" : "are"} eligible.`;
      lines.push(`${reason} No merge would be requested.`);
    }
  } else {
    lines.push(
      result.outcome === "merged"
        ? `Merged as ${result.mergeSha}. Run mb-stack update to reconcile local history.`
        : result.outcome === "queued"
          ? "Run mb-stack status to check queue progress."
          : "Check GitHub before retrying the unconfirmed merge request.",
    );
    if (result.requestId) lines.push(`Merge request: ${clean(result.requestId)}`);
  }
  return lines.join("\n");
}
