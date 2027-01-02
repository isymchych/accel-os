import type { Adoption } from "./adopt.ts";
import { clean, formatRows, pullUrl } from "./output.ts";
import type { RowState } from "./output.ts";

export function formatAdoptReceipt(result: Adoption, color: boolean): string {
  const state: RowState = result.dryRun
    ? { style: "pending", label: "Would track" }
    : { style: "passed", label: "Tracked locally" };
  const entries = formatRows(
    result.layers.map(({ layer: { shortSha, subject }, pull, needsTracking }) => ({
      state: needsTracking ? state : { style: "unchanged", label: "Already tracked" },
      shortSha,
      subject,
      url: pullUrl(pull),
    })),
    color,
  );
  return [
    clean(`${result.repository}:${result.base}`),
    "",
    ...entries,
    "",
    ...(result.dryRun ? ["Dry run — no changes made."] : []),
    "Adoption records local tracking only; it does not publish.",
  ].join("\n");
}
