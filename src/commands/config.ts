import { resolve } from "node:path";
import { closeSync, fchmodSync, openSync, writeFileSync } from "node:fs";
import {
  BOOLEAN_KEYS,
  VALID_KEYS,
  configHasKey,
  listConfig,
  removeConfig,
  saveCustomLayout,
  setConfig,
  isCustomLayout,
} from "../config.js";
import {
  PANES_DEFAULT,
  PANES_MIN,
  EDITOR_SIZE_DEFAULT,
  EDITOR_SIZE_MIN,
  EDITOR_SIZE_MAX,
} from "../layout.js";
import { isDenylistedEnvKey, launchValueControlChar, optsToConfigMap, readTrustedSummonFile, resolveConfig, storedValueControlChar } from "../config-resolve.js";
import type { CLIOverrides } from "../config-resolve.js";
import { ENV_KEY_RE, validateFloatFlag, validateIntFlag } from "../validation.js";
import { exitWithUsageHint } from "../utils.js";
import { fail, err, warn } from "../ui/output.js";
import { escapeControlChars, NON_TAB_DISPLAY_CONTROL_RE, unicodeEscape } from "../ui/sanitize.js";
import { isValidPreset } from "../starship.js";
import type { CommandContext } from "./types.js";
import { validateLayoutNameOrExit, validateLayoutOrExit } from "./layout-support.js";

const DISPLAY_COMMAND_KEYS = ["editor", "sidebar"];
const REMOVE_FROM_FILE = "Remove the entry from ~/.config/summon/config.";

function invalidEnvName(key: string): boolean {
  return key.startsWith("env.") && !ENV_KEY_RE.test(key.slice(4));
}

export async function handleSetCommand({ args }: CommandContext): Promise<void> {
  const [key, value] = args;
  if (!key) {
    exitWithUsageHint("Usage: summon set <key> [value]");
  }
  // Every message shows the key escaped (a no-op for a valid key or an env.<KEY> that passed ENV_KEY_RE).
  const shownKey = escapeControlChars(key);
  if (!VALID_KEYS.includes(key) && !key.startsWith("env.")) {
    // WB M2: `summon config` suggests `summon set <key>` for an unknown key it lists, so removal works; setting one does not.
    if (value === undefined && configHasKey(key)) {
      removeConfig(key);
      console.log(`Removed ${shownKey}`);
      return;
    }
    exitWithUsageHint(`Unknown config key "${shownKey}". Valid keys: ${VALID_KEYS.join(", ")}, env.<KEY>`, "set");
  }
  if (key.startsWith("env.")) {
    const envName = key.slice(4);
    if (!ENV_KEY_RE.test(envName)) {
      fail(`invalid environment variable name "${escapeControlChars(envName)}".`);
      err("Environment variable names must start with a letter or underscore and contain only letters, digits, and underscores.");
      process.exit(1);
    }
    // WB D3: refused here with the launch-time reason, not stored and then ignored at every launch. Removal stays allowed.
    if (value !== undefined && isDenylistedEnvKey(envName)) {
      fail(`env var key "${envName}" is denylisted: every launch ignores it, so it is not saved.`);
      err("Denylisted keys could change what runs in a pane or replace Summon's own launch identity (REX_*, SUMMON_*).");
      process.exit(1);
    }
  }
  // WB D2: a value every launch would refuse (resolveConfig, SE-L2) is refused here, and shown escaped.
  if (value !== undefined) {
    const control = storedValueControlChar(value);
    if (control !== undefined) {
      fail(`${shownKey} value "${escapeControlChars(value)}" contains the control character ${unicodeEscape(control)}.`);
      err("Config values must be printable text on one line (a tab is allowed).");
      process.exit(1);
    }
  }
  if (key === "panes" && value !== undefined) {
    validateIntFlag("panes", value, PANES_MIN);
  }
  if (key === "editor-size" && value !== undefined) {
    validateIntFlag("editor-size", value, EDITOR_SIZE_MIN, EDITOR_SIZE_MAX);
  }
  if (key === "layout" && value !== undefined) {
    validateLayoutOrExit(value, "layout", "set");
  }
  if (BOOLEAN_KEYS.has(key) && value !== undefined && value !== "true" && value !== "false") {
    fail(`${shownKey} must be "true" or "false", got "${value}".`);
    process.exit(1);
  }
  if (key === "font-size" && value !== undefined) {
    validateFloatFlag("font-size", value);
  }
  if (key === "starship-preset" && value !== undefined && !isValidPreset(value)) {
    fail(`invalid starship preset name "${value}".`);
    process.exit(1);
  }

  if (value !== undefined) {
    if (value === "" && (key === "editor" || key === "sidebar" || key === "shell" || key === "on-start" || key === "on-stop")) {
      fail(`${shownKey} cannot be set to an empty string.`);
      err(`To reset to default, run: summon set ${shownKey} (without a value)`);
      process.exit(1);
    }
    setConfig(key, value);
    console.log(`Set ${shownKey} → ${escapeControlChars(value)}`);
    return;
  }

  removeConfig(key);
  console.log(`Removed ${shownKey} (will use default)`);
}

export async function handleConfigCommand({ args }: CommandContext): Promise<void> {
  // WB M2: `summon config` only shows the config; `summon config set ...` used to print it and change nothing.
  if (args.length > 0) {
    exitWithUsageHint("summon config takes no arguments. To change a setting, run: summon set <key> <value>", "set");
  }
  const config = listConfig();
  const EDIT_HINT = "\nEdit: $EDITOR ~/.config/summon/config  or  summon set <key> <value>";

  if (config.size === 0) {
    console.log("No machine config set. Effective defaults:");
    console.log(`  panes → ${PANES_DEFAULT}`);
    console.log(`  editor-size → ${EDITOR_SIZE_DEFAULT}`);
    console.log("  sidebar → lazygit");
    console.log("  shell → true");
    console.log("  auto-resize → true");
    console.log("  clean → true");
    console.log("  new-window → false");
    console.log("  fullscreen → false");
    console.log("  maximize → false");
    console.log("  float → false");
    console.log("\nCustomize with: summon set <key> <value>");
    console.log(EDIT_HINT);
    return;
  }

  console.log("Machine config:");
  for (const [key, value] of config) {
    let suffix = "";
    const invalidName = invalidEnvName(key);
    if (key.startsWith("env.")) {
      if (isDenylistedEnvKey(key.slice(4))) suffix = "  (denylisted — every launch ignores it)";
      else if (invalidName) suffix = "  (invalid name — every launch ignores it)";
    } else if (!VALID_KEYS.includes(key)) {
      suffix = "  (unknown key — will be ignored)";
    }
    // WB D2: a value stored before `summon set` refused control characters (2.2.2) is shown escaped.
    const shownKey = escapeControlChars(key);
    const shownValue = value !== "" ? escapeControlChars(value)
      : DISPLAY_COMMAND_KEYS.includes(key) ? "(plain shell)" : "(empty)";
    console.log(`  ${shownKey} → ${shownValue}${suffix}`);
    if (suffix) {
      // V7a: a key shown escaped names a different key than the stored one, so the hint points to the file (as export does).
      const fileOnly = invalidName || shownKey !== key;
      console.log(fileOnly ? `    ${REMOVE_FROM_FILE}` : `    Remove with: summon set ${shownKey}`);
    }
  }
  console.log(EDIT_HINT);
}

export async function handleFreezeCommand({ args, overrides }: CommandContext): Promise<void> {
  const [freezeName] = args;
  if (!freezeName) {
    exitWithUsageHint("Usage: summon freeze <name>");
  }
  validateLayoutNameOrExit(freezeName);
  if (isCustomLayout(freezeName)) {
    fail(`Layout "${freezeName}" already exists. Delete it first: summon layout delete ${freezeName}`);
    process.exit(1);
  }

  // SE-M1: an untrusted `.summon` must not be saved into a layout (layouts are not trust-gated).
  const cwd = process.cwd();
  const projectConfig: CLIOverrides = overrides["no-project-config"] === "true" ? { "no-project-config": "true" } : {};
  const { opts } = resolveConfig(cwd, projectConfig, readTrustedSummonFile(cwd, projectConfig));
  const entries = optsToConfigMap(opts);
  saveCustomLayout(freezeName, entries);
  console.log(`Frozen current config as layout "${freezeName}". Launch with: summon . --layout ${freezeName}`);
}

function appendExportEntry(lines: string[], key: string, value: string): void {
  const shownKey = escapeControlChars(key);
  if (shownKey !== key) {
    warn(`skipped ${shownKey}: its name contains a control character. ${REMOVE_FROM_FILE}`);
    return;
  }
  if (key.startsWith("env.") && isDenylistedEnvKey(key.slice(4))) {
    warn(`skipped denylisted env var key "${key.slice(4)}"; every launch ignores it.`);
    return;
  }
  const control = NON_TAB_DISPLAY_CONTROL_RE.exec(value)?.[0];
  if (control !== undefined) {
    const refused = launchValueControlChar(key, value);
    const reason = refused !== undefined ? "which every launch refuses" : "which is unsafe to print";
    const fix = invalidEnvName(key) ? REMOVE_FROM_FILE : `Replace it with summon set ${key} <value>.`;
    warn(`skipped ${key}: its value has the control character ${unicodeEscape(refused ?? control)}, ${reason}. ${fix}`);
    return;
  }
  lines.push(`${key}=${value}`);
}

export async function handleExportCommand({ args }: CommandContext): Promise<void> {
  const config = listConfig();
  const lines: string[] = [];

  lines.push("# Summon workspace configuration");
  lines.push("# Generated by: summon export");
  lines.push(`# Generated on: ${new Date().toISOString()}`);
  lines.push("");

  if (config.size === 0) {
    lines.push("# No machine config set. All values use defaults.");
    lines.push("# Uncomment and modify as needed:");
    lines.push("");
    lines.push("# editor=vim");
    lines.push("# sidebar=lazygit");
    lines.push("# panes=2");
    lines.push("# editor-size=75");
    lines.push("# shell=true");
    lines.push("# layout=pair");
  } else {
    for (const key of VALID_KEYS) {
      const value = config.get(key);
      if (value !== undefined) {
        appendExportEntry(lines, key, value);
      }
    }
    for (const [key, value] of config) {
      if (key.startsWith("env.")) appendExportEntry(lines, key, value);
    }
  }

  const output = lines.join("\n") + "\n";
  const [outputPath] = args;
  if (outputPath) {
    const resolvedOutputPath = resolve(outputPath);
    const fd = openSync(resolvedOutputPath, "w", 0o600);
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, output);
    } finally {
      closeSync(fd);
    }
    console.log(`Exported to: ${resolvedOutputPath}`);
    return;
  }

  process.stdout.write(output);
}
