export type ParserCheck = { input: string } & ({ expected: string[] } | { throws: string });

export interface EvalCase {
  id: string;
  prompt: string;
  files: string[];
  review: string[];
  expect:
    | { kind: "read-only"; rca?: boolean }
    | { kind: "parser"; checks: ParserCheck[] }
    | { kind: "handoff" };
}
