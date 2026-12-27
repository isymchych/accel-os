/** Every text of the quota plugin a person reads. */
import { quotaPlugin } from "./plugin.ts";

export const messages = quotaPlugin.messages({
  en: {
    checked: (ago: string) => `Checked ${ago} ago`,
    elapsed: "Time elapsed",
    figureName: (name: string, left: number) => `Codex allowance: ${name} window, ${left}% left`,
    figureUnknownName: "Codex allowance: not available",
    left: (left: number) => `${left}% left`,
    limitReached: "Limit reached",
    noWindows: "OpenAI reported no allowance windows.",
    percent: (value: number) => `${value}%`,
    plan: (plan: string) => `${plan} plan`,
    refresh: "Check again",
    resets: "Resets",
    resetsIn: (duration: string) => `in ${duration}`,
    resetsSoon: "due now",
    stale: "Could not check just now. Showing the last reading.",
    title: "Codex allowance",
    unknown: "–",
    used: "Used",
    windowTitle: (name: string) => `${name} limit`,
  },
});
