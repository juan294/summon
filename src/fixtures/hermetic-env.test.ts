import { describe, expect, it } from "vitest";
import { isHostSessionKey } from "./hermetic-env.js";

// QA-M1: the suite never inherits the developer's Rex or Summon session (the shell running
// `pnpm test` may be a Summon pane inside Rex). Test-control switches survive.
describe("hermetic test environment", () => {
  it("removes the host's Rex and Summon session variables before every file", () => {
    const leaked = Object.keys(process.env).filter(isHostSessionKey);
    expect(leaked).toEqual([]);
  });

  it("classifies session variables and keeps the test-control switches", () => {
    for (const key of ["REX_SERVER", "REX_BLOCK", "REX_SESSION", "REX_BIN_DIR", "SUMMON_WORKSPACE", "SUMMON_LAUNCH_ID", "SUMMON_TAB_TITLE"]) {
      expect(isHostSessionKey(key)).toBe(true);
    }
    for (const key of ["SUMMON_E2E", "SUMMON_REX_E2E", "SUMMON_REX_E2E_REQUIRED", "SUMMON_NATIVE_E2E", "SUMMON_NATIVE_VISIBILITY_ONLY", "SUMMON_PROBE_DIST", "SUMMON_RELEASE_RUN_ID", "TERM_PROGRAM", "HOME", "PATH"]) {
      expect(isHostSessionKey(key)).toBe(false);
    }
  });
});
