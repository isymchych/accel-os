import { styleText } from "node:util";

import type { PullRequest } from "./stack.ts";

const rowStyles = {
  passed: { mark: "✓", color: "green" },
  pending: { mark: "◷", color: "yellow" },
  blocked: { mark: "✗", color: "red" },
  inactive: { mark: "○", color: "dim" },
  created: { mark: "+", color: "green" },
  updated: { mark: "↑", color: "blue" },
  unchanged: { mark: "·", color: "dim" },
} as const;

export interface RowState {
  readonly style: keyof typeof rowStyles;
  readonly label: string;
}

export interface OutputRow {
  readonly state: RowState;
  readonly shortSha: string;
  readonly subject: string;
  readonly url: string | null;
}

export function formatRows(rows: readonly OutputRow[], color: boolean): string[] {
  const labelWidth = Math.max(0, ...rows.map(({ state }) => state.label.length));
  const shaWidth = Math.max(0, ...rows.map(({ shortSha }) => shortSha.length));
  return rows.map(({ state, shortSha, subject, url }) => {
    const { mark, color: tone } = rowStyles[state.style];
    const status = `${mark}  ${state.label}`;
    const label = color ? styleText(tone, status, { validateStream: false }) : status;
    const padding = " ".repeat(labelWidth - state.label.length + 2);
    const commit = formatShortSha(shortSha, shaWidth, color);
    const titleColumn = 2 + status.length + padding.length + shaWidth + 2;
    return `  ${label}${padding}${commit}  ${formatTitle(subject, url, titleColumn)}`;
  });
}

export function formatTitle(title: string, url: string | null, column: number): string {
  return clean(title) + (url ? `\n${" ".repeat(column)}${url}` : "");
}

export function formatShortSha(shortSha: string, width: number, color: boolean): string {
  const label = color ? styleText("dim", shortSha, { validateStream: false }) : shortSha;
  return label + " ".repeat(Math.max(0, width - shortSha.length));
}

export function clean(text: string): string {
  return text.replace(/\p{Cc}/gu, "?");
}

export function pullUrl(pull: PullRequest | null | undefined): string | null {
  const url = pull && !/\p{Cc}/u.test(pull.url) ? URL.parse(pull.url) : null;
  return url?.protocol === "https:" ? url.href : null;
}
