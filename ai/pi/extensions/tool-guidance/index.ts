/**
 * Restore active tool guidance omitted by Pi's custom system prompt, without
 * bringing back its default tool inventory, generic rules, or documentation.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function toolGuidance(pi: ExtensionAPI): void {
  pi.on("before_agent_start", ({ systemPromptOptions: options }) => {
    if (!options.customPrompt) return;

    const guidelines = options.selectedTools
      .filter((name) => !options.hiddenTools.includes(name))
      .flatMap((name) => options.toolGuidelines[name] ?? []);
    guidelines.push(...options.promptGuidelines);
    const unique = new Set(guidelines.map((line) => line.trim()).filter(Boolean));
    if (unique.size > 0) {
      options.sections["tool_guidance"] = [...unique].map((line) => `- ${line}`).join("\n");
    }
  });
}
