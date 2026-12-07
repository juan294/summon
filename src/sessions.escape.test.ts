import { describe, it, expect, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import { SESSIONS_DIR as TEST_SESSIONS_DIR } from "./paths.js";

// SE-L3 review: the sessions directory comes from HOME, which can hold control characters. A refusal names the file,
// so its path is escaped like the .summon refusal's (trust.ts SummonFileRefusedError).
vi.mock("./paths.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./paths.js")>();
  const { mkdtempSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  return { ...real, SESSIONS_DIR: mkdtempSync(join(tmpdir(), "summon-session-esc-\u001b[31m-")) };
});

import { readSession, sessionPath } from "./sessions.js";
import { escapeControlChars } from "./ui/sanitize.js";

afterAll(() => fs.rmSync(TEST_SESSIONS_DIR, { recursive: true, force: true }));

describe("session refusals escape the file path (SE-L3 review)", () => {
  it("escapes the path in the line refusal", () => {
    fs.writeFileSync(sessionPath("foreign"), "bad line\n");
    expect(() => readSession("foreign")).toThrow(`Session file ${escapeControlChars(sessionPath("foreign"))}, line 1: not a project name`);
    expect(() => readSession("foreign")).not.toThrow("\u001b");
  });

  it("escapes the path in the not-a-regular-file refusal", () => {
    fs.mkdirSync(sessionPath("adir"));
    expect(() => readSession("adir")).toThrow(`Session file ${escapeControlChars(sessionPath("adir"))} is not a regular file`);
    expect(() => readSession("adir")).not.toThrow("\u001b");
  });
});
