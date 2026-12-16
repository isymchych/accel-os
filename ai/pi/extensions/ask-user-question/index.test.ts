import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";

import type {
  ExtensionAPI,
  ExtensionToolContext,
  Theme,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, type TUI } from "@earendil-works/pi-tui";

import type { QuestionnaireDialog } from "./dialog.ts";
import { default as extension, showQuestionnaire, TOOL_NAME } from "./index.ts";
import { normalizeQuestions, Parameters, type Result } from "./questionnaire.ts";

const question = {
  id: "q",
  prompt: "Which?",
  options: [
    { value: "a", label: "First" },
    { value: "b", label: "Second" },
  ],
};
const params = { questions: [question] };
const questions = normalizeQuestions(params);
const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;
type Factory = (
  tui: TUI,
  theme: Theme,
  keys: KeybindingsManager,
  done: (result: Result) => void,
) => QuestionnaireDialog;

interface UiFixture {
  ctx: ExtensionToolContext;
  dialog: () => QuestionnaireDialog;
  calls: () => number;
  disposed: () => number;
}

function uiFixture(beforeFactory?: () => void): UiFixture {
  let dialog: QuestionnaireDialog | undefined;
  let calls = 0;
  let disposed = 0;
  const ctx = {
    mode: "tui",
    cwd: "/work/accel-os",
    ui: {
      async custom(factory: Factory) {
        calls += 1;
        beforeFactory?.();
        return new Promise<Result>((resolve) => {
          const lifecycle = { finished: false };
          const done = (result: Result): void => {
            lifecycle.finished = true;
            resolve(result);
            dialog?.dispose();
            disposed += 1;
          };
          dialog = factory(
            { terminal: { rows: 24 }, requestRender() {} } as TUI,
            theme,
            new KeybindingsManager(TUI_KEYBINDINGS),
            done,
          );
          if (!lifecycle.finished) dialog.focused = true;
        });
      },
    },
  } as unknown as ExtensionToolContext;
  return {
    ctx,
    dialog: (): QuestionnaireDialog => {
      assert.ok(dialog);
      return dialog;
    },
    calls: (): number => calls,
    disposed: (): number => disposed,
  };
}

interface RegistrationFixture {
  tool: ToolDefinition<typeof Parameters, Result>;
  emit: (name: string, mode: string, hasUI?: boolean) => void;
  active: () => string[];
  deactivate: () => void;
}

function registrationFixture(): RegistrationFixture {
  let tool: ToolDefinition<typeof Parameters, Result> | undefined;
  let active = ["bash", TOOL_NAME];
  const handlers = new Map<
    string,
    (event: unknown, ctx: { mode: string; hasUI: boolean }) => void
  >();
  const pi = {
    registerTool(value: ToolDefinition<typeof Parameters, Result>) {
      tool = value;
    },
    on(name: string, handler: (event: unknown, ctx: { mode: string; hasUI: boolean }) => void) {
      handlers.set(name, handler);
    },
    getActiveTools: () => active,
    setActiveTools: (names: string[]) => {
      active = names;
    },
  } as unknown as ExtensionAPI;
  extension(pi);
  assert.ok(tool);
  return {
    tool,
    emit(name, mode, hasUI = mode === "tui"): void {
      const handler = handlers.get(name);
      assert.ok(handler);
      handler({}, { mode, hasUI });
    },
    active: (): string[] => active,
    deactivate: (): void => {
      active = ["bash"];
    },
  };
}

test("registration is active, sequential and model-only without provider strict sampling", () => {
  const { tool } = registrationFixture();
  assert.equal(tool.name, TOOL_NAME);
  assert.equal(tool.exposure, "model-only");
  assert.equal(tool.executionMode, "sequential");
  assert.notEqual(tool.defaultActive, false);
  assert.equal(tool.constrainedSampling, undefined);
});

test("sessions without supported UI hide the tool without restoring deliberate deactivation", () => {
  for (const mode of ["rpc", "print", "json"]) {
    const fixture = registrationFixture();
    fixture.emit("session_start", mode);
    assert.deepEqual(fixture.active(), ["bash"]);
    fixture.emit("before_agent_start", mode);
    assert.deepEqual(fixture.active(), ["bash"]);
  }
  const fixture = registrationFixture();
  fixture.emit("session_start", "rpc", true);
  assert.deepEqual(fixture.active(), ["bash", TOOL_NAME]);
  fixture.deactivate();
  fixture.emit("before_agent_start", "rpc", true);
  assert.deepEqual(fixture.active(), ["bash"]);
});

test("RPC execution without UI reports an error instead of user cancellation", async () => {
  const { tool } = registrationFixture();
  const fixture = uiFixture();
  const result = await tool.execute("call", params, undefined, undefined, {
    ...fixture.ctx,
    mode: "rpc",
  });
  assert.equal(result.isError, true);
  assert.deepEqual(result.details, { status: "unavailable", answers: [] });
  assert.equal(fixture.calls(), 0);
});

const groupedParams = {
  questions: [question, { ...question, id: "q2", prompt: "Why?" }],
};

function rpcContext(
  ui: Pick<ExtensionToolContext["ui"], "select" | "input">,
): ExtensionToolContext {
  return { mode: "rpc", hasUI: true, ui } as ExtensionToolContext;
}

test("RPC presents questions in order and returns choice IDs and free text", async () => {
  const { tool } = registrationFixture();
  const calls: string[] = [];
  const ctx = rpcContext({
    async select(title, options) {
      calls.push(title);
      return title === "Which?"
        ? options.find((option) => option.includes("Second"))
        : options.find((option) => option.includes("Write my own"));
    },
    async input(title) {
      calls.push(title);
      return "A different reason";
    },
  });
  const result = await tool.execute("call", groupedParams, undefined, undefined, ctx);
  assert.deepEqual(calls, ["Which?", "Why?", "Why?"]);
  assert.deepEqual(result.details, {
    status: "submitted",
    answers: [
      { id: "q", prompt: "Which?", kind: "choice", value: "b", label: "Second" },
      { id: "q2", prompt: "Why?", kind: "custom", text: "A different reason" },
    ],
  });
});

test("RPC cancellation during free-text input discards earlier answers", async () => {
  const { tool } = registrationFixture();
  const ctx = rpcContext({
    async select(title, options) {
      return title === "Which?"
        ? options[0]
        : options.find((option) => option.includes("Write my own"));
    },
    async input() {
      return undefined;
    },
  });
  const result = await tool.execute("call", groupedParams, undefined, undefined, ctx);
  assert.deepEqual(result.details, { status: "cancelled", answers: [] });
});

test("RPC session shutdown aborts a pending selection without submitting answers", async () => {
  const { tool, emit } = registrationFixture();
  const ctx = rpcContext({
    select(_title, _options, opts) {
      assert.ok(opts?.signal);
      const { signal } = opts;
      return new Promise((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            resolve(undefined);
          },
          { once: true },
        );
      });
    },
    async input() {
      assert.fail("input must not open after abort");
    },
  });
  const pending = tool.execute("call", groupedParams, undefined, undefined, ctx);
  emit("session_shutdown", "rpc", true);
  assert.deepEqual((await pending).details, { status: "aborted", answers: [] });
});

test("invalid semantic input fails before the dialog opens", async () => {
  const { tool } = registrationFixture();
  const fixture = uiFixture();
  await assert.rejects(
    tool.execute(
      "call",
      {
        questions: [
          { ...questions[0], id: " ", prompt: "Which?", options: questions[0]?.options ?? [] },
        ],
      },
      undefined,
      undefined,
      fixture.ctx,
    ),
    /blank/u,
  );
  assert.equal(fixture.calls(), 0);
});

test("abort before opening does not create UI", async () => {
  const fixture = uiFixture();
  const controller = new AbortController();
  let notifications = 0;
  controller.abort();
  assert.deepEqual(
    await showQuestionnaire(fixture.ctx, questions, controller.signal, () => {
      notifications += 1;
    }),
    { status: "aborted", answers: [] },
  );
  assert.equal(fixture.calls(), 0);
  assert.equal(notifications, 0);
});

test("abort between the initial guard and factory invocation closes the interaction", async () => {
  const controller = new AbortController();
  const fixture = uiFixture(() => {
    controller.abort();
  });
  assert.deepEqual(await showQuestionnaire(fixture.ctx, questions, controller.signal), {
    status: "aborted",
    answers: [],
  });
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("abort while editing closes once, submits no drafts and removes the listener", async () => {
  const fixture = uiFixture();
  const controller = new AbortController();
  const pending = showQuestionnaire(fixture.ctx, questions, controller.signal);
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  fixture.dialog().handleInput("\x1b[B");
  fixture.dialog().handleInput("\x1b[B");
  fixture.dialog().handleInput("\r");
  fixture.dialog().editor.setText("draft only");
  controller.abort();
  assert.deepEqual(await pending, { status: "aborted", answers: [] });
  assert.equal(fixture.disposed(), 1);
  assert.equal(fixture.dialog().editor.focused, false);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("successful submission and cancellation both remove the abort listener", async () => {
  for (const key of ["\r", "\x1b"]) {
    const fixture = uiFixture();
    const controller = new AbortController();
    const pending = showQuestionnaire(fixture.ctx, questions, controller.signal);
    fixture.dialog().handleInput(key);
    const result = await pending;
    assert.equal(result.status, key === "\r" ? "submitted" : "cancelled");
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    controller.abort();
    assert.equal(fixture.disposed(), 1);
  }
});

test("session shutdown closes an active questionnaire and a new session is usable", async () => {
  const { tool, emit } = registrationFixture();
  const first = uiFixture();
  const pending = tool.execute("call", params, undefined, undefined, first.ctx);
  emit("session_shutdown", "tui");
  assert.equal((await pending).details.status, "aborted");
  emit("session_start", "tui");
  const next = uiFixture();
  const nextPending = tool.execute("call2", params, undefined, undefined, next.ctx);
  next.dialog().handleInput("\r");
  assert.equal((await nextPending).details.status, "submitted");
});

test("late completion cannot overwrite an already submitted result", async () => {
  const fixture = uiFixture();
  const pending = showQuestionnaire(fixture.ctx, questions);
  fixture.dialog().handleInput("\r");
  fixture.dialog().handleInput("\x1b");
  assert.equal((await pending).status, "submitted");
  assert.equal(fixture.disposed(), 1);
});

test("a questionnaire notifies once after opening without exposing its prompts", async () => {
  const fixture = uiFixture();
  const notifications = [] as Array<{
    id: string;
    title: string;
    body: string;
  }>;
  const pending = showQuestionnaire(fixture.ctx, questions, undefined, (notification) => {
    notifications.push(notification);
  });
  fixture.dialog().handleInput("\r");
  await pending;

  assert.equal(notifications.length, 1);
  const notification = notifications[0];
  assert.ok(notification);
  assert.match(notification.id, /^pi-questionnaire-/u);
  assert.equal(notification.title, "Pi needs your input");
  assert.equal(notification.body, "accel-os is waiting");
});
