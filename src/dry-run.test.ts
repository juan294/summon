import { describe, it, expect, vi } from "vitest";
import { printDryRun } from "./dry-run.js";
import type { BackendLaunchContext, TerminalBackend } from "./backends/port.js";
import type { PlannedLayout } from "./tree.js";

describe("printDryRun", () => {
  it("escapes control and bidi characters in the target directory (SE-M1)", () => {
    // A recorded directory reaches the header through `summon open --dry-run` on a stopped unregistered row.
    const ctx = { targetDir: "/tmp/\x1b]0;pwned\x07dir‮evil", launchId: "00000000-0000-4000-8000-000000000001" } as BackendLaunchContext;
    const backend = { id: "ghostty", dryRun: () => ({ body: "body", notes: [] }) } as unknown as TerminalBackend;
    const layout = { kind: "tree", plan: { leaves: ["editor"] } } as unknown as PlannedLayout;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      printDryRun(layout, { ctx, backend, starshipPreset: undefined });
      const output = String(log.mock.calls[0]?.[0]);
      // eslint-disable-next-line no-control-regex -- the point is to find raw control characters
      expect(output).not.toMatch(/[\x1b\x07‮]/);
      expect(output).toContain("-- Target: /tmp/\\u001b]0;pwned\\u0007dir\\u202eevil\n");
    } finally {
      log.mockRestore();
    }
  });

  it("keeps the layout comment on one line when a pane command holds a newline (WB D5)", () => {
    const ctx = { targetDir: "/tmp/p", launchId: "00000000-0000-4000-8000-000000000001" } as BackendLaunchContext;
    const backend = { id: "ghostty", dryRun: () => ({ body: "body", notes: [] }) } as unknown as TerminalBackend;
    const layout = {
      kind: "traditional",
      plan: { leftColumnCount: 1, rightColumnEditorCount: 0, editor: "vim\rx", sidebarCommand: "less\nrm -rf x", hasShell: true },
    } as unknown as PlannedLayout;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      printDryRun(layout, { ctx, backend, starshipPreset: undefined });
      const lines = String(log.mock.calls[0]?.[0]).split("\n");
      // Every header line before the body stays an AppleScript comment.
      const header = lines.slice(0, lines.indexOf("body"));
      expect(header.every((line) => line.startsWith("-- "))).toBe(true);
      expect(header).toContain("-- Layout: 1 editor pane, editor=vim\\u000dx, sidebar=less\\u000arm -rf x, shell=true");
    } finally {
      log.mockRestore();
    }
  });

  it("prints a plain directory unchanged", () => {
    const ctx = { targetDir: "/tmp/café 日本", launchId: "00000000-0000-4000-8000-000000000001" } as BackendLaunchContext;
    const backend = { id: "ghostty", dryRun: () => ({ body: "body", notes: [] }) } as unknown as TerminalBackend;
    const layout = { kind: "tree", plan: { leaves: ["editor"] } } as unknown as PlannedLayout;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      printDryRun(layout, { ctx, backend, starshipPreset: undefined });
      expect(String(log.mock.calls[0]?.[0])).toContain("-- Target: /tmp/café 日本\n");
    } finally {
      log.mockRestore();
    }
  });
});
