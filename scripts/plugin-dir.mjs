import { execFileSync } from "child_process";
import { existsSync } from "fs";
import { join, resolve } from "path";

// The main checkout, whichever worktree runs the build, so one untracked .env
// there serves every worktree. The e2e container mounts only the worktree, so
// its .git link leads nowhere; the build there names its own plugin folder and
// needs no .env, so the worktree itself stands in.
function findMainCheckout() {
  try {
    const common = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return resolve(common, "..");
  } catch {
    return process.cwd();
  }
}

export const mainCheckout = findMainCheckout();

// OBSIDIAN_PLUGIN_DIR names a vault's plugin folder to copy each build into,
// for a vault synced to other devices, where a symlink would not follow.
export function pluginDir() {
  const env = join(mainCheckout, ".env");
  if (!process.env.OBSIDIAN_PLUGIN_DIR && existsSync(env)) process.loadEnvFile(env);
  return process.env.OBSIDIAN_PLUGIN_DIR || null;
}
