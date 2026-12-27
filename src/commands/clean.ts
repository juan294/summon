import type { CommandContext } from "./types.js";
import { fail, note, out } from "../ui/output.js";
import { projectArgOrExit } from "../validation.js";
import { launchOwnership, namesakeConflict, ownDirectory, readRecordFile, readStatusRecord, recordOf, recordUnreadable, unreadableRecordMessage } from "../status-record.js";
import type { LaunchOwnership, WorkspaceStatus } from "../status-record.js";
import { launchesHidden, listLaunchManifests } from "../launch-identity.js";
import { escapeControlChars } from "../ui/sanitize.js";
import { printProjectSuggestions } from "../cli/resolve-target.js";
import { allWorkspaceBackends, workspaceBackendFor } from "../backends/workspace.js";

/**
 * `summon clean <project>` (plan P17): the record's own backend closes its workspace when Summon's own check shows it
 * empty (Rex; a Ghostty window is never closed). `--orphans`: every backend reviews its earlier launches of the project
 * (P13 late adoption in command form). Each backend first removes its stale launch files (AR-M1: the steps live under
 * src/backends/).
 */

function sweptLaunches(project: string, current: string | undefined): number {
  return allWorkspaceBackends().reduce((total, backend) => total + (backend.sweepLaunches?.(project, current) ?? 0), 0);
}

/** Another project's workspace, reached through a name that differs only in letter case, is never cleaned. */
function refuseNamesake(project: string, record: WorkspaceStatus | null): void {
  const conflict = namesakeConflict(project, record);
  if (!conflict) return;
  fail(conflict);
  process.exit(2);
}

/**
 * Known issue S4 (v2.3.6): the earlier launches in the project's launches directory that belong to a project whose
 * name differs only in letter case (a case-insensitive volume keeps both in one directory). The review leaves them
 * alone; one note for each such project says where they are reviewed. `current`: the recorded launch, which is no
 * earlier launch of either project.
 */
function noteNamesakeLaunches(project: string, current: string | null, owns: LaunchOwnership): void {
  const byOwner = new Map<string, { directory: string; count: number }>();
  for (const launch of listLaunchManifests(project)) {
    if (owns(launch) || launch.launchId === current) continue;
    const seen = byOwner.get(launch.project);
    if (seen) seen.count += 1;
    else byOwner.set(launch.project, { directory: launch.directory, count: 1 });
  }
  for (const [owner, { directory, count }] of byOwner) {
    const one = count === 1;
    note(`${count} earlier launch${one ? " belongs" : "es belong"} to [${owner}] (${escapeControlChars(directory)}), whose name differs from [${project}] only in letter case. Run summon clean ${owner} --orphans to review ${one ? "it" : "them"}.`);
  }
}

async function cleanCurrent(project: string): Promise<void> {
  const file = readRecordFile(project);
  // BE-L1: a record that does not parse cannot be verified (exit 2, as every unverifiable state here); the fix is a launch.
  const unreadable = unreadableRecordMessage(project, file);
  if (unreadable) {
    fail(unreadable);
    process.exit(2);
  }
  const record = recordOf(file);
  if (!record) {
    fail(`[${project}] has no workspace record; nothing to clean.`);
    printProjectSuggestions(project);
    process.exit(2);
  }
  refuseNamesake(project, record);
  if (record.backend === "rex" && !record.rex) {
    fail(`[${project}] has no valid Rex identity. Check the original workspace before relaunching.`);
    process.exit(2);
  }
  const swept = sweptLaunches(project, record.launchId);
  const sweptNote = swept > 0 ? ` ${swept} stale launch file pair${swept === 1 ? "" : "s"} removed.` : "";
  workspaceBackendFor(record.backend).close(project, record, sweptNote);
}

async function cleanOrphans(project: string): Promise<void> {
  const backends = allWorkspaceBackends();
  for (const backend of backends) backend.prepareReview?.();
  const file = readRecordFile(project);
  // BE-L1: a record that does not parse hides the current launch, so any launch could be the workspace it records.
  if (file.kind === "unreadable") {
    note(`${project} ${recordUnreadable(project, file.directory)}, then review its launches`);
    return;
  }
  const hidden = launchesHidden(project);
  if (hidden) {
    fail(hidden);
    process.exit(2);
  }
  const current = recordOf(file);
  // Whose launches this command handles is decided here, before it adopts or removes anything.
  const launches = listLaunchManifests(project);
  const owns = launchOwnership(project, launches, ownDirectory(project, current));
  // The record (or every launch) under this name is another project's (`namesakeConflict`). The project's own launches
  // in the shared directory are still reviewed, so the note of the other project's review names a command that works.
  // Nothing is adopted then: adoption decides against the record, and that record is not this project's.
  const conflict = namesakeConflict(project, current);
  if (conflict && !launches.some(owns)) {
    fail(conflict);
    process.exit(2);
  }
  if (conflict) note(`${conflict} Summon reviews the earlier launches of [${project}] and adopts none.`);
  else if (current && !current.launchId) {
    note(`${project} has a record from an older Summon; run summon ${project} to replace it, then review its launches`);
    return;
  }
  if (!conflict) for (const backend of backends) backend.adoptBeforeReview?.(project, owns);
  const gen = readStatusRecord(project)?.launchId ?? null;
  let reported = 0;
  for (const backend of backends) reported += backend.reviewLaunches?.(project, gen, owns) ?? 0;
  if (reported === 0) out(`No earlier launches of [${project}] left to review.`);
  noteNamesakeLaunches(project, gen, owns);
}

export async function handleCleanCommand({ args, values }: CommandContext): Promise<void> {
  const project = projectArgOrExit(args, 1, "Usage: summon clean <project> [--orphans]");
  if (values.orphans) await cleanOrphans(project);
  else await cleanCurrent(project);
}
