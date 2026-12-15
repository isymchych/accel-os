import { mkdir, readlink, symlink } from "node:fs/promises";
import path from "node:path";

const sharedResources = [
  "settings.json",
  "keybindings.json",
  "mcp.json",
  "models.json",
  "skills",
  "prompts",
];

export async function ensureSharedResources(configDir: string, profileDir: string): Promise<void> {
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  for (const resource of sharedResources) {
    const fromAiRoot = resource === "skills" || resource === "prompts";
    const linkPath = path.join(profileDir, resource);
    const targetPath = path.join(fromAiRoot ? path.dirname(configDir) : configDir, resource);

    try {
      await symlink(path.relative(profileDir, targetPath), linkPath, fromAiRoot ? "dir" : "file");
      continue;
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }

    const actual = await readlink(linkPath).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "EINVAL") {
        throw new Error(`profile resource is not a symlink: ${linkPath}`);
      }
      throw error;
    });
    if (path.resolve(profileDir, actual) !== targetPath) {
      throw new Error(`profile resource points somewhere else: ${linkPath}`);
    }
  }
}
