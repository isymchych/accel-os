import assert from "node:assert/strict";
import test from "node:test";

import { buildPiArgs } from "./pi-launcher.ts";
import { presets } from "./presets.ts";

test("buildPiArgs loads explicit extensions and preserves instructions and exclusions", () => {
  assert.deepEqual(buildPiArgs("/repo", ["builtin:codemode", "srcwalk-cli"]), [
    "--no-extensions",
    "--system-prompt",
    "/repo/ai/SYSTEM.md",
    "--append-system-prompt",
    "",
    "--extension",
    "builtin:codemode",
    "--extension",
    "/repo/ai/pi/extensions/srcwalk-cli/index.ts",
    "--exclude-tools",
    "write,grep,find,ls",
  ]);
});

test("both presets share the agent; only interactive loads terminal-only extensions", () => {
  const shared: ReadonlySet<string> = new Set(presets.default);
  const interactive = new Set(presets.interactive);
  assert.equal(interactive.size, presets.interactive.length);
  for (const name of presets.default) assert.ok(interactive.has(name));
  for (const name of [
    "tool-guidance",
    "builtin:mcp",
    "builtin:codemode",
    "builtin:tool-search",
    "srcwalk-cli",
    "ask-user-question",
  ]) {
    assert.ok(shared.has(name));
  }
  assert.ok(!shared.has("agent-activity"));
  assert.ok(interactive.has("agent-activity"));
});
