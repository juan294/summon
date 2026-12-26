/**
 * Rex reconciliation (AR-M3, moved from status.ts): the writing steps of a Rex status read. Late
 * adoption (P13), the pane-file refresh of a record with unverified panes (P13 next-read recovery)
 * and the end of a launch that ended outside Summon (P12: snapshot, `endedAt`, file removal under
 * the lock). The reader in status.ts runs them on every read by default (ReadOptions.reconcile); only a read
 * that passes `{ reconcile: false }` skips them and writes nothing (it still resolves the record late adoption would
 * publish, in memory: `planAdoption`, R2 K1). `summon clean` calls `endRexLaunch` directly.
 */
import { existsSync } from "node:fs";
import { getErrorMessage } from "../../utils.js";
import { launchArtifactFiles, launchFileList, readLaunchManifest } from "../../launch-identity.js";
import type { LaunchFileSet } from "../../launch-identity.js";
import { PROJECT_NAME_RE } from "../../validation.js";
import { shellQuote } from "../../shell-escape.js";
import { collectSnapshot, SnapshotUnavailable, writeSnapshotFile } from "../../snapshot.js";
import { RecordWriteError, readStatusRecord, removeLaunchFileSet, unverifiedPanes, usableDirectory, withOwnedRecord } from "../../status-record.js";
import type { WorkspaceStatus } from "../../status-record.js";
import { createRexCli, resolveBlockSession } from "./cli.js";
import { SESSION_GONE, listingsAfterTimeout } from "./status.js";
import type { RexSessionState, SessionListings } from "./status.js";
import { adoptDeps, adoptEarlierLaunches, refreshPaneMapping } from "./launch.js";

/**
 * Where a reconciliation step leaves the generation being read: still its own record (re-read when
 * a step wrote it), or superseded by another launch's record that the reader resolves afresh.
 */
export type ReconcileStep = { kind: "current"; record: WorkspaceStatus } | { kind: "superseded"; record: WorkspaceStatus };

/** Told of each change the read made (`ReadOptions.onChange`). */
type OnChange = (text: string, options?: { routine?: boolean }) => void;

/** Late adoption (P13) for a project, at most once per read (`adopted` is the read's set, `listings` its listings). */
export function adoptOnce(projectName: string, binary: string, adopted: Set<string>, listings: SessionListings, onChange?: OnChange): string[] {
  if (adopted.has(projectName)) return [];
  adopted.add(projectName);
  try {
    const notices = adoptEarlierLaunches(projectName, adoptDeps(binary, listingsAfterTimeout(listings)));
    for (const { text, done, routine } of notices) if (done) onChange?.(text, { routine: routine === true });
    return notices.map(({ text }) => text);
  } catch (error) {
    // One project whose record cannot be written (a blocked lock) must not end the read of every other project.
    return [`${projectName}: earlier launches could not be reviewed: ${getErrorMessage(error)}`];
  }
}

/**
 * P13 next-read recovery, before the state probe: a live or stopped generation with unverified panes
 * gets the blocks of pane files that arrived since (an ended generation never gains pane files).
 */
export function refreshUnverifiedPanes(projectName: string, record: WorkspaceStatus, notices: string[], binary: string): ReconcileStep {
  const gen = record.launchId;
  if (!gen || !record.rex || record.endedAt || unverifiedPanes(record) <= 0) return { kind: "current", record };
  const cli = createRexCli(binary, record.rex.server);
  let refreshed: ReturnType<typeof refreshPaneMapping>;
  try {
    refreshed = refreshPaneMapping(record, (blockId) => resolveBlockSession(cli, blockId));
  } catch (error) {
    notices.push(`${projectName}: panes could not be refreshed: ${getErrorMessage(error)}`);
    return { kind: "current", record };
  }
  notices.push(...refreshed.notices);
  if (!refreshed.changed) return { kind: "current", record };
  const latest = readStatusRecord(projectName) ?? record;
  return latest.launchId !== gen ? { kind: "superseded", record: latest } : { kind: "current", record: latest };
}

/** Whether a reconciling read ends this generation (`reconcileStoppedLaunch`). */
export function endsLaunch(projectName: string, record: WorkspaceStatus, state: Pick<RexSessionState, "state" | "reason">, unverified: number): boolean {
  return state.state === "stopped" && record.launchId !== undefined && unverified === 0 && needsReconciliation(projectName, record, state.reason === SESSION_GONE);
}

/**
 * After the state probe: a stopped launch of this generation whose panes are all verified is ended
 * (`endRexLaunch`) when it still needs it. With an unverified pane it is not ended here: one of the
 * session's remaining blocks may be that pane, and a later read with its file recovers it (P13).
 */
export function reconcileStoppedLaunch(projectName: string, record: WorkspaceStatus, state: Pick<RexSessionState, "state" | "reason">, unverified: number, notices: string[], onChange?: OnChange): ReconcileStep {
  const gen = record.launchId;
  if (!endsLaunch(projectName, record, state, unverified)) return { kind: "current", record };
  const confirmedGone = state.reason === SESSION_GONE;
  let failed = false;
  const notice = endRexLaunch(projectName, record, { confirmedGone, onFailure: () => { failed = true; } });
  if (notice) {
    notices.push(notice);
    // Routine unless a step failed: the launch or the row that follows says the same, and a launch from this tab must still close it (D1).
    onChange?.(`${projectName}: ${notice}`, { routine: !failed });
  }
  const latest = readStatusRecord(projectName) ?? record;
  return latest.launchId !== gen ? { kind: "superseded", record: latest } : { kind: "current", record: latest };
}

// --- Reconciliation of ended Rex launches (plan P12, phase-5.md) ---

/** Step A (the snapshot) failed; the record write failure is `RecordWriteError`, anything else comes from the lock. */
class SnapshotStepFailure extends Error {}

/** The files the end-of-launch steps remove for this record: always the sidecars; the session files only once the session is confirmed gone. */
function removableLaunchFiles(project: string, record: WorkspaceStatus, launchId: string, confirmedGone: boolean): LaunchFileSet {
  const panes = readLaunchManifest(project, launchId)?.paneOrder ?? record.panes;
  const files = launchArtifactFiles(project, launchId, panes);
  return confirmedGone ? files : { liveness: files.liveness, panes: [] };
}

/** Rule 1 of the reconciliation: no `endedAt` yet, or `endedAt` with removable per-launch files left behind (the set is built only then). */
export function needsReconciliation(project: string, record: WorkspaceStatus, confirmedGone: boolean): boolean {
  if (!record.launchId) return false;
  if (!record.endedAt) return true;
  return launchFileList(removableLaunchFiles(project, record, record.launchId, confirmedGone)).some((file) => existsSync(file));
}

export const ENDED_OUTSIDE = "workspace ended outside Summon";

export interface EndLaunchOptions {
  /** The session is confirmed gone on the record's server: the manifest and pane files may go too. */
  confirmedGone: boolean;
  /** How the notice names the event (default: a workspace that ended outside Summon). */
  label?: string;
  /** Called when a step failed (the notice names it): something the user must read. */
  onFailure?: () => void;
}

/**
 * Ordered, idempotent end-of-launch steps for the record's own generation: A snapshot (collected
 * before the lock, written inside it), B `endedAt` on the record, C removal of this launch's
 * files (`afterWrite`, still under the lock). The lock excludes other writers; the steps are not
 * all-or-nothing, so a later read completes whatever is left (`endedAt` present skips A and B;
 * `afterWrite` retries C). Returns the notice to show, if any. Shared by the reconciling readers (a
 * workspace that ended outside Summon) and `summon clean`.
 */
export function endRexLaunch(project: string, record: WorkspaceStatus, options: EndLaunchOptions): string | undefined {
  const gen = record.launchId;
  if (!gen) return undefined;
  const label = options.label ?? ENDED_OUTSIDE;
  const files = removableLaunchFiles(project, record, gen, options.confirmedGone);
  const completed: string[] = [];
  const fileFailures: string[] = [];
  let snapshot: ReturnType<typeof collectSnapshot>;
  let missed: SnapshotUnavailable | undefined;
  try {
    snapshot = record.endedAt ? null : collectSnapshot(project, record.directory, record.layout);
  } catch (error) {
    if (error instanceof SnapshotUnavailable) missed = error;
    else {
      options.onFailure?.();
      return `${label}; snapshot failed: ${getErrorMessage(error)}; will retry on the next read`;
    }
  }
  try {
    const { outcome } = withOwnedRecord(
      project,
      { launchId: gen },
      (current) => {
        if (!current || current.endedAt) return null;
        try {
          if (snapshot) writeSnapshotFile(snapshot);
        } catch (error) {
          if (error instanceof SnapshotUnavailable) missed = error;
          else throw new SnapshotStepFailure(getErrorMessage(error));
        }
        if (missed) {
          options.onFailure?.();
          const advice = PROJECT_NAME_RE.test(project) && usableDirectory(record.directory)
            ? `To capture current state, run summon snapshot save ${project} --dir ${shellQuote(record.directory)}`
            : "To capture current state, save a new snapshot from the project directory with a valid project name.";
          completed.push(`${missed.message} ${advice}`);
        } else if (snapshot) completed.push(`snapshot saved ${snapshot.timestamp}`);
        else completed.push(snapshot === null ? "snapshot skipped (no git repository)" : "snapshot skipped (no commits yet)");
        return { ...current, endedAt: new Date().toISOString() };
      },
      (_outcome, final) => {
        if (final?.endedAt) fileFailures.push(...removeLaunchFileSet(files).failures);
      },
    );
    if (outcome === "superseded") return undefined;
    const fileNote = fileFailures.length > 0 ? `${fileFailures.length} launch ${fileFailures.length === 1 ? "file" : "files"} of [${project}] ${outcome === "unchanged" ? "still " : ""}could not be removed: ${fileFailures[0]}; will retry` : undefined;
    if (fileNote !== undefined) options.onFailure?.();
    if (outcome === "unchanged") return fileNote;
    return [label, ...completed, ...(fileNote ? [fileNote] : [])].join("; ");
  } catch (error) {
    options.onFailure?.();
    const step = error instanceof SnapshotStepFailure ? "snapshot" : error instanceof RecordWriteError ? "record" : "lock";
    return [label, ...completed, `${step} failed: ${getErrorMessage(error)}`, "will retry on the next read"].join("; ");
  }
}
