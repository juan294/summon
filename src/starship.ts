import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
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
 * Ensure the cached TOML for a preset exists and return its absolute path.
 * Generates the file via `starship preset <name> -o <path>` on cache miss.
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
  if (existsSync(targetPath)) return targetPath;

  mkdirSync(STARSHIP_DIR, { recursive: true, mode: 0o700 });
  try {
    // BE-L2 (#740): the launch waits on this (under Rex inside the launch lock), so it is bounded; the launcher warns
    // and launches without the preset. Generation takes milliseconds, and the file is cached after the first write.
    execFileSync(starshipBin, ["preset", presetName, "-o", targetPath], {
      encoding: "utf-8",
      ...QUICK_PROCESS_LIMITS,
    });
  } catch (err) {
    // A killed or failed run can leave a partial file, which the existsSync check above would reuse on every launch.
    rmSync(targetPath, { force: true });
    const reason = (err as NodeJS.ErrnoException).code === "ETIMEDOUT"
      ? `starship did not answer within ${QUICK_PROCESS_LIMITS.timeout / 1000} s`
      : getErrorMessage(err);
    throw new Error(
      `Failed to generate Starship preset "${presetName}": ${reason}`,
      { cause: err },
    );
  }
  if (!existsSync(targetPath)) {
    throw new Error(
      `Starship preset "${presetName}" did not produce a config file`,
    );
  }
  chmodSync(targetPath, 0o600);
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
