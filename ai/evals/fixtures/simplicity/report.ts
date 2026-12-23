import { formatLabel } from "./label.ts";

export const report = (names: string[]): string => names.map(formatLabel).join("\n");
