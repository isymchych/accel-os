/**
 * Replace Pi's built-in `bash` tool with a shell execution wrapper owned by this config.
 *
 * Keep Pi's execution, live updates and raw logs. Resolve per-call cwd and summarize
 * repetitive progress and oversized output in the final text only.
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import {
  createBashToolDefinition,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  defineTool,
  truncateHead,
  truncateTail,
  type AgentToolResult,
  type AgentToolUpdateCallback,
  type BashToolDetails,
  type ExtensionAPI,
  type ExtensionToolContext,
  type Theme,
  type ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";

import { isRecord } from "../../shared/guards.ts";

export const shellToolSchema = Type.Object(
  {
    command: Type.String({ description: "Bash command to execute" }),
    timeout: Type.Optional(
      Type.Number({ description: "Timeout in seconds (optional, no default timeout)" }),
    ),
    cwd: Type.Optional(
      Type.String({
        description:
          "Working directory for this command. Defaults to the session working directory; relative values resolve from it.",
      }),
    ),
  },
  { additionalProperties: false },
);

type ShellToolParams = Static<typeof shellToolSchema>;

interface ShellToolRenderState {
  startedAt: number | undefined;
  endedAt: number | undefined;
  interval: NodeJS.Timeout | undefined;
}

const resultRenderer = createBashToolDefinition(process.cwd());

function expandHome(input: string): string {
  if (input === "~") {
    return homedir();
  }
  if (input.startsWith("~/")) {
    return path.join(homedir(), input.slice(2));
  }
  return input;
}

export function resolveShellToolCwd(sessionCwd: string, requestedCwd: string | undefined): string {
  if (requestedCwd === undefined || requestedCwd.length === 0) {
    return sessionCwd;
  }

  const expanded = expandHome(requestedCwd);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(sessionCwd, expanded);
}

export async function assertDirectory(filePath: string): Promise<void> {
  let metadata;
  try {
    metadata = await stat(filePath);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cwd does not exist: ${filePath}\n${message}`, { cause: error });
  }

  if (!metadata.isDirectory()) {
    throw new Error(`cwd is not a directory: ${filePath}`);
  }
}

function formatRelativeCwd(sessionCwd: string, commandCwd: string): string {
  const relativePath = path.relative(sessionCwd, commandCwd);
  return relativePath.length === 0 ? "." : relativePath;
}

function renderCall(
  args: ShellToolParams,
  theme: Theme,
  context: {
    cwd: string;
    executionStarted: boolean;
    lastComponent: unknown;
    state: ShellToolRenderState;
  },
): Text {
  const state = context.state;
  if (context.executionStarted && state.startedAt === undefined) {
    state.startedAt = Date.now();
    state.endedAt = undefined;
  }

  const text = context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
  const commandDisplay = args.command.length === 0 ? "..." : args.command;
  const commandCwd = resolveShellToolCwd(context.cwd, args.cwd);

  let line = theme.fg("toolTitle", theme.bold(`$ ${commandDisplay}`));
  if (args.cwd !== undefined && args.cwd.length > 0) {
    line += theme.fg("muted", ` (cwd ${formatRelativeCwd(context.cwd, commandCwd)})`);
  }
  if (args.timeout !== undefined) {
    line += theme.fg("muted", ` (timeout ${args.timeout}s)`);
  }

  text.setText(line);
  return text;
}

function collapseProgress(text: string): string {
  if (!text.includes("%")) return text;

  // Only collapse consecutive updates of the same meter. Plain percentages
  // need carriage-return redraws; newline-delimited data may be measurements.
  const percent = /(?<![\d.])\d{1,3}(?:\.\d{1,2})?%/u;
  const bar = /\[[#=><. \u2580-\u259f-]+\]|\|[#=><. \u2580-\u259f-]+\|/u;
  const chunks: string[] = [];
  let previous: string | undefined;
  let redraw = false;
  for (const [chunk, line, ending] of text.matchAll(/([^\r\n]*)(\r\n?|\n|$)/gu)) {
    if (!chunk) break;
    const plain = stripVTControlCharacters(line ?? "");
    const hasBar = bar.test(plain);
    const meter = hasBar
      ? plain.replace(bar, "[]").replace(/\[\]\s*\d+\/(\d+)\s*\[\d+:[^\]]*\]$/u, "[]/$1")
      : plain;
    const key = percent.test(meter) ? meter.replace(percent, "%").trim() : undefined;
    if (key !== undefined && key === previous && (redraw || hasBar)) {
      chunks.pop();
    }
    chunks.push(chunk);
    previous = key;
    redraw = ending === "\r";
  }
  return chunks.join("");
}

function summarizeOutput(output: string): string {
  const text = collapseProgress(output);
  if (!truncateHead(text).truncated) return text;

  const maxBytes = Math.floor(DEFAULT_MAX_BYTES / 3);
  const maxLines = Math.floor(DEFAULT_MAX_LINES / 3);
  const head = truncateHead(text, { maxBytes, maxLines });
  const start = head.firstLineExceedsLimit
    ? new TextDecoder().decode(Buffer.from(text).subarray(0, maxBytes), { stream: true })
    : head.content;
  const tail = truncateTail(text, {
    maxBytes: DEFAULT_MAX_BYTES - Buffer.byteLength(start),
    maxLines: DEFAULT_MAX_LINES - Math.max(1, head.outputLines),
  });
  return `${start}\n[... middle omitted ...]\n${tail.content}`;
}

export async function executeShellTool(
  toolCallId: string,
  params: ShellToolParams,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback<BashToolDetails | undefined> | undefined,
  ctx: ExtensionToolContext,
): Promise<AgentToolResult<BashToolDetails | undefined>> {
  const commandCwd = resolveShellToolCwd(ctx.cwd, params.cwd);
  await assertDirectory(commandCwd);

  const bashTool = createBashToolDefinition(commandCwd);
  const result = await bashTool.execute(
    toolCallId,
    params.timeout === undefined
      ? { command: params.command }
      : { command: params.command, timeout: params.timeout },
    signal,
    onUpdate,
    // Pi prioritizes the execution context's cwd over the factory's fallback.
    { ...ctx, cwd: commandCwd },
  );

  // Pi's display snapshot only has the tail. Its bounded structured output
  // includes both ends unless saving the full log failed.
  const data = result.structuredContent;
  if (
    !isRecord(data) ||
    typeof data["output"] !== "string" ||
    typeof data["exit_code"] !== "number" ||
    result.details?.fullOutputError
  ) {
    return result;
  }
  const output = data["output"];
  if (!output || (!result.details?.truncation && !output.includes("%"))) return result;

  let text = summarizeOutput(output);
  if (result.details?.fullOutputPath) text += `\n\n[Full output: ${result.details.fullOutputPath}]`;
  if (result.isError) text += `\n\nCommand exited with code ${data["exit_code"]}`;
  return { ...result, content: [{ type: "text", text }] };
}

export default function shellToolExtension(pi: ExtensionAPI): void {
  const tool = defineTool<
    typeof shellToolSchema,
    BashToolDetails | undefined,
    ShellToolRenderState
  >({
    name: "bash",
    label: "bash",
    description:
      "Execute Bash. Combined stdout/stderr collapses repeated progress and shows both ends beyond 2000 lines or 50KB.",
    promptSnippet: "Execute bash commands with optional per-command cwd",
    promptGuidelines: [
      "Directory changes do not persist between bash calls. For nested projects, set `cwd` explicitly instead of using `cd ... &&`. Never infer the working directory from the files or project under discussion.",
    ],
    parameters: shellToolSchema,
    execute: executeShellTool,
    renderCall,
    renderResult(result, options: ToolRenderResultOptions, theme, context) {
      if (resultRenderer.renderResult === undefined) {
        return new Text("", 0, 0);
      }
      return resultRenderer.renderResult(result, options, theme, context);
    },
  });

  pi.registerTool(tool);
}
