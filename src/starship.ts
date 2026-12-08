import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { CONFIG_DIR } from "./paths.js";
import { resolveCommand, SAFE_COMMAND_RE, getErrorMessage, QUICK_PROCESS_LIMITS } from "./utils.js";

/** Directory for cached Starship preset TOML files. */
const STARSHIP_DIR = join(CONFIG_DIR, "starship");

/** Cached resolved path for the starship binary — avoids repeated shell-outs. */
let cachedStarshipPath: string | null | undefined;

/** Cached preset list — avoids repeated `starship preset --list` calls. */
let cachedPresets: string[] | null = null;

function getStarshipPath(): string | null {
  if (cachedStarshipPath === undefined) {
    cachedStarshipPath = resolveCommand("starship");
  }
  return cachedStarshipPath;
}

/** @internal — exported for testing only */
export function resetStarshipCache(): void {
  cachedStarshipPath = undefined;
  cachedPresets = null;
}

/** Check whether the `starship` binary is available in PATH. */
export function isStarshipInstalled(): boolean {
  return getStarshipPath() !== null;
}

/** Return the list of built-in Starship preset names, or [] if unavailable. */
export function listStarshipPresets(): string[] {
  if (cachedPresets !== null) return cachedPresets;
  const starshipBin = getStarshipPath();
  if (!starshipBin) return [];
  try {
    // BE-L2 (#740): bounded like every other non-interactive spawn; a hung starship lists no presets.
    const output = execFileSync(starshipBin, ["preset", "--list"], {
      encoding: "utf-8",
      ...QUICK_PROCESS_LIMITS,
    });
    cachedPresets = output
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    return cachedPresets;
  } catch {
    return [];
  }
}

/** Validate a Starship preset name. Rejects unsafe characters always; rejects
 * names absent from the preset list when starship is installed. When starship
 * is not installed the preset list is unavailable, so only the character check
 * applies.
 */
export function isValidPreset(name: string): boolean {
  if (!SAFE_COMMAND_RE.test(name)) return false;
  const presets = listStarshipPresets();
  return presets.length === 0 || presets.includes(name);
}

/**
 * A non-empty regular file. A cached preset must also end with a newline, as every `starship preset` output does,
 * to be reused. WB D1: a file an older Summon wrote in place and lost to Ctrl+C is empty or cut short (usually inside a
 * string), so it is generated again instead of being passed to every later launch. Fresh output from a starship that
 * exited 0 is complete as written.
 */
function isPresetFile(path: string, cached: boolean): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size > 0 && (!cached || readFileSync(path, "utf-8").endsWith("\n"));
  } catch {
    return false;
  }
}

const TEMP_RE = /^[^/]+\.toml\.(\d+)\.tmp$/;

/** Remove the temporary preset files of Summon processes that no longer run (killed by Ctrl+C or SIGTERM mid-write). */
function sweepDeadTemps(): void {
  let names: string[];
  try { names = readdirSync(STARSHIP_DIR); } catch { return; }
  for (const name of names) {
    const pid = Number(TEMP_RE.exec(name)?.[1]);
    if (!Number.isSafeInteger(pid) || pid === process.pid) continue;
    try {
      process.kill(pid, 0);
      continue; // still running (or EPERM below): its writer may rename it
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
    }
    rmSync(join(STARSHIP_DIR, name), { force: true });
  }
}

/**
 * Ensure the cached TOML for a preset exists and return its absolute path.
 * Generates the file via `starship preset <name> -o <temp>` on cache miss, then renames it into place.
 */
export function ensurePresetConfig(presetName: string): string {
  if (!SAFE_COMMAND_RE.test(presetName)) {
    throw new Error(`Invalid Starship preset name: ${presetName}`);
  }
  const starshipBin = getStarshipPath();
  if (!starshipBin) {
    throw new Error("Starship is not installed");
  }
  const targetPath = getPresetConfigPath(presetName);
  if (isPresetFile(targetPath, true)) return targetPath;

  mkdirSync(STARSHIP_DIR, { recursive: true, mode: 0o700 });
  sweepDeadTemps();
  // WB D1: starship writes a temporary file in the same directory; only a complete one is renamed into place, so a
  // Ctrl+C, SIGTERM, timeout or failure never leaves a partial preset at the path later launches reuse.
  const tempPath = `${targetPath}.${process.pid}.tmp`;
  try {
    try {
      // BE-L2 (#740): the launch waits on this (under Rex inside the launch lock), so it is bounded; the launcher warns
      // and launches without the preset. Generation takes milliseconds, and the file is cached after the first write.
      execFileSync(starshipBin, ["preset", presetName, "-o", tempPath], {
        encoding: "utf-8",
        ...QUICK_PROCESS_LIMITS,
      });
    } catch (err) {
      const reason = (err as NodeJS.ErrnoException).code === "ETIMEDOUT"
        ? `starship did not answer within ${QUICK_PROCESS_LIMITS.timeout / 1000} s`
        : getErrorMessage(err);
      throw new Error(
        `Failed to generate Starship preset "${presetName}": ${reason}`,
        { cause: err },
      );
    }
    if (!isPresetFile(tempPath, false)) {
      throw new Error(
        `Starship preset "${presetName}" did not produce a config file`,
      );
    }
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, targetPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
  return targetPath;
}

/** Pure path computation — no filesystem side effects. */
export function getPresetConfigPath(presetName: string): string {
  const root = resolve(STARSHIP_DIR);
  const p = resolve(root, `${presetName}.toml`);
  const relativePath = relative(root, p);
  if (
    !SAFE_COMMAND_RE.test(presetName)
    || relativePath === ".."
    || relativePath.startsWith(`..${sep}`)
    || isAbsolute(relativePath)
  ) {
    throw new Error(`Invalid preset path: ${presetName}`);
  }
  return p;
}
