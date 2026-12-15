import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { discoverRex } from "../backends/rex/cli.js";
import { cliBuild } from "../fixtures/cli-builds.js";

const required = Boolean(process.env.SUMMON_REX_E2E_REQUIRED);
const enabled = required || Boolean(process.env.SUMMON_REX_E2E);

describe("Rex status on a private server", () => {
  it("uses the bundled batch at both entry points without changing focus or leaving clients attached", { timeout: 120_000 }, (ctx) => {
    if (!enabled) return ctx.skip("SUMMON_REX_E2E not set");
    const binary = discoverRex().path;
    if (!binary) {
      if (required) throw new Error("BLOCKED (SUMMON_REX_E2E_REQUIRED): rex CLI not found");
      return ctx.skip("rex CLI not found");
    }
    const result = spawnSync(process.execPath, [
      "scripts/bench-rex-status.mjs", "--case", "smoke", "--rex", binary, "--entry", cliBuild("production"),
    ], { encoding: "utf8", timeout: 100_000 });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("smoke passed");
  });
});
