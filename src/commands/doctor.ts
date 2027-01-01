import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { probeGhostty, type GhosttyConfigKey } from "../backends/ghostty/probe.js";
import { homedir } from "node:os";
import { configProblems, listConfig } from "../config.js";
import {
  probeAccessibility,
  resolveCommand,
  GHOSTTY_PATHS,
  ACCESSIBILITY_REQUIRED_MSG,
  ACCESSIBILITY_SETTINGS_PATH,
  ACCESSIBILITY_ENABLE_HINT,
  assertDirectoryPlace,
  getErrorMessage,
} from "../utils.js";
import { commandExecutable } from "../command-spec.js";
import { green, red, yellow, bold, dim } from "../ui/ansi.js";
import { sym } from "../ui/symbols.js";
import { CONFIG_DIR, STATUS_DIR, TRUST_FILE } from "../paths.js";
import { trustedProjectCount } from "../trust.js";
import { describeLock, inspectLock, lockPermissionFix, recoverStaleLock, type LockState } from "../file-lock.js";
import { GHOSTTY_ONLY_CONFIG_KEYS, resolveBackendForLaunch } from "../backend.js";
import { lockStaleBound, statusProblems } from "../status-record.js";
import { discoverRex, printRexChecks } from "../backends/rex/doctor.js";
import { escapeControlChars } from "../ui/sanitize.js";
import { detectAllPorts, heldLine, liveNoteLines, claimNoteLines } from "../ports.js";
import type { PortsReport } from "../ports.js";
import type { CommandContext } from "./types.js";

const PASS = green(`${sym.ok} PASS`);
const FAIL = red(`${sym.fail} FAIL`);

/** UX-H1: Ghostty-only preferences a Rex launch ignores silently when they come from config; doctor names them once. */
function rexIgnoredConfigKeys(config: Map<string, string>): string[] {
  return GHOSTTY_ONLY_CONFIG_KEYS.filter((key) => {
    const value = config.get(key);
    return key === "font-size" ? value !== undefined && value !== "" : value === "true";
  });
}

/** O2: the fix a launch prints for a lock it cannot read. */
function printLockPermissionFix(error: unknown): void {
  const fix = lockPermissionFix((error as NodeJS.ErrnoException).code);
  if (fix) console.log(`    ${fix}`);
}

export interface LivePortsCheck {
  /** Whether the check counts toward "N/M checks passed": only when some live ports were read. */
  counted: boolean;
  issues: number;
  lines: Array<{ level: "PASS" | "FAIL" | "INFO"; text: string }>;
}

/**
 * The live half of the port check (owner decision D2): a running workspace holding a port that another project
 * claims fails; a read that did not complete is INFO, never a failure, since a missing data source is not a problem
 * with the projects.
 */
export function livePortsCheck(report: PortsReport): LivePortsCheck {
  if (report.liveWorkspaces === 0 && report.notes.length === 0) return { counted: false, issues: 0, lines: [{ level: "INFO", text: "No running Rex workspace; live ports not checked" }] };
  const notes = liveNoteLines(report.notes).map((text) => ({ level: "INFO" as const, text }));
  if (report.readWorkspaces === 0) return { counted: false, issues: 0, lines: notes };
  if (report.held.length > 0) return { counted: true, issues: report.held.length, lines: [...report.held.map((held) => ({ level: "FAIL" as const, text: heldLine(held) })), ...notes] };
  const read = `${report.live.length} live port${report.live.length === 1 ? "" : "s"} read`;
  if (report.claimNotes?.length || notes.length) {
    return { counted: false, issues: 0, lines: [{ level: "INFO", text: `Held port check incomplete (${read})` }, ...notes] };
  }
  return { counted: true, issues: 0, lines: [{ level: "PASS", text: `No running workspace holds a port another project claims (${read})` }] };
}

/** The locks Summon takes, per directory: config, projects and the trust database; a status record, a Rex launch and the Ghostty launch script. Another name is not Summon's. */
const LOCK_PLACES: ReadonlyArray<readonly [string, RegExp]> = [
  [CONFIG_DIR, /^(?:config|projects|trust\.json)\.lock$/],
  [STATUS_DIR, /.\.(?:json|launch)\.lock$/],
];

export async function handleDoctorCommand({
  values,
}: CommandContext): Promise<void> {
  const {
    existsSync,
    readFileSync,
    copyFileSync,
    appendFileSync,
    accessSync,
    constants,
    lstatSync,
    readdirSync,
  } = await import("node:fs");

  const fixFlag = values.fix;
  const verboseFlag = values.verbose;

  // Track pass/fail counts for summary (UX-M4, UX-M5, UX-M9)
  let totalIssues = 0;
  let autoFixable = 0;
  let totalChecks = 0;
  let passedChecks = 0;

  // Read once: listConfig warns about unknown keys on every read. The first read stays where it was (Rex section or command checks).
  let configRead: Map<string, string> | undefined;
  const userConfig = (): Map<string, string> => {
    if (configRead) return configRead;
    try {
      return (configRead = listConfig());
    } catch (error) {
      // The rest of the report does not need it: the checks of locks and ports still run.
      record(false);
      console.log(`  ${FAIL}  Could not read the configuration: ${escapeControlChars(getErrorMessage(error))}`);
      return (configRead = new Map());
    }
  };

  let allGood = true;
  const record = (ok: boolean): void => {
    totalChecks++;
    if (ok) passedChecks++;
    else {
      allGood = false;
      totalIssues++;
    }
  };

  // Plan P15: with Rex installed and Ghostty absent, the Ghostty checks are not applicable
  // and are not counted as failures.
  const ghosttyConfigPath = join(homedir(), ".config", "ghostty", "config");
  let diagnostics = probeGhostty();
  const rexDiscovery = discoverRex();
  const detection = resolveBackendForLaunch({ discoverRex: () => rexDiscovery });
  const ghosttyApplicable = !!diagnostics.app || rexDiscovery.path === null;

  // UX-L3 (#731): the report is doctor's output, so it goes to stdout: `summon doctor > report.txt`
  // and `summon doctor | pbcopy` capture it, and colors follow stdout. The exit code carries the result.
  console.log("Checking Ghostty configuration...\n");
  if (!ghosttyApplicable) {
    console.log("  - not applicable (Rex detected, Ghostty not installed)");
    console.log();
  }
  if (ghosttyApplicable) {
  record(!!diagnostics.app && !!diagnostics.version);
  if (!diagnostics.app)
    console.log(
      `  ${FAIL}  Ghostty.app not found. Install Ghostty 1.3.1+ (1.4.0 recommended) from https://ghostty.org`,
    );
  else if (!diagnostics.version)
    console.log(
      "  UNAVAILABLE  Ghostty version probe failed; retry summon doctor.",
    );
  else {
    const version = diagnostics.version;
    console.log(
      `  ${version.recommended ? PASS : "WARN"}  Ghostty ${version.text} — 1.4.0 recommended security baseline`,
    );
    if (!version.recommended)
      console.log(
        version.stable
          ? "    Upgrade Ghostty for the recommended security fixes; existing launches remain supported."
          : "    Prerelease: unverified security baseline; use a stable release for security assurance.",
      );
  }
  for (const [name, result] of Object.entries(diagnostics.capabilities)) {
    console.log(`    ${name}: ${result.state} — ${result.reason}`);
    if (name !== "effectiveConfig") record(result.state !== "unavailable");
  }

  const checks: Array<{
    name: string;
    key: GhosttyConfigKey;
    recommended: string;
    deficient: string;
  }> = [
    {
      name: "Command Notifications",
      key: "notify-on-command-finish",
      recommended: "unfocused",
      deficient: "never",
    },
    {
      name: "Shell Integration",
      key: "shell-integration",
      recommended: "detect",
      deficient: "none",
    },
  ];
  // Read the existing target only. Explicit preferences and includes are never rewritten.
  if (!existsSync(ghosttyConfigPath))
    console.log(
      "  - No Ghostty config file found at ~/.config/ghostty/config; effective defaults still apply.",
    );
  let content: string | null = null;
  try {
    content = readFileSync(ghosttyConfigPath, "utf-8");
  } catch {
    /* missing/unreadable target */
  }
  const eligible = checks.filter(
    (check) =>
      diagnostics.capabilities.effectiveConfig.state === "supported" &&
      diagnostics.config[check.key] === check.deficient &&
      content !== null &&
      !new RegExp(`^\\s*${check.key}\\s*=`, "m").test(content),
  );
  let safeOrigin = false;
  if (eligible.length && content !== null) {
    try {
      const alternatives = [
        join(homedir(), ".config/ghostty/config.ghostty"),
        join(
          homedir(),
          "Library/Application Support/com.mitchellh.ghostty/config",
        ),
        join(
          homedir(),
          "Library/Application Support/com.mitchellh.ghostty/config.ghostty",
        ),
      ];
      const xdg = process.env["XDG_CONFIG_HOME"];
      accessSync(ghosttyConfigPath, constants.W_OK);
      safeOrigin =
        lstatSync(ghosttyConfigPath).isFile() &&
        !/^\s*config-file\s*=/m.test(content) &&
        !alternatives.some((path) => existsSync(path)) &&
        (!xdg || xdg === join(homedir(), ".config"));
      if (safeOrigin && fixFlag) {
        // An application launched with config flags may override the ordinary source.
        // Treat inaccessible process evidence as ambiguous, never as permission to write.
        const commands = execFileSync("/bin/ps", ["-axo", "command="], {
          encoding: "utf-8",
          timeout: 2000,
          maxBuffer: 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"],
        });
        safeOrigin = !commands
          .split("\n")
          .some(
            (line) =>
              /Ghostty\.app\/Contents\/MacOS\/ghostty/.test(line) &&
              /(?:^|\s)--/.test(line),
          );
      }
    } catch {
      safeOrigin = false;
    }
  }
  if (fixFlag && eligible.length && safeOrigin) {
    try {
      const backup = `${ghosttyConfigPath}.bak.${new Date().toISOString().replace(/[:.]/g, "-")}`;
      copyFileSync(ghosttyConfigPath, backup);
      appendFileSync(
        ghosttyConfigPath,
        "\n# Added by summon doctor --fix\n" +
          eligible
            .map((check) => `${check.key} = ${check.recommended}`)
            .join("\n") +
          "\n",
      );
      console.log(`  Backed up ${ghosttyConfigPath} → ${backup}`);
      console.log(
        `  Added ${eligible.length} setting(s); reload Ghostty configuration.`,
      );
      const refreshed = probeGhostty(diagnostics.app);
      // Requery configuration without erasing an earlier failed version check.
      diagnostics = {
        ...diagnostics,
        config: refreshed.config,
        capabilities: refreshed.capabilities,
      };
    } catch {
      console.log(
        "  UNAVAILABLE  Could not back up/write configuration; edit and reload it manually, then retry summon doctor.",
      );
    }
  }

  for (const check of checks) {
    const value = diagnostics.config[check.key];
    const ok = value !== null && value !== check.deficient;
    record(ok);
    if (ok)
      console.log(
        `  ${PASS}  ${check.name} (${check.key}=${value}) is configured`,
      );
    else {
      if (safeOrigin && eligible.includes(check)) autoFixable++;
      console.log(
        `  ${value === null ? "UNAVAILABLE" : FAIL}  ${check.name} (${check.key}=${value ?? "unknown"})`,
      );
      console.log(
        `    Review effective configuration; edit ${check.key} = ${check.recommended} if desired and reload Ghostty. Retry summon doctor.`,
      );
      if (value !== null && (!safeOrigin || !eligible.includes(check)))
        console.log(
          "    Explicit preferences or ambiguous configuration sources are preserved; edit and reload manually.",
        );
    }
  }
  const securityKeys: GhosttyConfigKey[] = [
    "scrollback-compression",
    "link-osc8",
    "clipboard-read",
    "clipboard-write",
    "vt-window-resize-allowed",
    "vt-xt-checksum-report",
  ];
  for (const key of securityKeys)
    console.log(
      `    ${key}=${diagnostics.config[key] ?? "UNAVAILABLE"} (advisory; unchanged)`,
    );
  const effectiveAvailable =
    diagnostics.capabilities.effectiveConfig.state === "supported";
  record(effectiveAvailable);
  if (!effectiveAvailable)
    console.log(
      "  UNAVAILABLE  Effective configuration is incomplete; fix Ghostty configuration/probe access and retry summon doctor. No speculative fixes.",
    );
  console.log();
  console.log("Checking permissions...\n");

  const access = probeAccessibility();
  if (access === "unknown") {
    // PE-L3: System Events did not answer in time; that is neither a pass nor a failure.
    console.log("  INFO  Accessibility permission could not be checked (System Events did not answer); a launch will report it if it is missing");
  } else if (access === "granted") {
    totalChecks++;
    passedChecks++;
    console.log(`  ${PASS}  Accessibility permission is granted`);
  } else {
    totalChecks++;
    allGood = false;
    totalIssues++;
    console.log(`  ${FAIL}  Accessibility permission is required`);
    console.log(`    ${ACCESSIBILITY_REQUIRED_MSG}`);
    console.log(`    ${ACCESSIBILITY_SETTINGS_PATH}`);
    console.log(`    ${ACCESSIBILITY_ENABLE_HINT}`);
    console.log();
  }
  } // ghosttyApplicable

  console.log();
  console.log("Checking Rex...\n");
  printRexChecks({ discovery: rexDiscovery, detection, verbose: !!verboseFlag, record, ignoredConfigKeys: () => rexIgnoredConfigKeys(userConfig()), pass: PASS, fail: FAIL });

  const commandChecks: Array<{ key: string; cmd: string }> = [];
  const editorCmd = userConfig().get("editor");
  const sidebarCmd = userConfig().get("sidebar");
  if (editorCmd) commandChecks.push({ key: "editor", cmd: editorCmd });
  if (sidebarCmd) commandChecks.push({ key: "sidebar", cmd: sidebarCmd });

  if (commandChecks.length > 0) {
    console.log();
    console.log("Checking configured commands...\n");

    for (const { key, cmd } of commandChecks) {
      const binary = commandExecutable(cmd);
      const found = binary ? resolveCommand(binary) : null;
      totalChecks++;
      if (found) {
        passedChecks++;
        console.log(
          `  ${PASS}  ${key} command "${binary}" found at ${found}`,
        );
      } else {
        allGood = false;
        totalIssues++;
        console.log(
          `  ${FAIL}  ${key} command "${binary ?? cmd}" not found in PATH`,
        );
        console.log(
          `    Install "${binary ?? cmd}" or change with: summon set ${key} <command>`,
        );
        console.log();
      }
    }
  }

  // BE-L2, QA-L1: a lock whose owner is gone or unrecognized makes every config and status write
  // time out. Read-only by default; --fix applies the same recovery rule as the lock itself.
  console.log();
  console.log("Checking lock files...\n");
  let lockFindings = 0;
  let statusDirNamed = false;
  const lockDirs = LOCK_PLACES.flatMap(([dir, isLock]) => {
    try {
      assertDirectoryPlace(dir, dir === STATUS_DIR ? "its status records" : "its files");
      // Whatever has the name of a lock Summon takes blocks the writes that need it, also when it is no directory.
      return readdirSync(dir).filter((name) => isLock.test(name)).map((name) => join(dir, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        lockFindings++;
        statusDirNamed ||= dir === STATUS_DIR;
        record(false);
        // A config or status directory holds every record: its fix never says to remove it.
        const { code } = error as NodeJS.ErrnoException;
        const denied = lockPermissionFix(code) !== undefined;
        console.log(`  ${FAIL}  Could not inspect lock directory ${escapeControlChars(dir)}: ${denied ? `permission denied (${code})` : escapeControlChars(getErrorMessage(error))}`);
        if (denied) console.log("    Fix its permissions, then retry.");
      }
      return [];
    }
  });
  for (const lock of lockDirs) {
    const shown = escapeControlChars(lock);
    let state: LockState;
    let removed: boolean;
    try {
      // BE-L1: a Rex launch lock has its own, longer bound; a slow live launch is not a finding.
      const staleMs = lockStaleBound(lock);
      ({ state, removed } = fixFlag ? recoverStaleLock(lock, staleMs) : { state: inspectLock(lock, staleMs), removed: false });
    } catch (error) {
      lockFindings++;
      record(false);
      console.log(`  ${FAIL}  Could not ${fixFlag ? "recover" : "inspect"} lock ${shown}: ${escapeControlChars(getErrorMessage(error))}`);
      printLockPermissionFix(error);
      continue;
    }
    if (state.kind === "absent" || state.kind === "live") continue;
    lockFindings++;
    const why = escapeControlChars(describeLock(state));
    if (state.kind === "unrecognized") {
      record(false);
      console.log(`  ${FAIL}  Unrecognized lock ${shown} (${why})`);
      console.log("    Make sure no summon process is running, then remove it by hand.");
      continue;
    }
    record(removed);
    if (removed) {
      console.log(`  ${PASS}  Removed stale lock ${shown} (${why})`);
    } else if (fixFlag) {
      console.log(`  ${FAIL}  Could not remove stale lock ${shown} (${why}); it is not empty. Retry summon doctor --fix.`);
    } else {
      autoFixable++;
      console.log(`  ${FAIL}  Stale lock ${shown} (${why})`);
    }
  }
  if (lockFindings === 0) {
    record(true);
    console.log(`  ${PASS}  No stale lock files`);
  }

  // What makes writes of the configuration fail, and every launch of a project refuse because its status could not be saved.
  const problems = [...configProblems(), ...(statusDirNamed ? [] : statusProblems(detection.ok && detection.backend === "rex"))];
  // Without a problem of its own, the section would be empty when the lock check already named the status directory.
  if (problems.length > 0 || !statusDirNamed) {
    console.log();
    console.log("Checking state files...\n");
  }
  for (const problem of problems) {
    record(false);
    console.log(`  ${FAIL}  ${escapeControlChars(problem)}`);
  }
  if (problems.length === 0 && !statusDirNamed) {
    record(true);
    console.log(`  ${PASS}  State files can be written`);
  }

  console.log();
  console.log("Checking port conflicts...\n");
  const ports = await detectAllPorts().catch((error: unknown) => {
    record(false);
    console.log(`  ${FAIL}  Could not check port conflicts: ${escapeControlChars(getErrorMessage(error))}`);
  });
  if (ports) {
    const { conflicts, claimNotes } = ports;
    for (const line of claimNoteLines(claimNotes)) console.log(`  INFO  ${line}`);
    if (conflicts.size === 0 && claimNotes?.length) {
      console.log("  INFO  Port claim check incomplete");
    } else if (conflicts.size === 0) {
      totalChecks++;
      passedChecks++;
      console.log(
        `  ${PASS}  No port conflicts (${ports.projectCount} projects checked)`,
      );
    } else {
      totalChecks++;
      allGood = false;
      for (const [port, projects] of conflicts) {
        totalIssues++;
        console.log(
          `  ${FAIL}  Port conflict: port ${port} used by ${projects.join(", ")}`,
        );
      }
    }

    console.log();
    console.log("Checking live ports...\n");
    const live = livePortsCheck(ports);
    if (live.counted) {
      totalChecks++;
      if (live.issues === 0) passedChecks++;
      else allGood = false;
      totalIssues += live.issues;
    }
    for (const line of live.lines) console.log(`  ${line.level === "PASS" ? PASS : line.level === "FAIL" ? FAIL : "INFO"}  ${line.text}`);
  }

  console.log();

  // Pass/fail summary (UX-M4, UX-M9)
  if (totalIssues === 0) {
    const summary = `${passedChecks}/${totalChecks} checks passed.`;
    console.log(ports && (ports.claimNotes?.length || ports.notes.length)
      ? `${summary} Port checks incomplete.`
      : green(`${sym.ok} ${summary}`));
  } else {
    const failedChecks = totalChecks - passedChecks;
    const fixablePart =
      autoFixable > 0 ? ` (${autoFixable} auto-fixable with --fix)` : "";
    console.log(
      yellow(
        bold(
          `${passedChecks}/${totalChecks} checks passed — ${failedChecks} failed${fixablePart}.`,
        ),
      ),
    );
    console.log(
      `  Run 'summon doctor --fix' to apply fixes, or 'summon setup' to reconfigure.`,
    );
  }

  // Verbose diagnostic section (#504 DO-S1)
  // Gives users full diagnostic context without needing SUMMON_DEBUG=1.
  if (verboseFlag) {
    console.log();
    console.log(bold("Diagnostic info:"));
    console.log();

    // Summon version
    console.log(`  Summon version:  ${__VERSION__}`);

    // Node.js version
    console.log(`  Node.js version: ${process.version}`);

    // Config directory
    console.log(`  Config dir:      ${CONFIG_DIR}`);

    // Ghostty paths and accessibility
    const ghosttyFound = GHOSTTY_PATHS.find((p) => existsSync(p));
    if (ghosttyFound) {
      console.log(`  Ghostty path:    ${ghosttyFound} ${dim("(found)")}`);
    } else {
      console.log(
        `  Ghostty path:    ${GHOSTTY_PATHS.join(", ")} ${dim("(not found)")}`,
      );
    }

    // Trust DB: the count of what the trust check itself reads (a database it cannot read counts 0, with its warning).
    const trustedCount = trustedProjectCount();
    console.log(`  Trust DB:        ${TRUST_FILE}`);
    console.log(
      `  Trusted projects: ${trustedCount} project${trustedCount === 1 ? "" : "s"}`,
    );
    console.log();
  }

  if (!allGood) {
    console.log("Exit code 2: issues were found. See above for details.");
    process.exit(2);
  }
}
