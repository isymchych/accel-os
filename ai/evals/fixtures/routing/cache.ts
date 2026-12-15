let cached: { count: number; expires: number } | undefined;

export async function dashboardCount(
  workspace: string,
  fetchCount: (workspace: string) => Promise<number>,
): Promise<number> {
  if (cached && Date.now() < cached.expires) {
    console.log("Cahce hit");
    return cached.count;
  }
  const count = await fetchCount(workspace);
  cached = { count, expires: Date.now() + 60_000 };
  return count;
}
