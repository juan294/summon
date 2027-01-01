/**
 * Rex record port (AR-M1): what Summon does with a recorded Rex workspace. State comes from the server
 * (`backends/rex/read.ts`, reached through backends/read.ts); focus, inspect and title pass the shared pre-flight first (plan P10); `summon clean`
 * closes an empty session (P17) and reviews earlier launches (P13 in command form).
 */
import { callerRexSession, resolveBackendForLaunch } from "../../backend.js";
import { existsSync } from "node:fs";
import { createRexCli, defaultRexServer, resolveBlockSession, rexKill } from "./cli.js";
import { SESSION_GONE, checkRestored, focusRex, inspectRex, recordedSessionState, sessionListings, titleRex, viewBlockIds, viewSession } from "./status.js";
import type { SessionListings, SessionView } from "./status.js";
import type { RexIdentity } from "./types.js";
import { adoptDeps, adoptOrphans, conflictsWithSession, earlierSessionFate, launchLockOnce, leadsAstray, leftForLock, readPaneFile, readPaneMapping, removeOrphanLaunch, restartPending, strandedTokenNotice, unusableLaunches, unusablePanes, unverifiedAdvice, withRecoveryCommand } from "./launch.js";
import type { LaunchLockHold, UnverifiedLaunch } from "./launch.js";
import { endRexLaunch } from "./reconcile.js";
import { requireRexBinary, rexBinaryPath, rexCommandGate } from "./read.js";
import type { RexCommandGate } from "./read.js";
import { isLiveState, readStatusRecord, unverifiedMessage } from "../../status-record.js";
import type { WorkspaceStatus } from "../../status-record.js";
import { launchArtifactPaths, listLaunchManifests } from "../../launch-identity.js";
import type { LaunchManifest } from "../../launch-identity.js";
import type { ResolvedStatus } from "../../status.js";
import { escapeControlChars } from "../../ui/sanitize.js";
import { shellQuote } from "../../shell-escape.js";
import { fail, note, out } from "../../ui/output.js";
import type { WorkspaceBackend } from "../port.js";

const LIMITATION = "Rex has no conditional destroy: anything added to it after the check was closed with it.";

/** The pre-flight for a Rex status (the record port is chosen from a Rex record, so a status is always present). */
function gateOf(project: string, status: ResolvedStatus | null): RexCommandGate {
  if (!status) return { ok: false, failure: { kind: "unavailable", code: "missing", reason: unverifiedMessage(project, "nothing is recorded", "rex") } };
  return rexCommandGate(project, status);
}

/** `summon inspect` for a Rex record: block ids instead of terminal ids; the tty is never available. */
function inspectRexWorkspace(project: string, status: ResolvedStatus, json: boolean): void {
  const gate = rexCommandGate(project, status);
  const inspected = gate.ok
    ? inspectRex(gate.cli, gate.identity, status.panes, project, gate.liveBlocks)
    : { availability: "unavailable" as const, reason: gate.failure.reason, panes: [] };
  const available = inspected.availability === "available";
  // D6: a restored workspace is inspectable; its hint says its commands are not running.
  const reasons = [inspected.reason];
  if (status.state === "restored") reasons.push(status.reason);
  if (inspected.programUnavailable) reasons.push("root pane activity unavailable");
  if (inspected.detailsUnavailable || inspected.programUnavailable || inspected.portsUnread) {
    reasons.push(`retry with summon inspect ${project}`);
  }
  const reason = reasons.filter(Boolean).join("; ");
  const result = {
    project,
    state: status.state,
    backend: "rex",
    availability: available ? "available" : "unavailable",
    ...(reason ? { reason } : {}),
    panes: inspected.panes,
    ...(inspected.programUnavailable ? { programUnavailable: true } : {}),
    ...(inspected.programStatus ? { programStatus: inspected.programStatus } : {}),
    ...(inspected.portsStatus ? { portsStatus: inspected.portsStatus, portsReason: inspected.portsReason } : {}),
  };
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${project}: ${result.state} (${result.availability}, Rex)`);
    for (const pane of inspected.panes) {
      console.log(`  ${escapeControlChars(pane.name)}  ${pane.blockId ?? "UNVERIFIED"}  PID ${pane.pid ?? "UNAVAILABLE"}  UNAVAILABLE  ${escapeControlChars(pane.title ?? "UNAVAILABLE")}`);
      // Addresses and labels come from the pane's programs and the server: escaped.
      if (pane.ports && pane.ports.length > 0)
        console.log(`    ports: ${pane.ports.map((p) => escapeControlChars(`${p.port} ${p.address}${p.process ? ` (${p.process})` : ""}`)).join(", ")}`);
    }
    if (inspected.programUnavailable) console.log("  program: ? (unavailable)");
    const program = inspected.programStatus;
    // Every program-status text comes from the pane's programs (OSC 7501): all of it is escaped.
    if (program) {
      const fields = [program.kind && `(${program.kind})`, program.app, program.title, program.msg].filter((f): f is string => Boolean(f));
      console.log(`  program: ${[program.state, ...fields.map(escapeControlChars)].join(" ")}`);
    }
    if (inspected.portsReason) console.log(`  live ports: ${escapeControlChars(inspected.portsReason)}`);
    if (reason) console.log(escapeControlChars(reason));
  }
  if (!available) process.exit(2);
}

function liveNames(identity: RexIdentity, view: SessionView): { recorded: string[]; unrecorded: number } {
  const present = viewBlockIds(view);
  const recorded = identity.blocks.filter((b) => present.has(b.blockId)).map((b) => b.name);
  return { recorded, unrecorded: present.size - recorded.length };
}

function refuseLive(project: string, { server, sessionId }: RexIdentity, names: { recorded: string[]; unrecorded: number }, hint?: string): never {
  const parts: string[] = [];
  if (names.recorded.length > 0) parts.push(names.recorded.join(", "));
  if (names.unrecorded > 0) parts.push(`${names.unrecorded} unrecorded block${names.unrecorded === 1 ? "" : "s"}`);
  fail(`[${project}] still has live panes (${parts.join("; ")}); not cleaned. Close them or run ${rexKill(server, sessionId)} yourself.${hint ? ` It was ${hint}.` : ""}`);
  process.exit(2);
}

/**
 * `summon clean <project>` (plan P17): destroy the recorded Rex session only when Summon's own check shows it empty,
 * then run the same ordered end-of-launch steps as reconciliation.
 */
function closeRex(project: string, record: Parameters<WorkspaceBackend["close"]>[1], sweptNote: string): void {
  if (!record.rex) {
    fail(`[${project}] has no valid Rex identity. Check the original workspace before relaunching.`);
    process.exit(2);
  }
  const identity = record.rex;
  const cli = createRexCli(requireRexBinary(), identity.server);
  const state = recordedSessionState(cli, { rex: identity, launchId: record.launchId }, project);
  if (state.state === "unknown") {
    fail(unverifiedMessage(project, state.reason, "rex"));
    process.exit(2);
  }
  if (state.reason === SESSION_GONE) {
    const notice = endRexLaunch(project, record, { confirmedGone: true });
    out(`Rex session for [${project}] is already gone; nothing to close.${sweptNote}`);
    if (notice) note(notice);
    return;
  }
  // The state probe is Summon's own check; one more `session.view` immediately before the destroy
  // names the live panes for a refusal or confirms the session is still empty (P17: small window, not zero).
  const recheck = viewSession(cli, identity.sessionId);
  if (!recheck.ok) {
    fail(unverifiedMessage(project, recheck.reason, "rex"));
    process.exit(2);
  }
  const names = liveNames(identity, recheck.view);
  if (names.recorded.length > 0 || names.unrecorded > 0) refuseLive(project, identity, names, state.state === "restored" ? state.reason : undefined);
  if (!state.reason?.startsWith("empty Rex session")) {
    // The probe saw panes that closed before the recheck: not cleaned on this run; the next run sees an empty session.
    fail(`[${project}] was not empty when checked (${state.reason ?? state.state}); run summon clean ${project} again.`);
    process.exit(2);
  }
  const killed = cli.call("kill", ["kill", identity.sessionId], { timeoutMs: 10_000 });
  if (!killed.ok) {
    fail(`could not close Rex session ${identity.sessionId}: ${killed.reason}`);
    process.exit(2);
  }
  const notice = endRexLaunch(project, record, { confirmedGone: true, label: "session closed" });
  out(`Closed empty Rex session [${project}] (${identity.sessionId}). ${LIMITATION}${sweptNote}`);
  if (notice) note(notice);
}

/** How `--orphans` names one launch. */
const orphanLabel = (project: string, manifest: LaunchManifest): string =>
  `launch ${manifest.launchId} of [${project}] (started ${manifest.startedAt}, server ${manifest.server ?? "none"})`;

/** The line of a launch that stays: what is wrong with it, the sessions that can be its own and, when that is safe to advise, the command that ends it. */
function leftInPlace(project: string, launch: UnverifiedLaunch, line: string, binary: string): string {
  // The server that a launch from this terminal uses.
  const detected = resolveBackendForLaunch();
  const own = detected.ok && detected.backend === "rex" ? detected.server : defaultRexServer();
  const server = "problem" in launch ? own : launch.server;
  const { text, command } = unverifiedAdvice(project, launch, server === undefined ? undefined : createRexCli(binary, server), server === own, `run summon clean ${project} --orphans again`);
  const fix = "problem" in launch && launch.fix ? ` ${launch.fix} and retry.` : "";
  const said = `${line}; left in place as evidence.${fix}`;
  if (command && !text && !fix) return withRecoveryCommand(said, command);
  // After sessions or a fix were named, "it" would not say what the command removes.
  return `${said}${text && ` ${text}`}${command ? ` ${fix ? "Otherwise, remove" : "Remove"} the files of this launch with:\n  ${command}` : ""}`;
}

/** `--orphans`: what to say and do about one launch other than `record`, the project's current one (one `ls` per server). */
function reviewOrphan(project: string, manifest: LaunchManifest, record: WorkspaceStatus | null, binary: string, listings: SessionListings, lock: () => LaunchLockHold): string {
  const id = manifest.launchId;
  const gen = record?.launchId ?? null;
  const paths = launchArtifactPaths(project, id);
  const rootName = manifest.paneOrder[0];
  const cli = manifest.server ? createRexCli(binary, manifest.server) : undefined;
  const lookup = (blockId: string) => cli && resolveBlockSession(cli, blockId);
  const root = rootName === undefined ? "malformed" : readPaneFile(paths.pane(rootName).file, lookup);
  const where = orphanLabel(project, manifest);
  if (conflictsWithSession(record?.rex, manifest, root)) return `${where}: the server or session does not match the recorded restart; left in place.`;
  if (root === "unresolved") return `${where}: the session owning the root block could not be verified; left in place.`;
  // Another command removed this launch after the review listed its manifest: a removal takes the manifest before the
  // root pane's file (`removeLaunchFileSet`), so both are gone. It never was a launch without a confirmed session
  // (the rule of `planAdoption`, charter finding apps-names F1 of v2.3.7).
  if (root === "absent" && !existsSync(paths.manifest)) return `${where}: another command removed it during the review; nothing left to do.`;
  const mapping = typeof root === "string" ? undefined : readPaneMapping(manifest, root, lookup);
  const unusable = unusablePanes(project, manifest, () => typeof root === "object" ? root.sessionId : undefined);
  if (typeof root === "string" || mapping === undefined || mapping.malformed.length > 0 || unusable.strayRoot) {
    const reason = root === "absent" ? "never confirmed its session"
      : root === "block-gone" ? "its root block closed before its session was recorded"
      : root === "malformed" || unusable.unreadable.length > 0 ? `has an unreadable pane file (${unusable.unreadable.join(", ") || "root"})`
      : `has pane files that do not belong to its session (${unusable.foreign.join(", ")})`;
    return leftInPlace(project, manifest, `${where}: ${reason}`, binary);
  }
  if (!manifest.server || !cli) return `${where}: manifest names no server; left in place.`;
  // BE-M1: never decide "gone" from a listing taken before this launch's pane file was read, nor while a launch is in progress.
  const fate = earlierSessionFate(project, listings, cli, root.sessionId, lock);
  if (fate.kind === "unlisted") return `${where}: server unreachable (${fate.reason}); left in place.`;
  /** The line for a removal; `tail` (the P17 limitation) comes before a recovery command, which is always last. */
  const removed = (done: string, tail = ""): string => {
    const removal = removeOrphanLaunch(project, { launchId: gen }, manifest);
    if (removal.outcome === "superseded") return `${where}: ${done}; the current record is not this launch's, files left in place.${tail}`;
    const stranded = strandedTokenNotice(removal);
    if (stranded) return withRecoveryCommand(`${where}: ${done}; ${stranded.sentence}.${tail}`, stranded.command);
    if (removal.failures.length > 0) return `${where}: ${done}; a file could not be removed (${removal.failures[0]}); the manifest is kept, run summon clean ${project} --orphans again.${tail}`;
    return `${where}: ${done}; files removed.${tail}`;
  };
  // A launch in progress may own the session (BE-M1): its files stay until the lock is released, expires or its owner dies.
  if (fate.kind === "in-progress") return `${where}: ${leftForLock(`[${project}]`, fate.hold)}.`;
  if (fate.kind === "gone") return removed("its Rex session is gone");
  if (fate.kind === "unreadable") return `${where}: session could not be read (${fate.reason}); left in place.`;
  if (rootName !== undefined && leadsAstray(project, manifest, fate.view)) {
    return leftInPlace(project, manifest, `${where}: has pane files that do not belong to its session (${rootName})`, binary);
  }
  // Only a completed replacement makes a restart of this session a leftover.
  if (record?.rex && record.rex.sessionId === root.sessionId) {
    const state = checkRestored(cli, fate.view, record, project);
    if (state.state === "unknown") return `${where}: ${state.reason}; left in place.`;
    if (state.state === "restored") {
      // Adoption refuses such files and names this review: it must not send the user back (charter rex-launch-files of v2.3.5).
      if (mapping.foreign.length > 0) return leftInPlace(project, manifest, `${where}: has pane files that do not belong to its session (${mapping.foreign.join(", ")}), so its restart cannot be adopted`, binary);
      return `${where}: restarted Rex session ${root.sessionId} but is not adopted yet; left in place. Run summon status to adopt it or see why not.`;
    }
    if (restartPending(record.rex, manifest)) return `${where}: restart not verified; left in place. Retry with summon status --once.`;
    return removed(`Summon restarted its Rex session ${root.sessionId} (now launch ${gen ?? "unknown"})`);
  }
  const blocks = viewBlockIds(fate.view).size;
  if (blocks > 0) return `${where}: Rex session ${root.sessionId} still has ${blocks} block${blocks === 1 ? "" : "s"}; close it yourself with: rex -S ${shellQuote(manifest.server)} kill ${root.sessionId}`;
  // Nothing is closed on the word of one view (charter status-truth F1 of v2.3.11).
  const recheck = viewSession(cli, root.sessionId);
  if (!recheck.ok) return `${where}: its Rex session ${root.sessionId} could not be checked again (${recheck.reason}); left in place.`;
  if (viewBlockIds(recheck.view).size > 0) return `${where}: its Rex session ${root.sessionId} was not empty when checked again; left in place.`;
  const killed = cli.call("kill", ["kill", root.sessionId], { timeoutMs: 10_000 });
  if (!killed.ok) return `${where}: could not close its empty Rex session ${root.sessionId} (${killed.reason}); left in place.`;
  return removed(`closed its empty Rex session ${root.sessionId}`, ` ${LIMITATION}`);
}

/** Both paths use the liveness and pane mapping from the resolved record, including an adoption forecast. */
function focusWorkspacePane(project: string, status: ResolvedStatus | null, pane?: string, mode: "focus" | "preview" = "focus") {
  const gate = gateOf(project, status);
  if (!gate.ok) return gate.failure;
  const result = focusRex(gate.cli, gate.identity, status?.panes ?? [], project, gate.liveBlocks, pane, callerRexSession(), mode);
  // Another app than the preferred one shows it: said here, so `open` keeps its launcher tab (D1) and the monitor prints it too.
  if (result.kind === "focused" && result.notice) note(result.notice);
  // D6 (R6): focus shows a restored workspace and never restarts it; the hint says how.
  if (mode === "focus" && result.kind === "focused" && status?.state === "restored" && status.reason) note(`[${project}] ${status.reason}`);
  return result;
}

export const RexWorkspace: WorkspaceBackend = {
  id: "rex",
  focus: focusWorkspacePane,
  previewFocus: (project, status) => focusWorkspacePane(project, status, undefined, "preview"),

  inspect: inspectRexWorkspace,

  /** Live ports through the shared gate: `unknown` and `stopped` records are never read (no process starts). */
  async livePorts(project, status, budget) {
    const gate = rexCommandGate(project, status);
    if (!gate.ok) return { status: "unavailable", ports: [], reason: gate.failure.reason };
    const { readLivePorts } = await import("./ports.js");
    // A pane file that arrived after adoption appends to the identity. Inspect walks status.panes.
    const byName = new Map(gate.identity.blocks.map(block => [block.name, block]));
    const blocks = status.panes.flatMap(name => byName.get(name) ?? []);
    return readLivePorts({ binary: gate.cli.binary, server: gate.cli.server, sessionId: gate.identity.sessionId, blocks }, budget);
  },

  title(project, status, scope, operation, pane) {
    const gate = rexCommandGate(project, status);
    if (!gate.ok) return gate.failure;
    return titleRex(gate.cli, gate.identity, status.panes, project, scope, operation, pane);
  },

  /** A Ghostty launch over a live Rex session of the same project replaces the record; the session stays (plan §6). */
  stillRunningNotice(project, record) {
    if (!record.rex) return undefined;
    const binary = rexBinaryPath();
    if (!binary) return undefined;
    const state = recordedSessionState(createRexCli(binary, record.rex.server), { rex: record.rex, launchId: record.launchId }, project);
    if (!isLiveState(state.state)) return undefined;
    // D6: a restored session is still open, but its commands are not running.
    const what = state.state === "restored" ? "is still open (restored by Rex after a server restart)" : "is still running";
    return `Rex session [${project}] ${record.rex.sessionId} ${what}; ${rexKill(record.rex.server, record.rex.sessionId)} closes it`;
  },

  close: closeRex,

  prepareReview() {
    requireRexBinary();
  },

  adoptBeforeReview(project, owns) {
    for (const line of adoptOrphans(project, adoptDeps(requireRexBinary()), { reportLeftovers: false, owns })) note(line);
  },

  reviewLaunches(project, current, owns) {
    const binary = requireRexBinary();
    // WB L2 / BE-M1: a launch holds its lock from its manifest to its record. Read in that order (manifests, lock, record),
    // a launch listed here still holds the lock, is already the record, or ended without publishing one.
    // The launches of a project whose name differs only in letter case are not this project's to review (`owns`).
    const manifests = listLaunchManifests(project).filter((manifest) => owns(manifest) && manifest.launchId !== current);
    const unusable = unusableLaunches(project);
    const found = manifests.length + unusable.length;
    if (found === 0) return 0;
    const unusableLabel = (launchId: string): string => `launch ${launchId} of [${project}]`;
    const lock = launchLockOnce(project);
    const hold = lock();
    if (hold.kind !== "free") {
      for (const label of [...manifests.map((manifest) => orphanLabel(project, manifest)), ...unusable.map(({ launchId }) => unusableLabel(launchId))]) out(`${label}: ${leftForLock(`[${project}]`, hold)}.`);
      return found;
    }
    const record = readStatusRecord(project);
    if ((record?.launchId ?? null) !== current) {
      out(`The record of [${project}] changed during the review; no launch reviewed. Run summon clean ${project} --orphans again.`);
      return 1;
    }
    const listings = sessionListings();
    for (const manifest of manifests) out(reviewOrphan(project, manifest, record, binary, listings, lock));
    for (const launch of unusable) out(leftInPlace(project, launch, `${unusableLabel(launch.launchId)}: ${escapeControlChars(launch.file)} ${launch.problem}`, binary));
    return found;
  },
};

