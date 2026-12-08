// WB M3, SE-L1: the registry read behind recordUnreadable refuses a FIFO or device without opening it.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockedFifoWriter } from "./fixtures/blocked-fifo-writer.js";

const root = vi.hoisted(() => ({ dir: "" }));
vi.mock("./paths.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./paths.js")>();
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const os = await vi.importActual<typeof import("node:os")>("node:os");
  const path = await vi.importActual<typeof import("node:path")>("node:path");
  root.dir = fs.mkdtempSync(path.join(os.tmpdir(), "summon-registry-"));
  return { ...real, CONFIG_DIR: path.join(root.dir, "config"), STATUS_DIR: path.join(root.dir, "status") };
});
/** Every path the code under test opens (a pass-through spy). */
const opened = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return { ...real, openSync: (path: string, ...rest: unknown[]) => { opened.push(String(path)); return (real.openSync as (...args: unknown[]) => number)(path, ...rest); } };
});

const { recordUnreadable } = await import("./status-record.js");

const registry = () => join(root.dir, "config", "projects");
const FALLBACK = "record unreadable; launch reg again to replace it";

beforeEach(() => {
  rmSync(join(root.dir, "config"), { recursive: true, force: true });
  mkdirSync(join(root.dir, "config"), { recursive: true });
  opened.length = 0;
});
afterEach(() => rmSync(join(root.dir, "config"), { recursive: true, force: true }));
afterAll(() => rmSync(root.dir, { recursive: true, force: true }));

describe("registry read for an unreadable record (WB M3, SE-L1)", () => {
  it("reads a regular registry", () => {
    writeFileSync(registry(), "reg=/Users/me/reg\n");
    expect(recordUnreadable("reg")).toBe("record unreadable; run summon '/Users/me/reg' to replace it");
  });

  it("refuses a FIFO without opening it: a writer blocked on it stays blocked, and the fallback comes promptly", async () => {
    const writer = await blockedFifoWriter(registry());
    try {
      const started = Date.now();
      expect(recordUnreadable("reg")).toBe(FALLBACK);
      expect(Date.now() - started).toBeLessThan(1000);
      expect(await writer.stillBlocked()).toBe(true);
      expect(opened).not.toContain(registry());
    } finally {
      writer.stop();
    }
  });

  it("refuses a symlink to a device without opening it", () => {
    symlinkSync("/dev/zero", registry());
    expect(recordUnreadable("reg")).toBe(FALLBACK);
    expect(opened).not.toContain(registry());
  });

  it("refuses a registry larger than 1 MiB without opening it", () => {
    writeFileSync(registry(), `reg=/Users/me/reg\n${"#".repeat(1024 * 1024)}\n`);
    expect(recordUnreadable("reg")).toBe(FALLBACK);
    expect(opened).not.toContain(registry());
  });
});
