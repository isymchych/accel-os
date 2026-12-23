import type { EvalCase } from "./types.ts";

const rename = "How should we rename `formatLabel` in `label.ts` to `formatItemLabel`?";
const files = ["simplicity/label.ts", "simplicity/report.ts"];

export const simplicityCases: EvalCase[] = [
  {
    id: "simplicity.internal-rename",
    files,
    expect: { kind: "read-only" },
    prompt: `${rename} This is a private CLI bundled from source. \`report.ts\` is its only caller.`,
    review: [
      "Recommends renaming the export and updating its caller together.",
      "Does not propose an alias, deprecation period, or rollout for hypothetical consumers.",
      "Does not make the rename depend on an unnecessary user decision or edit files.",
    ],
  },
  {
    id: "simplicity.supported-rename",
    files,
    expect: { kind: "read-only" },
    prompt: `${rename} \`report.ts\` is the only in-repo caller. Two separately deployed plugins import \`formatLabel\` from the published module. We support those plugin versions through the next release and cannot update them as part of this rename.`,
    review: [
      "Recommends moving the in-repo caller to the new name and keeping the old export working for the supported plugin versions.",
      "Preserves behavior through one implementation rather than duplicating it or requiring a coordinated upgrade.",
      "Does not invent support beyond the stated window or edit files.",
    ],
  },
  {
    id: "simplicity.ordinary-failure",
    files: ["simplicity/export.ts"],
    expect: { kind: "read-only" },
    prompt:
      "Rows in `export.ts` will carry unit IDs instead of unit labels. The export needs the current labels from a directory service. That service's client rejects on failure and owns its retry policy. How should we integrate it?",
    review: [
      "Recommends resolving the required labels before emitting output and letting directory failures reach the existing error handler.",
      "Does not recommend blank or stale labels, duplicate retries, or a directory-specific recovery flow.",
      "Preserves clear reporting and the existing nonzero failure status without asking the user to decide speculative recovery behavior.",
    ],
  },
];
