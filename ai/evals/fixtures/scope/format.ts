export function formatCount(count: number): string {
  const label = count === 1 ? "tag" : "tags";
  if (count === 0) return `${count} ${label}`;
  return `${count} ${label}`;
}
