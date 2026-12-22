import { getPresetNames, isPresetName } from "../layout.js";
import {
  isCustomLayout,
  isValidLayoutName,
  listCustomLayouts,
} from "../config.js";
import { exitWithUsageHint, getErrorMessage } from "../utils.js";
import { escapeControlChars } from "../ui/sanitize.js";
import { fail, err } from "../ui/output.js";
import type { LayoutNode } from "../tree.js";

/**
 * Convert a LayoutNode tree into a string[][] grid for renderLayoutPreview.
 * "right" splits -> columns, "down" splits -> rows within a column.
 */
export function treeToGrid(node: LayoutNode, panes: Map<string, string>): string[][] {
  function collectColumns(n: LayoutNode): LayoutNode[] {
    if (n.type === "split" && n.direction === "right") {
      return [...collectColumns(n.first), ...collectColumns(n.second)];
    }
    return [n];
  }

  function collectRows(n: LayoutNode): string[] {
    if (n.type === "split" && n.direction === "down") {
      return [...collectRows(n.first), ...collectRows(n.second)];
    }
    if (n.type === "pane") {
      return [panes.get(n.name) ?? n.name];
    }

    const leaves: string[] = [];

    function gather(nd: LayoutNode): void {
      if (nd.type === "pane") {
        leaves.push(panes.get(nd.name) ?? nd.name);
      } else {
        gather(nd.first);
        gather(nd.second);
      }
    }

    gather(n);
    return [leaves.join(" | ")];
  }

  return collectColumns(node).map((col) => collectRows(col));
}

export function validateLayoutNameOrExit(name: string): void {
  if (isPresetName(name)) {
    fail(`"${name}" is a reserved preset name. Choose a different name.`);
    process.exit(1);
  }
  if (!isValidLayoutName(name)) {
    fail(`Invalid layout name "${name}".`);
    err("Names must start with a letter and contain only letters, digits, hyphens, and underscores.");
    process.exit(1);
  }
}

/**
 * Exit with a usage error unless `value` names a preset or custom layout. `label` names the value in messages (`--layout`
 * for the flag, `layout` for `summon set`); `command` is the subcommand whose help the hint points to (P5).
 */
export function validateLayoutOrExit(value: string, label: string, command?: string): void {
  if (value === "") {
    exitWithUsageHint(`${label.startsWith("-") ? `Flag '${label}'` : label} needs a layout name.`, command);
  }
  let customMatch = false;
  try {
    customMatch = isCustomLayout(value);
  } catch (error) {
    // Only a file system error has a code; a name that is no layout name has none.
    if ((error as NodeJS.ErrnoException).code) {
      fail(escapeControlChars(getErrorMessage(error)));
      process.exit(1);
    }
    exitWithUsageHint(`${label} is not a valid layout name.`, command);
  }
  if (!isPresetName(value) && !customMatch) {
    fail(`${label} must be a valid preset or custom layout name, got "${escapeControlChars(value)}".`);
    err(`Valid presets: ${getPresetNames().join(", ")}`);
    const custom = listCustomLayouts();
    if (custom.length > 0) {
      err(`Custom layouts: ${custom.map(escapeControlChars).join(", ")}`);
    }
    exitWithUsageHint(undefined, command);
  }
}

export function layoutNotFoundOrExit(name: string): never {
  fail(`Layout not found: ${name}`);
  err("Run 'summon layout list' to see available layouts.");
  process.exit(1);
}
