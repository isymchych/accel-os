import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseJsonWithSchema } from "@accel-os/shared/json";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  createCodemodeExtension,
  type BeforeAgentStartEvent,
  type ExtensionAPI,
  type ToolDefinition,
  type ToolLoadout,
  type ToolLoadoutChanges,
  type ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import applyPatchExtension from "../extensions/apply-patch/index.ts";
import askUserQuestionExtension from "../extensions/ask-user-question/index.ts";
import readToolExtension from "../extensions/read-tool/index.ts";
import shellToolExtension from "../extensions/shell-tool/index.ts";
import srcwalkCliExtension from "../extensions/srcwalk-cli/index.ts";
import tilthCliExtension from "../extensions/tilth-cli/index.ts";
import writeFileExtension from "../extensions/write-file/index.ts";
import type { CodeNavigationBackend } from "./launcher-args.ts";

const loadoutCases = [
  {
    backend: "srcwalk",
    inlineNames: ["write_file", "srcwalk_discover", "srcwalk_read"],
    deferredNames: [
      "srcwalk_context",
      "srcwalk_callers",
      "srcwalk_callees",
      "srcwalk_deps",
      "srcwalk_overview",
      "srcwalk_assess",
      "srcwalk_compare",
      "srcwalk_review",
    ],
    descriptionPattern: /callers.*callees.*dependencies.*review/iu,
    reviewHintPattern: /srcwalk_review for structural change review/u,
  },
  {
    backend: "tilth",
    inlineNames: ["write_file", "tilth_read", "tilth_search", "tilth_list"],
    deferredNames: ["tilth_deps", "tilth_grok", "tilth_diff"],
    descriptionPattern: /dependencies.*symbol maps.*review/iu,
    reviewHintPattern: /tilth_diff for structural change review/u,
  },
] as const satisfies ReadonlyArray<{
  backend: CodeNavigationBackend;
  inlineNames: readonly string[];
  deferredNames: readonly string[];
  descriptionPattern: RegExp;
  reviewHintPattern: RegExp;
}>;

const settingsSchema = Type.Object({
  codemode: Type.Object({
    mode: Type.Literal("on"),
    inlineBudget: Type.Number(),
  }),
});

type GuidanceEvent = Pick<BeforeAgentStartEvent, "systemPrompt"> & {
  systemPromptOptions: Pick<
    BeforeAgentStartEvent["systemPromptOptions"],
    "selectedTools" | "sections"
  >;
};

type FixtureHandler = (event: ToolResultEvent | GuidanceEvent, ctx: { mode: "tui" }) => unknown;
const tuiContext = { mode: "tui" } as const;

interface TurnPrompt {
  prompt: string | undefined;
  sections: Record<string, string>;
}

interface LoadoutFixture {
  definitions: Map<string, ToolDefinition>;
  loadout: ToolLoadout;
  handlers: Map<string, FixtureHandler[]>;
  prepare: () => ToolLoadoutChanges | undefined;
  startTurn: (selectedTools: string[]) => TurnPrompt;
}

function createLoadoutFixture(codeNavigation: CodeNavigationBackend = "srcwalk"): LoadoutFixture {
  const definitions = new Map<string, ToolDefinition>();
  const handlers: LoadoutFixture["handlers"] = new Map();
  let activeTools: string[] = [];
  const settings = parseJsonWithSchema(
    readFileSync(new URL("../settings.json", import.meta.url), "utf8"),
    settingsSchema,
    "ai/pi/settings.json",
  );
  const pi = {
    registerTool(tool: ToolDefinition): void {
      definitions.set(tool.name, tool);
    },
    on(name: string, handler: FixtureHandler): void {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    getSettings: () => settings,
    getActiveTools: () => activeTools,
    getPendingNamespaces: (): [] => [],
    getAllTools: () =>
      [...definitions.values()].map((tool) => ({
        ...tool,
        exposure: tool.exposure ?? "direct",
      })),
  } as unknown as ExtensionAPI;
  for (const extension of [
    createCodemodeExtension(),
    applyPatchExtension,
    askUserQuestionExtension,
    readToolExtension,
    shellToolExtension,
    codeNavigation === "srcwalk" ? srcwalkCliExtension : tilthCliExtension,
    writeFileExtension,
  ]) {
    extension(pi);
  }
  const registered: AgentTool[] = [...definitions.values()].map((tool) => ({
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters,
    async execute(): Promise<never> {
      throw new Error("This fixture only inspects tool declarations.");
    },
  }));
  const getExposure: ToolLoadout["getExposure"] = (name) =>
    definitions.get(name)?.exposure ?? "direct";
  const declared = registered.filter((tool) =>
    ["direct", "model-only"].includes(getExposure(tool.name)),
  );
  const loadout: ToolLoadout = {
    registered,
    declared,
    callable: registered.filter((tool) => getExposure(tool.name) !== "model-only"),
    getExposure,
    getNamespace: (name) => definitions.get(name)?.namespace,
    getPromptGuidelines: (name) => definitions.get(name)?.promptGuidelines ?? [],
  };
  activeTools = declared.map((tool) => tool.name);
  const prepareLoadout = definitions.get("codemode")?.prepareLoadout;
  assert.ok(prepareLoadout);
  return {
    definitions,
    loadout,
    handlers,
    prepare: () => prepareLoadout(loadout),
    startTurn(selectedTools): TurnPrompt {
      activeTools = selectedTools;
      const systemPromptOptions: GuidanceEvent["systemPromptOptions"] = {
        selectedTools,
        sections: {},
      };
      let prompt: string | undefined;
      for (const handler of handlers.get("before_agent_start") ?? []) {
        const result = handler(
          { systemPrompt: prompt ?? "base prompt", systemPromptOptions },
          tuiContext,
        );
        if (result === undefined) continue;
        assert.ok(typeof result === "object" && result !== null && "systemPrompt" in result);
        assert.ok(typeof result.systemPrompt === "string");
        prompt = result.systemPrompt;
      }
      return { prompt, sections: systemPromptOptions.sections };
    },
  };
}

for (const loadoutCase of loadoutCases) {
  test(`${loadoutCase.backend} describes its everyday core and defers specialized source analysis`, () => {
    const fixture = createLoadoutFixture(loadoutCase.backend);
    const { definitions, loadout, prepare } = fixture;
    for (const name of loadoutCase.deferredNames) {
      assert.equal(definitions.get(name)?.exposure, "deferred", `${name} must be deferred`);
      assert.equal(definitions.get(name)?.namespace?.name, loadoutCase.backend);
      assert.ok(!loadout.declared.some((tool) => tool.name === name));
    }
    const changes = prepare();
    assert.ok(changes);
    const { sections } = fixture.startTurn(loadout.declared.map((tool) => tool.name));
    const description = sections["codemode"];
    assert.ok(description);
    assert.deepEqual(loadout.declared.map((tool) => tool.name).sort(), [
      "apply_patch",
      "ask_user_question",
      "bash",
      "codemode",
      "read",
    ]);
    assert.deepEqual(changes.hiddenDeclarations ?? [], []);
    for (const name of ["read", "bash", "apply_patch"]) {
      assert.ok(loadout.callable.some((tool) => tool.name === name));
      assert.ok(!description.includes(`### \`${name}\``));
    }
    for (const name of loadoutCase.inlineNames) {
      assert.ok(description.includes(`### \`${name}\``), `${name} must be described upfront`);
      assert.equal(definitions.get(name)?.exposure, "codemode");
      assert.ok(loadout.callable.some((tool) => tool.name === name));
    }
    for (const name of loadoutCase.deferredNames) {
      assert.ok(!description.includes(`### \`${name}\``), `${name} must not be described upfront`);
    }
    assert.match(description, new RegExp(`^- ${loadoutCase.backend}:`, "mu"));
    assert.match(description, loadoutCase.descriptionPattern);
    assert.equal(definitions.get("ask_user_question")?.exposure, "model-only");
    assert.ok(!loadout.callable.some((tool) => tool.name === "ask_user_question"));
    assert.ok(!changes.hiddenDeclarations?.includes("ask_user_question"));
  });

  test(`${loadoutCase.backend} activation does not expand the codemode description`, () => {
    const fixture = createLoadoutFixture(loadoutCase.backend);
    const active = fixture.loadout.declared.map((tool) => tool.name);
    const before = fixture.startTurn(active).sections["codemode"];
    assert.ok(before);
    const after = fixture.startTurn([...active, loadoutCase.deferredNames[0]]).sections["codemode"];
    assert.equal(after, before);
  });

  test(`${loadoutCase.backend} shell hints recommend deferred structural review`, () => {
    const { handlers } = createLoadoutFixture(loadoutCase.backend);
    const event: ToolResultEvent = {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "bash-1",
      input: { command: "git diff" },
      content: [{ type: "text", text: "diff output" }],
      details: undefined,
      isError: false,
    };
    const result = handlers
      .get("tool_result")
      ?.map((handler) => handler(event, tuiContext))
      .find((value) => value !== undefined);
    assert.ok(typeof result === "object" && result !== null && "content" in result);
    assert.match(JSON.stringify(result.content), loadoutCase.reviewHintPattern);
  });
}

for (const backend of ["srcwalk", "tilth"] as const) {
  const detailedRule =
    backend === "srcwalk" ? "Use `srcwalk_context` only" : "Use `tilth_grok` only";

  test(`${backend} keeps detailed workflow in its namespace and injects only a bootstrap with codemode`, () => {
    const fixture = createLoadoutFixture(backend);
    const namespace = fixture.definitions.get(`${backend}_read`)?.namespace;
    assert.ok(namespace);
    assert.equal(namespace.name, backend);
    const instructions = namespace.instructions;
    assert.ok(instructions);
    assert.ok(instructions.includes(detailedRule));
    const { prompt } = fixture.startTurn(fixture.loadout.declared.map((tool) => tool.name));
    assert.ok(prompt);
    assert.ok(prompt.startsWith("base prompt\n\n"));
    assert.ok(prompt.includes(`describeNamespace("${backend}")`));
    assert.match(prompt, /absent from current context/u);
    assert.match(prompt, /read the returned instructions before/u);
    assert.match(prompt, /Preserve evidence qualifiers/u);
    assert.match(prompt, /structural results are not proof of runtime behavior/u);
    assert.ok(!prompt.includes(detailedRule));
    assert.ok(!prompt.includes(instructions));
    assert.equal(fixture.startTurn(["codemode", `${backend}_read`]).prompt, prompt);
  });

  test(`${backend} retains full workflow for direct-tool sessions without codemode`, () => {
    const fixture = createLoadoutFixture(backend);
    const instructions = fixture.definitions.get(`${backend}_read`)?.namespace?.instructions;
    assert.ok(instructions?.includes(detailedRule));
    assert.equal(fixture.startTurn([`${backend}_read`]).prompt, `base prompt\n\n${instructions}`);
  });

  test(`${backend} does not inject workflow without codemode or selected navigation tools`, () => {
    assert.equal(createLoadoutFixture(backend).startTurn(["read", "bash"]).prompt, undefined);
  });
}
