import { describe, it, expect, vi, beforeEach } from "vitest";

// Moved from launcher.test.ts with focusWorkspace (AR-M2): the same child_process, fs and status mocks.
const mockExecFileSync = vi.fn();
vi.mock("node:child_process", () => ({
  execSync: vi.fn(),
  execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
}));
vi.mock("node:fs", () => ({
  existsSync: vi.fn(() => true),
  readFileSync: vi.fn((path: string) => {
    if (path.endsWith("Ghostty.sdef")) return '<class name="terminal"><property name="id"/><property name="pid"/><property name="tty"/></class>';
    throw new Error("fixture absent");
  }),
}));
// W3-S C: focus reads the record file once (readRecordFile) and resolves that record (resolveRecordStatus). The record
// mock gives the record; the resolve mock returns it as the resolved status, as the old readStatus mock did.
const mockReadStatus = vi.fn();
const mockResolve = vi.fn((_project: string, record: unknown) => record);
vi.mock("./status.js", () => ({
  resolveRecordStatus: (...args: [string, unknown]) => mockResolve(...args),
}));
vi.mock("./status-record.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./status-record.js")>()),
  readRecordFile: (project: string) => {
    const record: unknown = mockReadStatus(project);
    return record ? { kind: "record", record } : { kind: "absent" };
  },
}));

const { focusWorkspace } = await import("./workspace-focus.js");

beforeEach(() => {
  vi.clearAllMocks();
  mockReadStatus.mockReturnValue(null);
  mockExecFileSync.mockImplementation((bin: string) => (bin === "/usr/bin/which" ? "/usr/bin/stub\n" : ""));
});

describe("focusWorkspace", () => {
  const id="00000000-0000-4000-8000-000000000001";
  it.each(["rex", "ghostty", undefined])("refuses a different selected directory for backend %s", (backend) => {
    mockReadStatus.mockReturnValue({ project: "api", backend, state: "active", directory: "/other/api" });
    expect(focusWorkspace("api", undefined, "/selected/api")).toMatchObject({
      kind: "unavailable", reason: expect.stringContaining("/other/api"),
    });
    expect(mockExecFileSync).not.toHaveBeenCalled();
  });
  it("returns focused only for confirmed UUID readback", () => {
    mockReadStatus.mockReturnValue({project:"api",native:{rootTerminalId:id,panes:[{name:"editor",terminalId:id}]}});
    mockExecFileSync.mockReturnValue(JSON.stringify({focused:true,terminalId:id}));
    expect(focusWorkspace("api")).toEqual({kind:"focused",terminalId:id});
    // AR-M3: focus reads with reconciliation (no read options), as every status read did before the reader split.
    expect(mockReadStatus).toHaveBeenCalledWith("api");
    expect(mockResolve.mock.calls).toEqual([["api", { project: "api", native: { rootTerminalId: id, panes: [{ name: "editor", terminalId: id }] } }]]);
  });
  it("returns unavailable when native identity or permission fails", () => {
    expect(focusWorkspace("api").kind).toBe("unavailable");
    mockReadStatus.mockReturnValue({project:"api",native:{rootTerminalId:id,panes:[{name:"editor",terminalId:id}]}});
    mockExecFileSync.mockImplementation(()=>{throw new Error("-1743");});
    expect(focusWorkspace("api")).toMatchObject({kind:"unavailable",code:"permission"});
  });
});
