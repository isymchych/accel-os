export function parseTags(input: string): string[] {
  const tags = input.split(",");
  if (tags.includes("")) throw new Error("Empty tag");
  // Mixing the wildcard with a narrower filter would broaden the selection.
  if (tags.length > 1 && tags.includes("all")) {
    throw new Error("Wildcard must stand alone");
  }
  return tags;
}
