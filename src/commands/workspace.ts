import type { CommandContext } from "./types.js";
import { resolveRecordStatus } from "../status.js";
import { readRecordFile, unreadableRecordMessage } from "../status-record.js";
import type { RecordFile } from "../status-record.js";
import { focusRecorded, noRecordMessage } from "../workspace-focus.js";
import { validateTitleText } from "../ui/sanitize.js";
import { projectArgOrExit } from "../validation.js";
import { escapeControlChars } from "../ui/sanitize.js";
import { workspaceBackendFor } from "../backends/workspace.js";
import { exitWithUsageHint } from "../utils.js";
import { fail } from "../ui/output.js";
import { printProjectSuggestions } from "../cli/resolve-target.js";

const projectArg = projectArgOrExit;

/**
 * AR-M2: nothing is recorded, so no backend is chosen: one neutral line (never launched, or an unverified launch), the
 * closest registered names, exit 2. BE-L1: a record file that does not parse is the `unknown` row a status read lists,
 * with its fix, and no suggestions (the name is Summon's own).
 */
function exitWithoutRecord(project: string, file: RecordFile, json = false): never {
  const unreadable = unreadableRecordMessage(project, file);
  const reason = unreadable ?? noRecordMessage(project);
  // `inspect --json` keeps its no-record shape (no panes); the state is the one a status read gives.
  if (json) console.log(JSON.stringify({ project, state: unreadable ? "unknown" : "stopped", availability: "unavailable", reason, panes: [] }, null, 2));
  else fail(reason);
  if (!unreadable) printProjectSuggestions(project);
  process.exit(2);
}

export async function handleFocusCommand({
  args,
}: CommandContext): Promise<void> {
  const project = projectArg(args, 2, "Usage: summon focus <project> [pane]");
  // UX-M3: a name Summon has never launched may be a typo of a registered project (exitWithoutRecord suggests names).
  const file = readRecordFile(project);
  if (file.kind !== "record") exitWithoutRecord(project, file);
  const result = focusRecorded(file.record.project, file.record, args[1]);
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
  const file = readRecordFile(project);
  if (file.kind !== "record") exitWithoutRecord(project, file, values.json === true);
  const status = resolveRecordStatus(file.record.project, file.record);
  workspaceBackendFor(status.backend).inspect(file.record.project, status, values.json === true);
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
  const file = readRecordFile(project);
  if (file.kind !== "record") exitWithoutRecord(project, file);
  const status = resolveRecordStatus(file.record.project, file.record);
  const result = workspaceBackendFor(status.backend).title(file.record.project, status, scope, operation, args[1]);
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
