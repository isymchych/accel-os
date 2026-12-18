const agent = [
  // Add structured guidance before extensions that append to the rendered prompt.
  "tool-guidance",
  "builtin:mcp",
  "builtin:codemode",
  "builtin:tool-search",
  "apply-patch",
  "read-tool",
  "compact-tool-output",
  "openai-codex",
  "personal-context",
  "shell-tool",
  "handoff-summary",
  "write-file",
  "snip",
  "srcwalk-cli",
  "ask-user-question",
] as const;

export const presets = {
  default: agent,
  interactive: [
    ...agent,
    "context",
    "fuzzy-at-file-autocomplete",
    "model-slots",
    "draft-stash",
    "preview",
    "response-status",
    "agent-activity",
  ],
} as const;
