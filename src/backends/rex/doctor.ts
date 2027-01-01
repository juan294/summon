/**
 * The Rex section of `summon doctor` (AR-M1, moved from commands/doctor.ts): the CLI, its version, the server and
 * the connected apps. The server counts as a check only when this shell launches in Rex; otherwise it is informational.
 */
import type { Detection, RexDiscovery } from "../../backend-detect.js";
import { escapeControlChars } from "../../ui/sanitize.js";
import { createRexCli, defaultRexServer, whoamiOf } from "./cli.js";
import type { RexCli, WhoamiProbe } from "./cli.js";
import { asRecord, nonnegativeInteger, parseInstanceId } from "./types.js";
import { listAppClients } from "./app.js";

/** Where the `rex` CLI is (doctor shares the one lookup with backend detection); commands/doctor.ts reaches Rex only through this module. */
export { discoverRex } from "./cli.js";

export interface RexDoctorInput {
  discovery: RexDiscovery;
  detection: Detection;
  verbose: boolean;
  /** Counts one check (doctor's summary). */
  record: (ok: boolean) => void;
  /** The Ghostty-only keys of the user's config; read only when the Rex CLI is found. */
  ignoredConfigKeys: () => string[];
  pass: string;
  fail: string;
}

/** A point-in-time sample is informational. Only the existing version and reachability checks affect the summary. */
function serverDiagnostics(cli: RexCli, who: Extract<WhoamiProbe, { answers: true }>): string {
  if (who.apiRevision !== undefined && who.apiRevision < 75) return "Rex server diagnostics require API revision 75 or later";
  const reply = cli.call("server-diagnostics", ["api", "call", "server.diagnostics", "-"], { input: "{}", timeoutMs: 1000, graceMs: 0 });
  const unavailable = "Rex server diagnostics unavailable";
  const sample = reply.ok ? asRecord(reply.json) : undefined;
  const counts = asRecord(sample?.counts);
  if (!sample || !counts) return unavailable;
  if (who.instanceId !== undefined && parseInstanceId(sample.instance_id) !== who.instanceId) return unavailable;

  const fields: string[] = [];
  const stats = asRecord(sample.process);
  const bytes = stats?.memory_kind === "phys_footprint" ? nonnegativeInteger(stats.memory_bytes) : undefined;
  if (bytes !== undefined) fields.push(`${(bytes / 1_048_576).toFixed(2)} MiB physical footprint`);
  const addCount = (value: unknown, unit: string) => {
    const count = nonnegativeInteger(value);
    if (count !== undefined) fields.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
  };
  addCount(stats?.threads, "thread");
  addCount(stats?.open_files, "open file");
  addCount(counts.sessions, "session");
  return fields.length ? `Rex server uses ${fields.join(", ")}` : unavailable;
}

export function printRexChecks({ discovery, detection, verbose, record, ignoredConfigKeys, pass: PASS, fail: FAIL }: RexDoctorInput): void {
  if (discovery.path === null) {
    console.log(`  - Rex CLI not found (searched ${discovery.searched.join(", ")}); not applicable`);
    return;
  }
  const rexContext = detection.ok && detection.backend === "rex" ? detection : null;
  const server = rexContext?.server ?? defaultRexServer();
  const cli = createRexCli(discovery.path, server);
  console.log(`  ${PASS}  Rex CLI found at ${discovery.path}`);
  const version = cli.call("version", ["version"]);
  const versionLines = version.ok ? version.stdout.split("\n").map(escapeControlChars) : [];
  record(version.ok);
  console.log(version.ok
    ? `  ${PASS}  ${versionLines[0] ?? ""} (${versionLines.find((line) => line.startsWith("api:")) ?? "api revision unknown"})`
    : `  ${FAIL}  rex version failed: ${version.reason}`);
  const who = whoamiOf(cli);
  // The server is required only when Rex is the backend of this shell; otherwise it is informational.
  record(rexContext ? who.answers : true);
  if (who.answers) console.log(`  ${PASS}  Rex server reachable at ${server} (host ${who.hostId})`);
  else console.log(`  ${rexContext ? FAIL : "INFO"}  Rex server not reachable at ${server} (${who.reason}); open the Rex app to start it`);
  if (who.answers) {
    const clients = listAppClients(cli, { includeLost: true });
    if (!clients.ok) {
      console.log(`  INFO  app clients unavailable (${clients.reason})`);
    } else if (clients.clients.length === 0) {
      console.log("  INFO  no Rex app connected; open Rex to show workspaces");
    } else {
      for (const client of clients.clients) {
        console.log(`    app client ${client.clientId} ${client.label ? `(${client.label}) ` : ""}${client.connectionState}`);
      }
    }
    if (verbose) console.log(`  INFO  ${serverDiagnostics(cli, who)}`);
  }
  console.log(detection.ok
    ? `  INFO  this shell launches in ${detection.backend} (placement ${detection.placement}${detection.backend === "rex" ? `, server ${detection.server}` : ""})`
    : `  INFO  this shell cannot launch: ${detection.reason}`);
  const ignored = ignoredConfigKeys();
  if (ignored.length > 0) console.log(`  INFO  Rex ignores these Ghostty settings from your config: ${ignored.join(", ")}`);
}
