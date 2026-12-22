import assert from "node:assert/strict";
import test from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import type { EnhancedReadDetails } from "./execute.ts";
import readToolExtension, { renderExpandedText } from "./index.ts";

type ReadTheme = Pick<Theme, "fg" | "bold">;

const theme = {
  fg(_color: string, text: string): string {
    return text;
  },
  bold(text: string): string {
    return text;
  },
} satisfies ReadTheme;

test("renders expanded output without terminal control sequences", () => {
  const rendered = renderExpandedText(
    [
      { type: "text", text: "plain \u001b[31mred\u001b[0m" },
      { type: "image" },
      { type: "text", text: "\u001b]8;;https://example.test\u0007link\u001b]8;;\u0007" },
      { type: "text", text: "\u001b_cursor-marker\u001b\\" },
    ],
    theme,
  );

  assert.equal(rendered, "\nplain red\nlink\n");
  assert.equal(rendered.includes("\u001b"), false);
});

test("keeps every read target, including failures and truncation, visible when collapsed", () => {
  let toolDefinition:
    | {
        renderShell?: string;
        renderResult: (
          result: { content: Array<{ type: "text"; text: string }>; details: EnhancedReadDetails },
          options: { expanded: boolean; isPartial: boolean },
          theme: ReadTheme,
          context: {
            lastComponent: unknown;
            isError: boolean;
          },
        ) => { render: (width: number) => string[] };
      }
    | undefined;
  const pi = {
    registerTool(tool: typeof toolDefinition): void {
      toolDefinition = tool;
    },
  };

  readToolExtension(pi as never);
  assert.ok(toolDefinition);

  const context = {
    lastComponent: undefined,
    isError: false,
  };
  const result = {
    content: [{ type: "text" as const, text: "source output" }],
    details: {
      directoryEntryLimitReached: true,
      targets: [
        { path: "a.ts", kind: "file", lineCount: 80, truncated: true },
        { path: "src", kind: "directory", entryCount: 4 },
        { path: "logo.png", kind: "image" },
        { path: "missing.ts", kind: "error" },
      ],
    } satisfies EnhancedReadDetails,
  };
  const collapsed = toolDefinition.renderResult(
    result,
    { expanded: false, isPartial: false },
    theme,
    context,
  );
  assert.deepEqual(
    collapsed.render(100).map((line) => line.trimEnd()),
    [
      "a.ts (80L, truncated)",
      "src (4 entries)",
      "logo.png (image)",
      "missing.ts (failed)",
      "[Directory entry limit reached]",
    ],
  );
  assert.notEqual(toolDefinition.renderShell, "self");

  const expanded = toolDefinition.renderResult(
    result,
    { expanded: true, isPartial: false },
    theme,
    {
      ...context,
      lastComponent: collapsed,
    },
  );
  assert.match(expanded.render(100).join("\n"), /source output/u);
});
