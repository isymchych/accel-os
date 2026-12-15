import assert from "node:assert/strict";
import test from "node:test";

import { parseLauncherArgs } from "./launcher-args.ts";

test("defaults to the regular terminal launcher without modifiers", () => {
  assert.deepEqual(parseLauncherArgs([]), {
    passthrough: [],
    showHelp: false,
    useAccountSwitcher: false,
  });
});

test("parses leading account and help modifiers", () => {
  assert.deepEqual(parseLauncherArgs(["account", "help", "--model", "gpt-5"]), {
    passthrough: ["--model", "gpt-5"],
    showHelp: true,
    useAccountSwitcher: true,
  });
});

test("preserves Pi arguments and stops parsing launcher modifiers", () => {
  for (const args of [
    ["other", "mcp"],
    ["--name", "account", "help"],
    ["--name", "demo", "--", "account"],
  ]) {
    assert.deepEqual(parseLauncherArgs(args), {
      passthrough: args,
      showHelp: false,
      useAccountSwitcher: false,
    });
  }
});

test("consumes the launcher delimiter without interpreting subsequent Pi arguments", () => {
  assert.deepEqual(parseLauncherArgs(["--", "--help", "account"]), {
    passthrough: ["--help", "account"],
    showHelp: false,
    useAccountSwitcher: false,
  });
});
