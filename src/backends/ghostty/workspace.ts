/**
 * Ghostty record port (AR-M1): what Summon does with a recorded Ghostty workspace. Liveness comes from the per-launch
 * sidecars (P12, read.ts); focus, inspect and title use the exact native identity the launch captured.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { focusTerminal, readNativeInventory, titleTerminal } from "./native.js";
import type { NativeFailure } from "../port.js";
import { escapeControlChars } from "../../ui/sanitize.js";
import { launchLiveness, unlinkIgnoringMissing } from "../../status-record.js";
import { launchArtifactPaths, launchesDir, launchIdsOf } from "../../launch-identity.js";
import type { ResolvedStatus } from "../../status.js";
import { PROJECT_NAME_RE } from "../../validation.js";
import { out } from "../../ui/output.js";
import type { WorkspaceBackend } from "../port.js";

/** Resolve a recorded exact UUID without activating or querying the application. */
function resolveWorkspaceTerminal(projectName: string, paneName: string | undefined, status: ResolvedStatus | null): { kind: "target"; terminalId: string } | NativeFailure {
  if (!PROJECT_NAME_RE.test(projectName)) return { kind: "unavailable", code: "missing", reason: "Invalid project name. Run summon inspect <project>." };
  if (status?.backend === "rex") return { kind: "unavailable", code: "missing", reason: `[${projectName}] runs in Rex; its panes are Rex blocks, not Ghostty terminals. Run summon inspect ${projectName}.` };
  if (!status?.native) return { kind: "unavailable", code: "missing", reason: "Exact native identity is unavailable. Select in Ghostty or explicitly relaunch when ready to capture identity; run summon inspect <project>." };
  const terminalId = paneName === undefined ? status.native.rootTerminalId : status.native.panes.find(p => p.name === paneName)?.terminalId;
  if (!terminalId) return { kind: "unavailable", code: "missing", reason: `Unknown pane. Valid panes: ${status.native.panes.map(p => p.name).join(", ")}. Run summon inspect ${projectName}.` };
  return { kind: "target", terminalId };
}

/**
 * SE-M2: a setup script older than this belongs to a launch whose root shell never read it (the window closed before
 * its first prompt), and it still holds the workspace environment. A launch in progress writes its script just before
 * osascript (30 s timeout) types the source line, and the shell reads it at its first prompt, so a fresh script may be
 * about to be read. Ten minutes is far longer than any shell startup, so the sweep never races a launch.
 */
const STALE_SETUP_MS = 10 * 60_000;

/** Launch ids from the launch directory's file names with the given suffix, the current launch excluded. */
function earlierLaunchIds(names: readonly string[], suffix: string, currentLaunchId: string | undefined): string[] {
  return launchIdsOf(names, suffix).filter((launchId) => launchId !== currentLaunchId);
}

function isOlderThan(path: string, ms: number, now: number): boolean {
  try {
    return now - statSync(path).mtimeMs > ms;
  } catch {
    return false; // gone or unreadable: nothing to remove
  }
}

/** Ghostty per-launch files: liveness pairs of launches other than the current one whose shell is proven dead (its pid, not its marker), and unread setup scripts past STALE_SETUP_MS of any launch, the current one included. */
function sweepGhosttyLaunchFiles(project: string, currentLaunchId: string | undefined): { pairs: number; setups: number } {
  let names: string[];
  try {
    names = readdirSync(launchesDir(project));
  } catch {
    return { pairs: 0, setups: 0 };
  }
  let pairs = 0;
  for (const launchId of earlierLaunchIds(names, ".pid", currentLaunchId)) {
    const paths = launchArtifactPaths(project, launchId);
    if (existsSync(paths.manifest)) continue; // a Rex launch: handled by adoption
    if (launchLiveness(project, launchId) !== "dead") continue;
    if (unlinkIgnoringMissing(paths.pid) && unlinkIgnoringMissing(paths.active)) pairs += 1;
  }
  let setups = 0;
  const now = Date.now();
  // WB L1: the current launch too. Its file is still needed only until its shell's first prompt, which the age bound covers.
  for (const launchId of launchIdsOf(names, ".setup")) {
    const paths = launchArtifactPaths(project, launchId);
    if (existsSync(paths.manifest)) continue;
    if (isOlderThan(paths.setup, STALE_SETUP_MS, now) && unlinkIgnoringMissing(paths.setup)) setups += 1;
  }
  return { pairs, setups };
}

/** `summon clean`: the count reports liveness pairs only; an unread setup script is removed without a line. */
function sweepDeadGhosttyLaunches(project: string, currentLaunchId: string | undefined): number {
  return sweepGhosttyLaunchFiles(project, currentLaunchId).pairs;
}

/** Native failures are observations; they never overwrite root-shell workspace state. */
function inspectGhostty(project: string, status: ResolvedStatus, json: boolean): void {
  const missing =
    "Exact native identity is unavailable. Select in Ghostty or explicitly relaunch when ready to capture identity.";
  const inventory = status.native
    ? readNativeInventory(status.native.panes.map((p) => p.terminalId))
    : undefined;
  const reason = !status.native
    ? missing
    : inventory?.kind !== "available"
      ? inventory?.reason
      : undefined;
  const panes = (status.native?.panes ?? []).map((pane) => {
    const observation =
      inventory?.kind === "available"
        ? inventory.panes.find((p) => p.terminalId === pane.terminalId)
        : undefined;
    return {
      name: pane.name,
      terminalId: pane.terminalId,
      pid: observation?.pid ?? null,
      tty: observation?.tty ?? null,
      title: observation?.title ?? null,
      availability: observation ? "available" : "unavailable",
    };
  });
  const available =
    !reason &&
    panes.length > 0 &&
    panes.every((p) => p.availability === "available");
  const explanation =
    reason ??
    (!available
      ? "A recorded pane is closed or unavailable. Inspect in Ghostty; explicitly relaunch when ready to capture new identity."
      : undefined);
  const result = {
    project,
    state: status.state,
    availability: available ? "available" : "unavailable",
    ...(explanation ? { reason: explanation } : {}),
    panes,
  };
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${project}: ${result.state} (${result.availability})`);
    for (const pane of panes)
      console.log(
        `  ${pane.name}  ${pane.terminalId}  PID ${pane.pid ?? "UNAVAILABLE"}  ${pane.tty ?? "UNAVAILABLE"}  ${escapeControlChars(pane.title ?? "UNAVAILABLE")}`,
      );
    if (explanation) console.log(explanation);
  }
  if (!available) process.exit(2);
}

export const GhosttyWorkspace: WorkspaceBackend = {
  id: "ghostty",
  previewFocus(project, status) {
    const target = resolveWorkspaceTerminal(project, undefined, status);
    return target.kind === "target" ? { kind: "focused" } : target;
  },
  focus(project, status, pane) {
    const target = resolveWorkspaceTerminal(project, pane, status);
    return target.kind === "target" ? focusTerminal(target.terminalId) : target;
  },
  inspect: inspectGhostty,
  title(project, status, scope, operation, pane) {
    const target = resolveWorkspaceTerminal(project, pane, status);
    return target.kind === "target" ? titleTerminal(target.terminalId, scope, operation) : target;
  },
  // No stillRunningNotice: a Ghostty window is not tracked once another launch replaces its record.
  close(project, _record, sweptNote) {
    out(`[${project}] is a Ghostty workspace; nothing to close.${sweptNote}`);
  },
  sweepLaunches: sweepDeadGhosttyLaunches,
  reviewLaunches(project, current) {
    const { pairs, setups } = sweepGhosttyLaunchFiles(project, current ?? undefined);
    if (pairs > 0) out(`${pairs} stale Ghostty launch file pair${pairs === 1 ? "" : "s"} of [${project}] removed.`);
    if (setups > 0) out(`${setups} unread Ghostty setup script${setups === 1 ? "" : "s"} of [${project}] removed.`);
    return pairs + setups;
  },
};
