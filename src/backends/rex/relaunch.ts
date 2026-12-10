import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { launchArtifactFiles, launchArtifactPaths, listLaunchManifests, paneSetupInput, readLaunchManifest, removePaneSetup, writeLaunchManifest, writePaneSetup } from "../../launch-identity.js";
import type { LaunchManifest } from "../../launch-identity.js";
import { deliverPendingSignals } from "../../file-lock.js";
import { launchLiveness, removeLaunchFileSet, withOwnedRecord } from "../../status-record.js";
import type { RexWorkspaceStatus } from "../../status-record.js";
import { escapeControlChars, isDisplaySafe } from "../../ui/sanitize.js";
import { getErrorMessage } from "../../utils.js";
import type { RexCli } from "./cli.js";
import { buildSessionCreateRequest, paneSetupScript, startupPanes } from "./layout.js";
import type { SessionCreateInput, StartupPane } from "./layout.js";
import { answer, blockCall } from "./status.js";
import { asRecord } from "./types.js";
import type { RexBlockIdentity, RexIdentity } from "./types.js";

/**
 * D6 relaunch (owner decision 2026-12-10, plan R3-R7): after a Rex server restart, Rex restores a workspace session with
 * the same blocks, each a fresh login shell at a prompt (`restored`, Phase 2). `summon <project>` then restarts the
 * pane commands in those panes instead of making a second session: each pane's startup lines go to a 0600 setup file and
 * Summon types only the short line that sources it (`block call write`). It types only into a pane whose foreground
 * program is a shell (R5); the root pane must be one, because it carries the bootstrap and the cleanup trap.
 */

/** Login shells a restored pane can run (the foreground's process name; Rex starts them through `login`, argv0 `-zsh`). */
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh"]);

/** One recorded pane of a restored session and its foreground program, as `block call process` reads it. */
interface RestoredPane {
  block: RexBlockIdentity;
  /** The foreground's process name, display-safe; undefined when it could not be read. */
  program?: string;
  /** Why the program could not be read. */
  unreadable?: string;
  /** The pane is at a shell prompt: a relaunch types into it. */
  shell: boolean;
  fish: boolean;
}

/** What the relaunch decision found (R5): the restored record, and each recorded pane's program. */
export interface RelaunchTarget {
  record: RexWorkspaceStatus;
  panes: RestoredPane[];
}

/** `block call process` for one recorded pane: its foreground program and whether it is a shell. */
function restoredPane(cli: RexCli, sessionId: string, block: RexBlockIdentity): RestoredPane {
  const result = blockCall(cli, sessionId, block.blockId, "process");
  if (!result.ok) return { block, unreadable: result.reason, shell: false, fish: false };
  const name = asRecord(answer(result)?.["foreground"])?.["name"];
  if (typeof name !== "string" || name === "" || !isDisplaySafe(name)) return { block, unreadable: "Rex named no foreground program", shell: false, fish: false };
  const base = name.replace(/^-/, "");
  return { block, program: name, shell: SHELLS.has(base), fish: base === "fish" };
}

function rootOf(identity: RexIdentity): RexBlockIdentity | undefined {
  return identity.blocks.find((block) => block.blockId === identity.rootBlockId);
}

/**
 * The relaunch decision (R5), reads only: each recorded pane's foreground program, the root pane first. A root pane that
 * is not at a shell refuses the relaunch, naming the program and the two ways on; so does a Summon that runs inside one of
 * the restored panes (`callerBlock`, the caller's `REX_BLOCK`): Rex reports Summon itself as that pane's program, and a
 * line typed there would reach Summon, not the shell. The caller decided that the record is `restored` (Phase 2), which
 * needs a named root pane; a record without one is never relaunched.
 */
export function planRelaunch(cli: RexCli, record: RexWorkspaceStatus, callerBlock = process.env["REX_BLOCK"]): { ok: true; target: RelaunchTarget } | { ok: false; reason: string } {
  const project = record.project;
  const identity = record.rex;
  const root = rootOf(identity);
  if (!root) return { ok: false, reason: `Workspace [${project}] was restored by Rex, but its root pane is not recorded. Run summon ${project} --new-window.` };
  const caller = identity.blocks.find((block) => block.blockId === callerBlock);
  if (caller) return { ok: false, reason: `Workspace [${project}] was restored by Rex, and this summon runs in its pane ${caller.name}. Run summon ${project} from a Rex tab outside the workspace, or run summon ${project} --new-window.` };
  const rootPane = restoredPane(cli, identity.sessionId, root);
  if (!rootPane.shell) {
    return {
      ok: false,
      reason: rootPane.program
        ? `Workspace [${project}] was restored by Rex, but its root pane runs ${rootPane.program}. Close that program and retry, or run summon ${project} --new-window.`
        : `Workspace [${project}] was restored by Rex, but its root pane's program could not be read (${escapeControlChars(rootPane.unreadable ?? "unknown")}). Retry, or run summon ${project} --new-window.`,
    };
  }
  const panes = identity.blocks.map((block) => (block === root ? rootPane : restoredPane(cli, identity.sessionId, block)));
  return { ok: true, target: { record, panes } };
}

/** The panes a relaunch leaves as they are (R5): a program runs there, or its program could not be read. */
const leftPanes = (panes: RestoredPane[]): RestoredPane[] => panes.filter((pane) => !pane.shell);

/** R6: what a dry run says about the restart, after the server line. */
export function relaunchPreview(target: RelaunchTarget): string[] {
  const identity = target.record.rex;
  const restarts = target.panes.filter((pane) => pane.shell).map((pane) => pane.block.name);
  const left = leftPanes(target.panes).map((pane) => `${pane.block.name} (${pane.program ?? "unreadable"})`);
  return [
    `-- Server: ${identity.server}`,
    `-- Restart: Rex session ${identity.sessionId} (restored); restarts ${restarts.join(", ")}${left.length > 0 ? `; leaves ${left.join(", ")}` : ""}`,
  ];
}

interface TypedPane { pane: StartupPane; restored: RestoredPane }

/**
 * The panes a relaunch types into, in the layout's order: the restored ones at a shell. The first is the root pane,
 * which carries the bootstrap and the trap; a layout whose first pane is not the restored root cannot restart there.
 * The real run and its dry run share this list.
 */
/** R-4: the refusal when the layout's first pane is not the restored root (only there can the bootstrap run); else undefined. */
export function layoutRootMismatch(target: RelaunchTarget, firstPane: string | undefined): string | undefined {
  const project = target.record.project;
  const restoredRoot = rootOf(target.record.rex)?.name;
  if (firstPane !== undefined && firstPane === restoredRoot) return undefined;
  return `Workspace [${project}] was restored by Rex with root pane ${restoredRoot ?? "(unknown)"}, but the layout now starts with ${firstPane ?? "no pane"}. Run summon ${project} --new-window for the new layout.`;
}

function typedPanes(target: RelaunchTarget, input: SessionCreateInput): { planned: StartupPane[]; typed: [TypedPane, ...TypedPane[]] } {
  const planned = startupPanes(input);
  const byName = new Map(target.panes.map((pane) => [pane.block.name, pane]));
  const typed = planned.flatMap((pane) => { const restored = byName.get(pane.name); return restored?.shell ? [{ pane, restored }] : []; });
  const [first, ...rest] = typed;
  const mismatch = layoutRootMismatch(target, planned[0]?.name);
  if (mismatch) throw new Error(mismatch);
  // The root pane is a shell (planRelaunch refused it otherwise), so it is the first typed pane.
  if (!first) throw new Error(layoutRootMismatch(target, undefined));
  return { planned, typed: [first, ...rest] };
}

/** R6: the dry-run body of a relaunch: each setup script a real run would write, in typing order (root first). */
export function paneSetupScriptsPreview(target: RelaunchTarget, input: SessionCreateInput): string {
  return typedPanes(target, input).typed
    .map(({ pane, restored }, i) => `# pane ${pane.name} (${restored.block.blockId})\n${paneSetupScript(input, pane, i === 0, restored.fish)}`)
    .join("\n");
}

interface RelaunchResult {
  /** The identity the launcher records with the new launch id: the restored session, its blocks for the panes shown. */
  identity: RexIdentity;
  /** The pane names the record lists: the launcher's panes that the restored session has. */
  panes: string[];
  notices: string[];
}

/** The `block call write` of one typed line (R4). The data comes on stdin, never in argv. */
function typeInto(cli: RexCli, sessionId: string, blockId: string, data: string) {
  return cli.call("block-write", ["block", "call", "-s", sessionId, "-b", blockId, "write", "-"], { input: JSON.stringify({ data }) });
}

/**
 * Remove one launch's files under the status lock, when the record matches `expectation`; the record is never written.
 * Returns the first failure.
 */
function removeLaunchFiles(project: string, expectation: Parameters<typeof withOwnedRecord>[1], launchId: string, paneOrder: readonly string[]): string | undefined {
  try {
    let failures: string[] = [];
    const { afterErrors } = withOwnedRecord(project, expectation, () => null, () => {
      failures = removeLaunchFileSet(launchArtifactFiles(project, launchId, paneOrder)).failures;
    });
    return failures[0] ?? afterErrors[0]?.message;
  } catch (error) {
    return getErrorMessage(error);
  }
}

/** Remove every file of a relaunch that typed nothing (its manifest last); a failure is a notice. */
function removeFailedRelaunch(manifest: LaunchManifest): string | undefined {
  const failure = removeLaunchFiles(manifest.project, "replace", manifest.launchId, manifest.paneOrder);
  return failure ? `could not remove the files of failed launch ${manifest.launchId}: ${failure}; summon clean --orphans names it` : undefined;
}

/**
 * The relaunch itself (R3, R4), under the launch lock: the launch id is the launcher's new one. It writes the manifest
 * (P13: the new receipts prove the session again, so an interrupted relaunch is adopted later), every setup file, then
 * types the root pane's line first. A failure there that typed nothing removes this launch's files and keeps the record
 * (the session is untouched). A write whose outcome is unknown (a timeout) keeps them: the line may have arrived, and
 * then the next status read adopts this launch from its receipt. A later pane that fails is named and left.
 * `panes` are the pane names the launcher planned (its `paneNames`).
 */
export async function relaunchRestored(cli: RexCli, target: RelaunchTarget, input: SessionCreateInput, panes: string[]): Promise<RelaunchResult> {
  const { project, launchId } = input;
  const identity = target.record.rex;
  const { planned, typed } = typedPanes(target, input);
  const restoredNames = new Set(identity.blocks.map((block) => block.name));
  // A pane the restored session lacks is not recorded: it would stay unverified and keep the launch from ending.
  const recorded = panes.filter((name) => restoredNames.has(name));
  const { paneOrder, labels } = buildSessionCreateRequest(input);
  const blockOf = new Map(identity.blocks.map((block) => [block.name, block]));
  const manifest: LaunchManifest = {
    version: 1,
    launchId,
    project,
    directory: resolve(input.targetDir),
    layout: input.layoutLabel ?? "unknown",
    panes: recorded,
    paneOrder,
    // The restored blocks keep the labels Rex restored; a pane that has no block keeps the planned label.
    blockLabels: Object.fromEntries(paneOrder.map((name) => [name, blockOf.get(name)?.label ?? labels[name] ?? ""])),
    backend: "rex",
    server: identity.server,
    startedAt: new Date().toISOString(),
    restarts: identity.sessionId,
  };
  writeLaunchManifest(manifest);

  const notices: string[] = [];
  try {
    typed.forEach(({ pane, restored }, i) => writePaneSetup(project, launchId, pane.name, paneSetupScript(input, pane, i === 0, restored.fish)));
  } catch (error) {
    const leftover = removeFailedRelaunch(manifest);
    throw new Error(`could not write the setup files of [${project}]: ${getErrorMessage(error)}${leftover ? `; ${leftover}` : ""}`, { cause: error });
  }
  const [root, ...others] = typed;
  const rootWrite = typeInto(cli, identity.sessionId, root.restored.block.blockId, paneSetupInput(project, launchId, root.pane.name, root.restored.fish));
  if (!rootWrite.ok) {
    if (rootWrite.outcome !== "none") {
      throw new Error(`could not confirm the restart of [${project}] in its restored Rex session: ${rootWrite.reason}. If its root pane restarted, the next summon status adopts it; otherwise retry, and summon clean --orphans removes the files of launch ${launchId}`);
    }
    const leftover = removeFailedRelaunch(manifest);
    throw new Error(`could not restart [${project}] in its restored Rex session: ${rootWrite.reason}${leftover ? `; ${leftover}` : ""}`);
  }
  // An interrupt during the write ends the relaunch here: the root pane restarts, the record still names the earlier
  // launch, and the next status read adopts this one from its receipt (P13).
  await deliverPendingSignals();
  for (const { pane, restored } of others) {
    const written = typeInto(cli, identity.sessionId, restored.block.blockId, paneSetupInput(project, launchId, pane.name, restored.fish));
    if (!written.ok) {
      removePaneSetup(project, launchId, pane.name);
      notices.push(`could not restart pane ${pane.name} (${written.reason}); it stays at its shell prompt`);
    }
  }
  const left = leftPanes(target.panes.filter((pane) => paneOrder.includes(pane.block.name)))
    .map((pane) => (pane.program ? `${pane.block.name} runs ${pane.program}` : `${pane.block.name} (its program could not be read)`));
  if (left.length > 0) notices.push(`left as is: ${left.join(", ")}`);
  const missing = planned.filter((pane) => pane.command !== "" && panes.includes(pane.name) && !restoredNames.has(pane.name)).map((pane) => pane.name);
  if (missing.length > 0) notices.push(`not in the restored session: ${missing.join(", ")}; summon ${project} --new-window starts the full layout`);
  return { identity: { ...identity, blocks: identity.blocks.filter((block) => recorded.includes(block.name)) }, panes: recorded, notices };
}

/**
 * R3: once the new launch is the record, the previous launch's files go (manifest, pane receipts, any marker); the
 * session stays. Its trap already ran when the server stopped. Nothing is removed when the record is not the new
 * launch (another launch published, or the publication failed). Returns a notice when a file could not go.
 */
/** A relaunch whose root line ran: its root receipt exists, or its markers are alive. */
function relaunchRan(project: string, manifest: LaunchManifest): boolean {
  const root = manifest.paneOrder[0];
  return launchLiveness(project, manifest.launchId) === "alive"
    || (root !== undefined && existsSync(launchArtifactPaths(project, manifest.launchId).pane(root).file));
}

export function endPreviousLaunch(project: string, launchId: string, previous: RexWorkspaceStatus): string | undefined {
  const previousId = previous.launchId;
  if (!previousId) return undefined;
  const root = rootOf(previous.rex)?.name;
  const paneOrder = readLaunchManifest(project, previousId)?.paneOrder
    ?? [...(root ? [root] : []), ...previous.rex.blocks.map((block) => block.name).filter((name) => name !== root)];
  // V12: an earlier relaunch of this session whose root line never ran (no root receipt, no live marker) goes too; its
  // setup files hold the panes' environment. One that ran is left for adoption or `clean --orphans`. The launch lock
  // is held here, so no other relaunch of this project is in flight.
  const unconfirmed = listLaunchManifests(project).filter((manifest) =>
    manifest.restarts === previous.rex.sessionId && manifest.server === previous.rex.server
    && manifest.launchId !== launchId && manifest.launchId !== previousId && !relaunchRan(project, manifest));
  const failures = [[previousId, paneOrder] as const, ...unconfirmed.map((manifest) => [manifest.launchId, manifest.paneOrder] as const)]
    .flatMap(([id, order]) => { const failure = removeLaunchFiles(project, { launchId }, id, order); return failure ? [`could not remove the files of the earlier launch ${id} of [${project}]: ${failure}`] : []; });
  return failures.length > 0 ? `${failures.join("; ")}; summon clean --orphans removes them` : undefined;
}
