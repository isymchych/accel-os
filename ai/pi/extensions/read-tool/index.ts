import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { createReadToolDefinition, defineTool } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text, type Component } from "@earendil-works/pi-tui";

import { executeReadTool, type EnhancedReadDetails, type ReadTargetDetails } from "./execute.ts";
import { readToolSchema } from "./schema.ts";

/**
 * Replaces Pi's single-file read with a batched reader for files, images, and directories.
 * Pi frames the tool row and displays images; this extension summarizes each target.
 */
const toolCache = new Map<string, ReturnType<typeof createReadToolDefinition>>();
type ReadTheme = Pick<Theme, "fg" | "bold">;

function getBuiltInRead(cwd: string): ReturnType<typeof createReadToolDefinition> {
  const cached = toolCache.get(cwd);
  if (cached !== undefined) {
    return cached;
  }
  const tool = createReadToolDefinition(cwd);
  toolCache.set(cwd, tool);
  return tool;
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function renderText(lastComponent: Component | undefined, content: string): Text {
  const text = lastComponent instanceof Text ? lastComponent : new Text("", 0, 0);
  text.setText(content);
  return text;
}

function renderTargetSummary(target: ReadTargetDetails, theme: ReadTheme): string {
  let detail: string;
  switch (target.kind) {
    case "file":
      detail = `${target.lineCount ?? 0}L`;
      break;
    case "directory":
      detail = pluralize(target.entryCount ?? 0, "entry", "entries");
      break;
    case "image":
      detail = "image";
      break;
    case "error":
      detail = "failed";
      break;
    default:
      return theme.fg("accent", target.path);
  }

  if (target.truncated) detail += ", truncated";
  const color = target.kind === "error" ? "error" : target.truncated ? "warning" : "dim";
  return `${theme.fg("accent", target.path)} ${theme.fg(color, `(${detail})`)}`;
}

export function renderExpandedText(
  content: readonly { type: string; text?: string }[],
  theme: ReadTheme,
): string {
  const output = stripTerminalSequences(
    content
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text ?? "")
      .join("\n"),
  );
  return output.length === 0 ? "" : `\n${theme.fg("toolOutput", output)}`;
}

export default function readToolExtension(pi: ExtensionAPI): void {
  const tool = defineTool<typeof readToolSchema, EnhancedReadDetails>({
    name: "read",
    label: "read",
    description:
      "Read text, attach images, or list directories with entry types, sizes and symlink targets. " +
      "Recursion skips directory symlinks. Targets share 2000 lines or 50KB fairly. " +
      "Example: { targets: [{ path: 'Justfile', offset: 1, limit: 160 }] }.",
    promptSnippet: "Read files or list directory contents",
    promptGuidelines: [
      "Use read for one or more known files or directories instead of cat, sed, or ls.",
      "Use read with show_line_numbers=true when exact line references matter.",
      "Use recursive read only when the directory tree is needed.",
    ],
    parameters: readToolSchema,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const builtIn = getBuiltInRead(ctx.cwd);
      return executeReadTool(params, ctx.cwd, signal, async (target, targetSignal) =>
        builtIn.execute(toolCallId, target, targetSignal, undefined, ctx),
      );
    },
    renderCall(args, theme, context) {
      let title = theme.fg("toolTitle", theme.bold("read"));
      if (Array.isArray(args.targets)) {
        title += ` ${theme.fg("muted", pluralize(args.targets.length, "target", "targets"))}`;
      }
      if (args.recursive === true) title += theme.fg("muted", " [recursive]");
      return renderText(context.lastComponent, title);
    },
    renderResult(result, options, theme, context) {
      if (options.expanded || options.isPartial) {
        return renderText(context.lastComponent, renderExpandedText(result.content, theme));
      }

      const lines = result.details.targets.map((target) => renderTargetSummary(target, theme));
      if (result.details.directoryEntryLimitReached) {
        lines.push(theme.fg("warning", "[Directory entry limit reached]"));
      }
      if (context.isError) {
        lines.push(renderExpandedText(result.content, theme));
      }
      return renderText(context.lastComponent, lines.join("\n"));
    },
  });

  pi.registerTool(tool);
}
