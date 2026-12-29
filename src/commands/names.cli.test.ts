import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "../fixtures/cli-builds.js";
import { ghosttySandbox } from "../fixtures/ghostty-sandbox.js";
import type { GhosttySandbox } from "../fixtures/ghostty-sandbox.js";

// reads-ports F1: the printed tables on a real terminal, with running projects whose names differ only at their end.
const NAMES = ["company-frontend-web", "company-frontend-admin"];
let tempRoot = "";
let caseIndex = 0;
let sandbox: GhosttySandbox;

beforeAll(() => { tempRoot = mkdtempSync(join(tmpdir(), "summon-names-cli-")); });
afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));
beforeEach(() => {
  sandbox = ghosttySandbox(join(tempRoot, `case-${caseIndex++}`), cliBuild("unsplit"), NAMES);
  sandbox.config();
  for (const [index, project] of NAMES.entries()) {
    const directory = join(sandbox.root, project);
    const launchId = `00000000-0000-4000-8000-00000000000${index}`;
    const startedAt = new Date().toISOString();
    const launches = join(sandbox.summonDir, "status", `${project}.launches`);
    mkdirSync(launches, { recursive: true });
    const launch = { project, directory, layout: "default", panes: ["editor"], version: 1, launchId, backend: "ghostty", startedAt };
    writeFileSync(join(launches, `${launchId}.json`), JSON.stringify({ ...launch, paneOrder: ["editor"], blockLabels: { editor: "editor" } }));
    writeFileSync(join(launches, `${launchId}.pid`), `${process.pid}\n`);
    writeFileSync(join(launches, `${launchId}.active`), `${launchId}\n`);
    writeFileSync(join(sandbox.summonDir, "status", `${project}.json`), JSON.stringify({ ...launch, pid: process.pid, source: "summon" }));
    writeFileSync(join(directory, "package.json"), JSON.stringify({ scripts: { dev: "vite --port 3000" } }));
  }
});

const lines = async (args: string[], columns: number) => {
  const { stdout } = await sandbox.run(args, { answers: ["0"], columns });
  return stdout.replaceAll("\r\n", "\n").split("\n");
};
const active = (text: string[]) => text.filter((line) => line.includes("active ") && line.includes("company"));

describe.each([["the picker", ["open", "--dry-run"]], ["status --once", ["status", "--once"]]])("%s", (_name, args) => {
  it("prints both names in full at 80 columns, each row on one line", async () => {
    const rows = active(await lines(args, 80));
    expect(rows.map((row) => NAMES.find((name) => row.includes(`${name} `))).sort()).toEqual([...NAMES].sort());
    expect(rows.every((row) => row.length <= 80)).toBe(true);
  });

  it("gives the full name under each row that cuts it at 40 columns", async () => {
    const text = await lines(args, 40);
    const rows = active(text);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.length <= 40), rows.join("\n")).toBe(true);
    // The cut rows can be equal, so each is followed by its own name.
    const below = text.flatMap((line, index) => rows.includes(line) ? [text[index + 1]] : []);
    expect(below.sort()).toEqual(NAMES.map((name) => `      name: ${name}`).sort());
  });
});

it.each([80, 40])("summon ports prints both names in full at %d columns", async (columns) => {
  const text = await lines(["ports"], columns);
  const rows = text.filter((line) => line.startsWith("  3000 "));
  expect(rows.map((row) => NAMES.find((name) => row.includes(`${name} `))).sort()).toEqual([...NAMES].sort());
  expect(text.filter((line) => line.includes("used by"))).toEqual([expect.stringMatching(/ (company-frontend-web|company-frontend-admin), (?!\1)(company-frontend-web|company-frontend-admin)$/)]);
});

describe("names longer than a table expects", () => {
  const LONG = ["platform-services-notification-gateway-eu-west-1", "platform-services-notification-gateway-eu-west-2"];
  let long: GhosttySandbox;
  beforeEach(() => {
    long = ghosttySandbox(join(tempRoot, `long-${caseIndex++}`), cliBuild("unsplit"), LONG);
    long.config();
    for (const project of LONG) writeFileSync(join(long.root, project, "package.json"), JSON.stringify({ scripts: { dev: "vite --port 3000" } }));
  });

  it("summon ports keeps the conflict marker on every row", async () => {
    const { stdout } = await long.run(["ports"]);
    const rows = stdout.split("\n").filter((line) => line.startsWith("  3000 "));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatch(/ ← conflict$/);
  });

  it.each([80, 40])("the title of the picker fits %d columns", async (columns) => {
    const { stdout } = await long.run(["open", "--dry-run"], { answers: ["0"], columns });
    const text = stdout.replaceAll("\r\n", "\n").split("\n");
    const title = text.findIndex((line) => line.includes("select a project"));
    expect(text.slice(title, title + 3).join(" ")).toContain("0 active / 2 total");
    expect(text.slice(title, title + 3).filter((line) => line.length > columns)).toEqual([]);
  });
});
