import { homedir } from "node:os";
import { posix, win32 } from "node:path";

// The tool's config folder: HOSTX_CONFIG_DIR if set; on Windows %APPDATA%\hostx;
// elsewhere $XDG_CONFIG_HOME/hostx or ~/.config/hostx.
export function configDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (env.HOSTX_CONFIG_DIR) return env.HOSTX_CONFIG_DIR;
  if (platform === "win32") {
    const appData = env.APPDATA || win32.join(env.USERPROFILE || homedir(), "AppData", "Roaming");
    return win32.join(appData, "hostx");
  }
  if (env.XDG_CONFIG_HOME) return posix.join(env.XDG_CONFIG_HOME, "hostx");
  return posix.join(env.HOME || homedir(), ".config", "hostx");
}
