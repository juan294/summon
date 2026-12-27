/**
 * Focus for a recorded workspace (AR-M2, moved from launcher.ts): `focus` and the `open` and monitor focus paths use
 * it without loading the launch path. Never launches. The record's own backend focuses it (AR-M1): Ghostty through
 * the exact native identity, Rex through the shared pre-flight (plan P10) and the caller's app (P7).
 */
import { recordedDirectoryConflict } from "./project-directory.js";
import { resolveRecordStatus, type ReadOptions, type ResolvedStatus } from "./status.js";
import { workspaceBackendFor } from "./backends/workspace.js";
import type { FocusPreview, FocusResult, NativeFailure } from "./backends/port.js";
import { PROJECT_NAME_RE } from "./validation.js";
import { launchesHidden, listLaunchManifests, listUnusableManifests } from "./launch-identity.js";
import { readRecordFile, unreadableRecordMessage } from "./status-record.js";
import type { WorkspaceStatus } from "./status-record.js";

/**
 * AR-M2: what `focus`, `inspect` and `title` say when nothing is recorded at all, before any backend is chosen (a
 * record without a `backend` field is a legacy Ghostty record and still goes to Ghostty). A launch manifest without a
 * record is a launch whose answer was lost: it was launched, only not verified, and `summon status` lists it. Status does
 * not list one whose manifest cannot be used.
 */
export function noRecordMessage(project: string): string {
  const hidden = launchesHidden(project);
  if (hidden) return hidden;
  if (listLaunchManifests(project).length > 0) return `[${project}] has no workspace record; an earlier launch is unverified. summon status lists it; summon clean ${project} --orphans reviews it.`;
  if (listUnusableManifests(project).length > 0) return `[${project}] has no workspace record; an earlier launch has a launch file that Summon cannot use. summon clean ${project} --orphans reviews it.`;
  return `[${project}] was never launched: Summon has no workspace record for it.`;
}

function directoryRefusal(project: string, recorded: string, directory?: string): NativeFailure | undefined {
  const reason = directory && recordedDirectoryConflict(project, recorded, directory);
  if (reason) return { kind: "unavailable", code: "unavailable", reason };
}

/** Focus a record the caller already read; a different selected directory is refused before the backend runs. `onChange` hears what the status read changed. */
export function focusRecorded(projectName: string, record: WorkspaceStatus, paneName?: string, directory?: string, onChange?: ReadOptions["onChange"]): FocusResult {
  const status = resolveRecordStatus(projectName, record, { onChange });
  return directoryRefusal(projectName, status.directory, directory) ?? workspaceBackendFor(status.backend).focus(projectName, status, paneName);
}

/** Use the row's read-only status. Reading the file again would lose a forecast adoption. */
export function previewRecorded(project: string, status: ResolvedStatus | undefined, directory: string): FocusPreview {
  if (!status) return { kind: "unavailable", code: "missing", reason: noRecordMessage(project) };
  return directoryRefusal(project, status.directory, directory) ?? workspaceBackendFor(status.backend).previewFocus(project, status);
}

/** Focus only a recorded exact identity. Legacy/stale records never launch implicitly. `onChange` as in `focusRecorded`; the dashboard, which owns the screen, passes none. */
export function focusWorkspace(projectName: string, paneName?: string, directory?: string, onChange?: ReadOptions["onChange"]): FocusResult {
  if (!PROJECT_NAME_RE.test(projectName)) return workspaceBackendFor(undefined).focus(projectName, null, paneName);
  const file = readRecordFile(projectName);
  if (file.kind === "record") return focusRecorded(file.record.project, file.record, paneName, directory, onChange);
  const unreadable = unreadableRecordMessage(projectName, file);
  return unreadable ? { kind: "unavailable", code: "unavailable", reason: unreadable } : { kind: "unavailable", code: "missing", reason: noRecordMessage(projectName) };
}
