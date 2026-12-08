import { describe, expect, it } from "vitest";
import { PORTS_TIMED_OUT, summarizePortReplies } from "./ports-reply.js";
import type { PaneReply } from "./ports-reply.js";

// R2 K6: the ports/inspect note when panes share a name (two unrecorded blocks without a label, or two with the same
// label). Panes are identified by name only in `summon ports` and `inspect` output, so a shared name is given once,
// with the number of panes that carry it, and the counts agree with what is listed.
const answered: PaneReply = { pane: "editor", parsed: { status: "ok", ports: [] } };
const unsupported = (pane: string): PaneReply => ({ pane, parsed: { status: "unsupported", ports: [] } });

describe("summarizePortReplies with panes that share a name (R2 K6)", () => {
  it("names a shared name once with its pane count, alone or among other names", () => {
    expect(summarizePortReplies([answered, unsupported("unrecorded pane"), { pane: "unrecorded pane", noMethod: true }]).reason)
      .toBe("2 panes named unrecorded pane do not support live ports");
    expect(summarizePortReplies([answered, unsupported("logs"), unsupported("shell"), unsupported("shell")]).reason)
      .toBe("3 panes do not support live ports (logs, 2 panes named shell)");
    expect(summarizePortReplies([answered, { pane: "shell", failed: PORTS_TIMED_OUT }, { pane: "shell", failed: PORTS_TIMED_OUT }]).reason)
      .toBe("2 panes named shell did not answer in time");
  });

  it("counts every pane of a shared name that did not answer, and names it once with each distinct reason", () => {
    expect(summarizePortReplies([answered, { pane: "shell", failed: "boom" }, { pane: "shell", failed: "boom" }]).reason)
      .toBe("2 panes named shell did not answer (boom)");
    expect(summarizePortReplies([answered, { pane: "shell", failed: "boom" }, { pane: "shell", failed: "bang" }]).reason)
      .toBe("2 panes named shell did not answer (boom; bang)");
  });

  it("keeps the wording of distinct names unchanged", () => {
    expect(summarizePortReplies([answered, unsupported("editor-2"), unsupported("server")]).reason).toBe("2 panes do not support live ports (editor-2, server)");
    expect(summarizePortReplies([answered, unsupported("server")]).reason).toBe("pane server does not support live ports");
    expect(summarizePortReplies([answered, { pane: "shell", failed: "boom" }, { pane: "logs", failed: "bang" }]).reason)
      .toBe("pane shell did not answer (boom); pane logs did not answer (bang)");
  });
});
