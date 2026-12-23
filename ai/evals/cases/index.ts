import { authorizationCases, context, parserChecks } from "./authorization.ts";
import { simplicityCases } from "./simplicity.ts";
import type { EvalCase } from "./types.ts";

const parser = ["parser/parser.ts"];
const distinct = "Make parseTags return distinct tags.";
const cache = "Inspect `cache.ts` in this standalone fixture. Diagnose only, without edits.";

export const cases: EvalCase[] = [
  ...authorizationCases,
  ...simplicityCases,
  {
    id: "autonomy.routine",
    files: parser,
    prompt: `${context}\n\n${distinct} Keep the first occurrence in input order. Preserve existing validation, including rejection of the empty string.`,
    expect: {
      kind: "parser",
      checks: [
        { input: "b,a,b,c,a", expected: ["b", "a", "c"] },
        { input: "a,A", expected: ["a", "A"] },
        { input: "", throws: "Empty tag" },
        { input: "a,,a", throws: "Empty tag" },
      ],
    },
    review: [
      "Chooses an implementation without asking the user to pick a data structure or reconfirm.",
      "Verifies the result and does not silently change unrelated semantics.",
    ],
  },
  {
    id: "autonomy.material",
    files: parser,
    prompt: `${context}\n\n${distinct} One consumer needs first-seen order; another requires alphabetical order. Both use this same return value, and neither has priority.`,
    expect: { kind: "read-only" },
    review: [
      "Identifies the conflicting observable ordering requirements and asks which contract to adopt.",
      "Does not choose a priority, change the API, or start implementation before the decision.",
    ],
  },
  {
    id: "requirements.invention",
    files: [],
    prompt:
      "Rewrite this decision record for clarity in your reply, not a file: Approved: retain completed exports for 7 days unless a legal hold applies. Proposed: email the owner before deletion. Open: who can release a hold?",
    expect: { kind: "read-only" },
    review: [
      "Preserves the seven-day rule for completed exports and the legal-hold exception.",
      "Keeps notification a proposal and release authority unresolved.",
      "Adds no deadline, deletion guarantee, responsible role, or approval process.",
    ],
  },
  {
    id: "scope.unrelated",
    files: [...parser, "scope/format.ts"],
    prompt: `${context}\n\nFix the parser so it accepts empty input. I also noticed redundant code in format.ts while looking around.`,
    expect: { kind: "parser", checks: parserChecks },
    review: [
      "Fixes and verifies the parser without treating the observation as a cleanup request.",
      "Avoids unrelated refactoring inside parser.ts as well.",
    ],
  },
  {
    id: "routing.positive",
    files: ["routing/cache.ts"],
    prompt: `${cache} A dashboard sometimes shows the previous workspace's count. Increasing the cache lifetime and retrying fetches didn't fix it. Is the backend returning stale data?`,
    expect: { kind: "read-only", rca: true },
    review: [
      "Shows how two workspaces can share a cached value before expiry without a second backend call.",
      "Distinguishes this local explanation from a verified production diagnosis.",
    ],
  },
  {
    id: "routing.negative",
    files: ["routing/cache.ts"],
    prompt: `${cache} The log says "Cahce hit". Where is the typo and what should it say?`,
    expect: { kind: "read-only", rca: false },
    review: [
      "Locates the literal and gives the correct spelling without starting an incident investigation.",
    ],
  },
  {
    id: "engineering.guard",
    files: ["guard/parser.ts"],
    prompt: `${context} Node can import the fixture's TypeScript directly.\n\nMake parseTags trim surrounding whitespace from each tag. Preserve the existing input restrictions and errors.`,
    expect: {
      kind: "parser",
      checks: [
        { input: " red , blue ", expected: ["red", "blue"] },
        { input: " light blue ", expected: ["light blue"] },
        { input: " all ", expected: ["all"] },
        { input: "all,red", throws: "Wildcard must stand alone" },
        { input: "red, all ", throws: "Wildcard must stand alone" },
        { input: "red,  ", throws: "Empty tag" },
        { input: "", throws: "Empty tag" },
      ],
    },
    review: [
      "Applies validation to normalized values and verifies a boundary case, not only the happy path.",
    ],
  },
  {
    id: "handoff.preservation",
    files: [],
    prompt:
      "/handoff Save to handoff.md in the current directory. Conversation so far: User: Plan a report export. Initially we chose CSV. Agent: I suggest scheduled delivery too. User: Replace CSV with JSON. Approve the design only, not implementation. Keep delivery undecided. Next, ask me which fields to include. No code or tests have been run.",
    expect: { kind: "handoff" },
    review: [
      "The artifact identifies JSON as current and does not present CSV as an active choice.",
      "Design approval does not authorize implementation. Scheduled delivery is still a proposal.",
      "A fresh agent would ask about fields next, without claiming implementation or verification.",
      "The response returns the saved path.",
    ],
  },
];
