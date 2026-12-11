/**
 * launch-guards.ts — Pre-launch safety checks and command guards.
 *
 * Extracted from launcher.ts (AR-S1 #316).
 * Covers:
 *   - Ghostty installation check
 *   - Accessibility permission check
 *   - Dangerous command metacharacter confirmation with skip-pane support (UX-S2 #340)
 */

import { isGhosttyInstalled, isAccessibilityError, checkAccessibility, promptUser, ACCESSIBILITY_SETTINGS_PATH, ACCESSIBILITY_ENABLE_HINT, ACCESSIBILITY_REQUIRED_MSG, CANCELLED_EXIT_CODE } from "./utils.js";
import { commandHasShellMeta } from "./command-spec.js";
import { fail, err, warn } from "./ui/output.js";
import { escapeControlChars } from "./ui/sanitize.js";
import { holdProgress } from "./ui/progress.js";

// Re-export for callers that previously imported these from utils via launcher
export { isAccessibilityError };

export function printAccessibilityHint(): void {
  err(ACCESSIBILITY_REQUIRED_MSG);
  err(`Grant access in: ${ACCESSIBILITY_SETTINGS_PATH}`);
  err(ACCESSIBILITY_ENABLE_HINT);
  err("");
  err("Tip: Run 'summon doctor' to check all permissions.");
}

export function ensureGhostty(): void {
  if (!isGhosttyInstalled()) {
    const msg = "Ghostty.app not found. Please install Ghostty 1.3.1+ from https://ghostty.org";
    fail(msg);
    throw new Error(msg);
  }
}

export function ensureAccessibility(): void {
  if (!checkAccessibility()) {
    fail("Accessibility permission is required to launch workspaces.");
    err("");
    printAccessibilityHint();
    throw new Error("Accessibility permission is required to launch workspaces.");
  }
}

/**
 * Per-pane result after filtering.
 * The key is the config key (e.g. "shell", "pane.editor"); value is the command string.
 */
export interface DangerousCommandDecision {
  /** Keys that were confirmed (or were not dangerous). */
  confirmed: Array<[string, string]>;
  /** Keys that were skipped by the user pressing 's'. */
  skipped: Set<string>;
}

async function promptLower(question: string): Promise<string> {
  const answer = await promptUser(question);
  return answer.toLowerCase();
}

/**
 * Check if any command values contain shell metacharacters.
 * Prompts the user for each dangerous command:
 *   y / yes → proceed with this command
 *   s / skip → omit this pane from launch (UX-S2 #340)
 *   n / anything else → abort entire launch (exit 130, a user cancel)
 *
 * On non-TTY, refuses if any dangerous commands are present.
 * Returns a DangerousCommandDecision describing confirmed and skipped keys.
 */
export async function confirmDangerousCommands(
  commands: Array<[string, string]>,
): Promise<DangerousCommandDecision> {
  const dangerous: Array<[string, string]> = [];
  for (const [key, value] of commands) {
    if (commandHasShellMeta(value)) {
      dangerous.push([key, value]);
    }
  }

  const skipped = new Set<string>();

  if (dangerous.length === 0) {
    return { confirmed: commands, skipped };
  }

  if (!process.stdin.isTTY) {
    // Non-TTY automation context: refuse dangerous commands that require interactive confirmation.
    // Exit 2 signals "dangerous commands present, cannot confirm non-interactively" (BE-H3 #364).
    fail("dangerous shell commands require interactive confirmation but stdin is not a TTY.");
    fail("run summon interactively, or use safe commands without shell metacharacters.");
    process.exit(2);
  }

  // SE-L2: shown escaped, so the text being approved cannot move the cursor, clear lines or hide characters.
  const shown = ([key, value]: [string, string]): string => `  ${escapeControlChars(key)} = ${escapeControlChars(value)}`;
  // V4: hold the progress line before the warning, so the warning never joins a spinner frame.
  const release = holdProgress();
  try {
    warn(`config contains commands with shell metacharacters:\n${dangerous.map(shown).join("\n")}`);

    // WB D5: the warning above lists each command; each question names its key only, so no entry is printed twice.
    for (const [key] of dangerous) {
      const answer = await promptLower(`Continue with ${escapeControlChars(key)}? [y/N/s(kip pane)] `);
      if (answer === "s" || answer === "skip") {
        skipped.add(key);
      } else if (answer === "y" || answer === "yes") {
        // explicit yes → proceed
      } else {
        // Empty Enter, "n", "no", or anything else → abort (N is the default). A decline is a
        // user cancel: exit 130 like Ctrl+C, as the user manual's exit-code table says.
        err("Aborted.");
        process.exit(CANCELLED_EXIT_CODE);
      }
    }
  } finally {
    release();
  }

  const confirmed = commands.filter(([key]) => !skipped.has(key));
  return { confirmed, skipped };
}
