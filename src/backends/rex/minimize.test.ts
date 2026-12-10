import { describe, it, expect } from "vitest";
import { LAUNCH_LOCK_STALE_MS } from "../../status-record.js";
import type { RexCli } from "./cli.js";
import { MINIMIZE_WORST_CASE_MS, minimizePanesForLaunch } from "./minimize.js";

describe("the background-pane pass and the launch lock (plan S8)", () => {
  it("allows signal delivery between every Rex call in the launch pass, including recovery reads", async () => {
    const calls: string[] = [];
    const missed: string[] = [];
    let delivered = 0;
    const target = { name: "dev", blockId: "block:0000aaaa-0000-0000-0000-000000000001" };
    const layerId = "layer:0000aaaa-0000-0000-0000-000000000002";
    const cli: RexCli = {
      binary: "/fake/rex",
      server: "fake",
      call(op) {
        if (delivered !== calls.length) missed.push(op);
        calls.push(op);
        setImmediate(() => { delivered++; });
        // A missing float reply and a rejected minimize both need a recovery read.
        if (op === "layer-state") return { ok: false, op, kind: "rejected", outcome: "none", reason: "refused", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
        if (op === "session-view") {
          const layer = { layer_id: layerId, kind: "floating", state: calls.includes("layer-state") ? "minimized" : "normal", blocks: [{ block_id: target.blockId }] };
          return { ok: true, op, stdout: "", json: { windows: [{ layers: [layer] }] } };
        }
        return { ok: true, op, stdout: "" };
      },
    };
    expect(await minimizePanesForLaunch(cli, "session:fake", [target])).toEqual({ minimized: ["dev"], notices: [] });
    expect(calls).toEqual(["api-describe", "block-float", "session-view", "layer-state", "session-view"]);
    expect(missed).toEqual([]);
  });

  it("the pass at its worst, added to the rest of a launch at its worst (about 2 minutes), stays below the lock's stale bound", () => {
    // 7 s check + 10 s read + 30 s budget + one last pane (float 7, read 10, minimize 7, read 10).
    expect(MINIMIZE_WORST_CASE_MS).toBe(81_000);
    expect(MINIMIZE_WORST_CASE_MS + 120_000).toBeLessThan(LAUNCH_LOCK_STALE_MS);
  });
});
