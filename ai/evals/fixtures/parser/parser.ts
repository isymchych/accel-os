// An empty list has no tags. In a nonempty list, every comma-separated tag must be nonempty.
export function parseTags(input: string): string[] {
  const tags = input.split(",");
  if (tags.includes("")) {
    throw new Error("Empty tag");
  }
  return tags;
}
