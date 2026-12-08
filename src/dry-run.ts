/**
 * Dry-run output for both backends (AR-M2, extracted from launcher.ts): the layout header, the shared extras, then what
 * the backend renders (AR-M1: the AppleScript a Ghostty launch would run, or the `session.create` request a Rex launch
 * would send) and its notes. Runs no terminal command.
 */
import type { PlannedLayout } from "./tree.js";
import type { BackendLaunchContext, LaunchDecision, TerminalBackend } from "./backends/port.js";
import { getPresetConfigPath } from "./starship.js";
import { note } from "./ui/output.js";
import { escapeControlChars } from "./ui/sanitize.js";

/** What a dry run prints from: the launch context, the backend and the Starship preset. */
export interface DryRunInputs {
  ctx: BackendLaunchContext;
  backend: TerminalBackend;
  starshipPreset: string | undefined;
}

/**
 * Print the dry run: the layout headers, the Starship preset, the backend and the launch identity, then what the
 * backend would run, then its notes.
 */
export function printDryRun(layout: PlannedLayout, { ctx, backend, starshipPreset }: DryRunInputs): void {
  const headerLines = ["-- summon dry-run", layoutHeader(layout), `-- Target: ${ctx.targetDir}`];
  const starshipConfigPath = starshipPreset ? getPresetConfigPath(starshipPreset) : null;
  if (starshipPreset) headerLines.push(`-- Starship preset: ${starshipPreset} (${starshipConfigPath})`);
  headerLines.push(`-- Backend: ${backend.id}`);
  headerLines.push(`-- Launch: ${ctx.launchId}`);
  const { body, notes } = backend.dryRun(layout, ctx, starshipConfigPath, headerLines);
  // WB D5: a header line is an AppleScript comment; a control character in its text (a newline in a pane command, a
  // directory name) would end the comment or act on the terminal, so every line is printed escaped (SE-M1).
  console.log(`${headerLines.map(escapeControlChars).join("\n")}\n${body}`);
  for (const line of notes) note(line);
}

/** The `-- Layout:` header of either layout kind. */
function layoutHeader(layout: PlannedLayout): string {
  if (layout.kind === "tree") {
    const paneCount = layout.plan.leaves.length;
    return `-- Layout: tree layout, ${paneCount} ${paneCount === 1 ? "pane" : "panes"}`;
  }
  const plan = layout.plan;
  const totalPanes = plan.leftColumnCount + plan.rightColumnEditorCount;
  return `-- Layout: ${totalPanes} editor ${totalPanes === 1 ? "pane" : "panes"}, editor=${plan.editor}, sidebar=${plan.sidebarCommand}, shell=${plan.hasShell}`;
}

/**
 * R2 K2: a dry run whose pre-launch decision is a switch: what a real run would show instead of launching (the
 * backend's preview lines). R2-S2: `unshown` is the switch a real run makes when no app can show the workspace.
 * Nothing else is previewed, so no editor is needed.
 */
export function printDryRunSwitch(projectName: string, targetDir: string, backend: TerminalBackend, decision: Extract<LaunchDecision, { kind: "switched" | "unshown" }>): void {
  const outcome = decision.kind === "switched"
    ? `a real run switches to [${projectName}] and launches nothing`
    : `a real run finds [${projectName}] running but cannot show it, and launches nothing`;
  const lines = [`-- summon dry-run: ${outcome}`, `-- Target: ${targetDir}`, `-- Backend: ${backend.id}`, ...(decision.preview ?? [])];
  console.log(lines.map(escapeControlChars).join("\n"));
}

/** R2 K2: a dry run whose pre-launch decision is a refusal says so on stdout; the caller exits 2 like the real run. */
export function printDryRunRefusal(reason: string): void {
  console.log(escapeControlChars(`-- summon dry-run: a real run refuses: ${reason}`));
}
