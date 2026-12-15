const agent = [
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
] as const;

export const presets = {
  default: agent,
  interactive: [
    ...agent,
    "ask-user-question",
    "context",
    "fuzzy-at-file-autocomplete",
    "model-slots",
    "draft-stash",
    "preview",
    "response-status",
    "agent-activity",
  ],
} as const;
