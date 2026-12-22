import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  LAYOUTS_DIR,
  deleteCustomLayout,
  isValidLayoutName,
  listConfig,
  listCustomLayouts,
  readCustomLayout,
  saveCustomLayout,
} from "../config.js";
import { isPresetName } from "../layout.js";
import { SAFE_COMMAND_RE, exitWithUsageHint, getErrorMessage } from "../utils.js";
import { fail, err, warn } from "../ui/output.js";
import { parseTreeDSL } from "../tree.js";
import { renderLayoutPreview } from "../ui/layout-preview.js";
import { bold, cyan } from "../ui/ansi.js";
import { escapeControlChars } from "../ui/sanitize.js";
import type { CommandContext } from "./types.js";
import {
  layoutNotFoundOrExit,
  treeToGrid,
  validateLayoutNameOrExit,
} from "./layout-support.js";

export async function handleLayoutCommand({ args, values }: CommandContext): Promise<void> {
  // FE-M4 (#388), FE-M1 (#715): --names is a sub-flag for "layout list", delivered by the parser as a flag.
  const namesFlag = values.names === true;
  const [action, layoutName] = args;
  if (!action) {
    exitWithUsageHint("Usage: summon layout <create|save|list|show|delete|edit> [name]");
  }

  switch (action) {
    case "create": {
      if (!layoutName) {
        exitWithUsageHint("Usage: summon layout create <name>");
      }
      validateLayoutNameOrExit(layoutName);
      const { runLayoutBuilder } = await import("../setup.js");
      await runLayoutBuilder(layoutName);
      return;
    }

    case "save": {
      if (!layoutName) {
        exitWithUsageHint("Usage: summon layout save <name>");
      }
      validateLayoutNameOrExit(layoutName);
      const config = listConfig();
      if (config.size === 0) {
        warn("saving layout with empty config. Set values first with: summon set <key> <value>");
      }
      saveCustomLayout(layoutName, config);
      console.log(`Saved custom layout: ${layoutName}`);
      return;
    }

    case "list": {
      const layouts = listCustomLayouts();

      // FE-M4 (#388): --names outputs one bare name per line for use in shell completions.
      // WB I5: only names a command accepts, so a completion never offers a file every command rejects.
      if (namesFlag) {
        for (const name of layouts.filter(isValidLayoutName)) {
          console.log(name);
        }
        return;
      }

      if (layouts.length === 0) {
        console.log("No custom layouts found.");
        console.log("Run `summon layout save <name>` to create one.");
        return;
      }

      console.log(`Custom layouts (${layouts.length}):\n`);
      for (const [index, name] of layouts.entries()) {
        let data: Map<string, string> | null = null;
        try {
          data = readCustomLayout(name);
        } catch (error) {
          // One file that cannot be read must not hide the layouts after it.
          warn(`layout ${escapeControlChars(name)} could not be read: ${escapeControlChars(getErrorMessage(error))}`);
        }
        // WB I5: file names and contents are shown escaped; a control character in either cannot drive the terminal.
        const shownName = escapeControlChars(name);
        if (!data) {
          console.log(`  ${bold(shownName)}`);
        } else {
          const paneMap = new Map<string, string>();
          let tree = "";
          const other: string[] = [];
          for (const [key, value] of data) {
            if (key === "tree") {
              tree = value;
            } else if (key.startsWith("pane.") && !key.slice(5).includes(".")) {
              // A `pane.<name>.<sub>` key (cwd, background) configures a pane; it is not a pane definition.
              // The name stays as stored (the tree's pane names look it up); the command is shown escaped.
              paneMap.set(key.slice(5), escapeControlChars(value));
            } else {
              other.push(escapeControlChars(`${key}=${value}`));
            }
          }

          console.log(`  ${bold(shownName)}`);
          const paneList = [...paneMap.entries()].map(([key, value]) => `${escapeControlChars(key)}=${cyan(value)}`).join("  ");
          if (tree && paneMap.size > 0) {
            try {
              const node = parseTreeDSL(tree);
              const grid = treeToGrid(node, paneMap);
              const preview = renderLayoutPreview(grid);
              for (const line of preview.split("\n")) {
                console.log(`    ${line}`);
              }
            } catch {
              console.log(`    Panes:  ${paneList}`);
              console.log(`    Tree:   ${escapeControlChars(tree)}`);
            }
          } else if (paneMap.size > 0) {
            console.log(`    Panes:  ${paneList}`);
          }
          if (other.length > 0) {
            console.log(`    Config: ${other.join(", ")}`);
          }
        }

        if (index < layouts.length - 1) {
          console.log();
        }
      }
      return;
    }

    case "show": {
      if (!layoutName) {
        exitWithUsageHint("Usage: summon layout show <name>");
      }
      if (isPresetName(layoutName)) {
        fail(`"${layoutName}" is a built-in preset, not a custom layout. Run 'summon --help' to see preset descriptions.`);
        process.exit(1);
      }
      validateLayoutNameOrExit(layoutName);
      const data = readCustomLayout(layoutName);
      if (!data) {
        layoutNotFoundOrExit(layoutName);
      }
      console.log(`Layout: ${layoutName}`);
      // WB I5: stored keys and values are shown escaped, like layout list.
      for (const [key, value] of data) {
        console.log(`  ${escapeControlChars(`${key}=${value}`)}`);
      }
      return;
    }

    case "delete": {
      if (!layoutName) {
        exitWithUsageHint("Usage: summon layout delete <name>");
      }
      validateLayoutNameOrExit(layoutName);
      const deleted = deleteCustomLayout(layoutName);
      if (deleted) {
        console.log(`Deleted custom layout: ${layoutName}`);
        return;
      }
      layoutNotFoundOrExit(layoutName);
      return;
    }

    case "edit": {
      if (!layoutName) {
        exitWithUsageHint("Usage: summon layout edit <name>");
      }
      validateLayoutNameOrExit(layoutName);
      const data = readCustomLayout(layoutName);
      if (!data) {
        layoutNotFoundOrExit(layoutName);
      }
      const editorCmd = process.env.EDITOR || "vi";
      if (!SAFE_COMMAND_RE.test(editorCmd)) {
        fail(`unsafe EDITOR value "${editorCmd}".`);
        err("EDITOR must be a simple command name (e.g. vim, nano, code).");
        err("Set a valid editor: export EDITOR=vim");
        process.exit(1);
      }
      const filePath = join(LAYOUTS_DIR, layoutName);
      try {
        execFileSync(editorCmd, [filePath], { stdio: "inherit" });
      } catch {
        err(`Failed to open editor: ${editorCmd}`);
        err("Check your EDITOR environment variable or ensure the editor is installed.");
        process.exit(1);
      }
      return;
    }

    default:
      exitWithUsageHint(`Unknown layout action: ${action}\nUsage: summon layout <create|save|list|show|delete|edit> [name]`);
  }
}
