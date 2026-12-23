export async function runExport(
  loadRows: () => Promise<{ item: string; unitLabel: string }[]>,
): Promise<number> {
  try {
    const rows = await loadRows();
    console.log(JSON.stringify(rows));
    return 0;
  } catch (error) {
    console.error("Export failed:", error);
    return 1;
  }
}
