import type { CommandContext } from "./types.js";
import { resolveRecordStatus } from "../status.js";
import { namesakeConflict, readRecordFile, recordOf, unreadableRecordMessage } from "../status-record.js";
import type { WorkspaceStatus } from "../status-record.js";
import { focusRecorded, noRecordMessage } from "../workspace-focus.js";
import { validateTitleText } from "../ui/sanitize.js";
import { projectArgOrExit } from "../validation.js";
import { escapeControlChars } from "../ui/sanitize.js";
import { workspaceBackendFor } from "../backends/workspace.js";
import { exitWithUsageHint } from "../utils.js";
import { fail, noteChange } from "../ui/output.js";
import { printProjectSuggestions } from "../cli/resolve-target.js";

const projectArg = projectArgOrExit;

/**
 * The record a command acts on, or exit 2 with one line. AR-M2: nothing is recorded, so no backend is chosen (never
 * launched, or an unverified launch), then the closest registered names. BE-L1: a record file that does not parse is
 * the `unknown` row a status read lists, with its fix, and no suggestions (the name is Summon's own). A record of
 * another project whose name differs only in letter case is refused (`namesakeConflict`).
 */
function requireRecord(project: string, json = false): WorkspaceStatus {
  const file = readRecordFile(project);
  const conflict = file.kind === "unreadable" ? undefined : namesakeConflict(project, recordOf(file));
  if (file.kind === "record" && !conflict) return file.record;
  const unreadable = unreadableRecordMessage(project, file);
  const reason = conflict ?? unreadable ?? noRecordMessage(project);
  // `inspect --json` keeps its no-record shape (no panes); the state is the one a status read gives.
  if (json) console.log(JSON.stringify({ project, state: unreadable ? "unknown" : "stopped", availability: "unavailable", reason, panes: [] }, null, 2));
  else fail(reason);
  if (file.kind === "absent" && !conflict) printProjectSuggestions(project);
  process.exit(2);
}

export async function handleFocusCommand({
  args,
}: CommandContext): Promise<void> {
  const project = projectArg(args, 2, "Usage: summon focus <project> [pane]");
  // UX-M3: a name Summon has never launched may be a typo of a registered project (requireRecord suggests names).
  const record = requireRecord(project);
  const result = focusRecorded(record.project, record, args[1], undefined, noteChange);
  if (result.kind !== "focused") {
    fail(result.reason);
    process.exit(2);
  }
  console.log(`Focused [${project}]${args[1] ? ` ${args[1]}` : ""}`);
}

/** `summon inspect`: the record's own backend prints it (Ghostty terminal ids, Rex block ids) and exits 2 when unavailable or never launched. */
export async function handleInspectCommand({
  args,
  values,
}: CommandContext): Promise<void> {
  const project = projectArg(
    args,
    1,
    "Usage: summon inspect <project> [--json]",
  );
  const record = requireRecord(project, values.json === true);
  const status = resolveRecordStatus(record.project, record, { onChange: noteChange });
  workspaceBackendFor(status.backend).inspect(record.project, status, values.json === true);
}

export async function handleTitleCommand({
  args,
  values,
}: CommandContext): Promise<void> {
  const project = projectArg(
    args,
    2,
    "Usage: summon title <project> [pane] [--set <text> | --reset]",
  );
  if (values.set !== undefined && values.reset)
    exitWithUsageHint("--set and --reset are mutually exclusive.");
  if (values.set !== undefined) {
    const invalid = validateTitleText(values.set);
    if (invalid) exitWithUsageHint(invalid);
  }
  const operation =
    values.set !== undefined
      ? { kind: "set" as const, text: values.set }
      : values.reset
        ? { kind: "reset" as const }
        : { kind: "read" as const };
  const scope = args[1] === undefined ? "tab" : "pane";
  const record = requireRecord(project);
  const status = resolveRecordStatus(record.project, record, { onChange: noteChange });
  const result = workspaceBackendFor(status.backend).title(record.project, status, scope, operation, args[1]);
  if (result.kind !== "title") {
    fail(result.reason);
    process.exit(2);
  }
  console.log(
    result.override === ""
      ? "(no title override)"
      : escapeControlChars(result.override),
  );
}
