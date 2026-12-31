/**
 * Structured clarification questions for terminal Pi and RPC clients.
 *
 * Offers authored choices and free text, preserving drafts until explicit
 * submission. Cancellation never submits partial decisions. The tool is
 * model-only so user interaction cannot be hidden inside a codemode script.
 */
import { basename } from "node:path";

import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

import {
  createNotificationId,
  sendUnfocusedKittyNotification,
  type KittyNotification,
} from "../shared/notify.ts";
import { QuestionnaireDialog } from "./dialog.ts";
import {
  type Answer,
  formatResult,
  normalizeQuestions,
  Parameters,
  type Params,
  type Question,
  type Result,
} from "./questionnaire.ts";

export const TOOL_NAME = "ask_user_question";

function createQuestionnaireNotification(cwd: string): KittyNotification {
  return {
    id: createNotificationId("questionnaire"),
    title: "Pi needs your input",
    body: `${basename(cwd)} is waiting`,
  };
}

export async function showQuestionnaire(
  ctx: Pick<ExtensionToolContext, "cwd" | "ui">,
  questions: readonly Question[],
  signal?: AbortSignal,
  notify: (notification: KittyNotification) => void = sendUnfocusedKittyNotification,
): Promise<Result> {
  if (signal?.aborted) return { status: "aborted", answers: [] };
  let removeAbortListener = (): void => {};
  try {
    return await ctx.ui.custom<Result>((tui, theme, keybindings, done) => {
      let finished = false;
      const finish = (result: Result): void => {
        if (finished) return;
        finished = true;
        removeAbortListener();
        done(result);
      };
      const dialog = new QuestionnaireDialog(questions, tui, theme, keybindings, finish, () => {
        removeAbortListener();
      });
      const abort = (): void => {
        finish({ status: "aborted", answers: [] });
      };
      removeAbortListener = (): void => signal?.removeEventListener("abort", abort);
      signal?.addEventListener("abort", abort, { once: true });
      // The signal can change between the initial guard and factory invocation.
      if (signal?.aborted) {
        abort();
        return dialog;
      }
      notify(createQuestionnaireNotification(ctx.cwd));
      return dialog;
    });
  } finally {
    removeAbortListener();
  }
}

async function askViaRpc(
  ui: ExtensionToolContext["ui"],
  questions: readonly Question[],
  signal: AbortSignal,
): Promise<Result> {
  const answers: Answer[] = [];
  const custom = "Write my own";
  const isAborted = (): boolean => signal.aborted;
  for (const { id, prompt, options } of questions) {
    if (isAborted()) return { status: "aborted", answers: [] };
    // RPC returns display strings, so number choices even when their labels coincide.
    const choices = options.map(
      ({ label, description }, index) =>
        `${index + 1}. ${label}${description ? ` — ${description}` : ""}`,
    );
    const selected = await ui.select(prompt, [...choices, custom], { signal });
    if (isAborted()) return { status: "aborted", answers: [] };
    if (selected === custom) {
      let text: string | undefined;
      do {
        text = await ui.input(prompt, "Enter your answer", { signal });
        if (isAborted()) return { status: "aborted", answers: [] };
        if (text === undefined) return { status: "cancelled", answers: [] };
      } while (!text.trim());
      answers.push({ id, prompt, kind: "custom", text });
    } else {
      const option = selected === undefined ? undefined : options[choices.indexOf(selected)];
      if (!option) return { status: "cancelled", answers: [] };
      answers.push({ id, prompt, kind: "choice", value: option.value, label: option.label });
    }
  }
  return { status: "submitted", answers };
}

function supportsQuestionnaire({
  mode,
  hasUI,
}: Pick<ExtensionToolContext, "mode" | "hasUI">): boolean {
  return mode === "tui" || (mode === "rpc" && hasUI);
}

export default function askUserQuestionExtension(pi: ExtensionAPI): void {
  let sessionAbort = new AbortController();
  const hideWithoutUi = (
    _event: unknown,
    ctx: Pick<ExtensionToolContext, "mode" | "hasUI">,
  ): void => {
    if (!supportsQuestionnaire(ctx) && pi.getActiveTools().includes(TOOL_NAME)) {
      pi.setActiveTools(pi.getActiveTools().filter((name) => name !== TOOL_NAME));
    }
  };
  pi.on("session_start", (event, ctx) => {
    sessionAbort = new AbortController();
    hideWithoutUi(event, ctx);
  });
  pi.on("before_agent_start", hideWithoutUi);
  pi.on("session_shutdown", () => {
    sessionAbort.abort();
  });

  const tool: ToolDefinition<typeof Parameters, Result | undefined> = {
    name: TOOL_NAME,
    label: "Ask User Question",
    description:
      "Present user questions as concise choices with a free-text alternative when structured options make answering easier.",
    promptSnippet: "Make needed user input easier with concise choices or free text.",
    promptGuidelines: [
      "When you need user input and can offer meaningful choices, use ask_user_question for clarifications, approvals, and decisions, including yes/no confirmations. Don't add checkpoints. Use plain chat only for open-ended questions without meaningful choices.",
      "Ask one focused question by default; group only closely related decisions. Offer distinct, concise choices (ideally 2-4) with relevant trade-offs. Use action labels like 'Delete file' instead of 'Yes'. Omit Other; free text is automatic.",
      "When you have a recommendation, put it first, mark it as recommended, and briefly explain why.",
      "Answers don't authorize unrelated work. Cancellation submits no answers; repeat only on request.",
    ],
    parameters: Parameters,
    exposure: "model-only",
    executionMode: "sequential",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: false,
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (!supportsQuestionnaire(ctx)) {
        const details: Result = { status: "unavailable", answers: [] };
        return { content: [{ type: "text", text: formatResult(details) }], details, isError: true };
      }
      const questions = normalizeQuestions(params);
      const signals = [sessionAbort.signal, signal ?? ctx.signal].filter(
        (value): value is AbortSignal => value !== undefined,
      );
      const combinedSignal = AbortSignal.any(signals);
      const details =
        ctx.mode === "rpc"
          ? await askViaRpc(ctx.ui, questions, combinedSignal)
          : await showQuestionnaire(ctx, questions, combinedSignal);
      return { content: [{ type: "text", text: formatResult(details) }], details };
    },
    renderCall(args, theme) {
      const partial: Partial<Params> = args;
      const questions = partial.questions ?? [];
      return new Text(
        theme.fg("toolTitle", theme.bold("ask_user_question ")) +
          theme.fg("muted", `${questions.length} question(s)`) +
          (questions.length ? "\n" + questions.map((question) => question.prompt).join("\n") : ""),
        0,
        0,
      );
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details) {
        return new Text(
          result.content
            .filter((item) => item.type === "text")
            .map((item) => item.text)
            .join("\n"),
          0,
          0,
        );
      }
      return new Text(
        theme.fg(details.status === "submitted" ? "success" : "warning", formatResult(details)),
        0,
        0,
      );
    },
  };
  pi.registerTool(tool);
}
