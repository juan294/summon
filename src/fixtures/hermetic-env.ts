/**
 * QA-M1: which inherited variables the Vitest setup file (hermetic-env.setup.ts) deletes before each test file. The shell that runs
 * `pnpm test` may be a Summon pane inside Rex, which exports its live session (REX_SERVER,
 * REX_BLOCK, REX_SESSION, REX_BIN_DIR, SUMMON_WORKSPACE, ...). Subprocess suites spread
 * process.env, so without this a generated pane script could query the developer's real Rex
 * server. The variables are deleted, never set to "": discovery treats empty and absent
 * differently. Tests that need one set it with vi.stubEnv or an explicit child env.
 */

/** Test-control switches read by the gated E2E and release suites; kept. */
const TEST_CONTROL = /^SUMMON_(E2E|REX_E2E|NATIVE_|PROBE_DIST$|RELEASE_RUN_ID$)/;

export function isHostSessionKey(key: string): boolean {
  if (key.startsWith("REX_")) return true;
  return key.startsWith("SUMMON_") && !TEST_CONTROL.test(key);
}

