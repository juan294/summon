import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { cliBuild } from "./fixtures/cli-builds.js";
import { LAUNCH_ID_RE } from "./launch-identity.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

/**
 * Plan D8 / Phase 1 acceptance: `summon . --dry-run` differs from develop (f5f7901) only by
 * the two new header lines and the root pane's typed setup (SE-M2: one sourced setup line instead of the typed
 * exports, bootstrap and trap), whose content the dry run shows after the script as comment lines (WB L5). The fixture was captured
 * from the develop build with the same arguments and a fresh HOME.
 */
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(PROJECT_ROOT, "src", "fixtures", "dry-run-develop-f5f7901.txt");
const FIXTURE_TARGET = "/tmp/summon-dryrun-fixture";

let tempRoot: string;
let cli: string;

beforeAll(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "summon-dryrun-parity-"));
  cli = cliBuild("unsplit");
  mkdirSync(join(tempRoot, "summon-dryrun-fixture"));
  mkdirSync(join(tempRoot, "home"));
});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

interface Normalized { lines: string[]; collapsed: number; headers: string[]; setupPreview: string[] }

/**
 * SE-M2: a tracked root pane used to get typed exports, the bootstrap and the trap; it now gets one line that sources
 * its setup script (pinned in script.test.ts and launch-identity.test.ts). A run of those typed lines, each an
 * `input text` plus its Enter, becomes one <ROOT SETUP> line; a run of exports alone (untracked) stays as it is.
 */
function collapseRootSetup(lines: string[]): { lines: string[]; collapsed: number } {
  const SETUP = /^\s*input text "(export |mkdir -p \\"\$HOME\/\.config\/summon\/status|__summon_cleanup\(\)| \[ -r ')/; // R2 K3: the setup line loads the file only when readable
  const PART = /^\s*input text "( \[ -r '|mkdir -p \\"\$HOME\/\.config\/summon\/status|__summon_cleanup\(\))/;
  const out: string[] = [];
  let collapsed = 0;
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (j + 1 < lines.length && SETUP.test(lines[j]!) && /^\s*send key "enter" to /.test(lines[j + 1]!)) j += 2;
    const run = lines.slice(i, j);
    if (run.some((line) => PART.test(line))) {
      out.push("<ROOT SETUP>");
      collapsed++;
      i = j;
    } else {
      out.push(lines[i]!);
      i++;
    }
  }
  return { lines: out, collapsed };
}

function normalize(text: string, target: string): Normalized {
  const headers: string[] = [];
  const lines: string[] = [];
  const all = text.replaceAll(target, FIXTURE_TARGET).trimEnd().split("\n");
  // WB L5: the setup file's content is the last block of the output, after the script (content pinned in
  // backends/ghostty/backend.test.ts). Everything from its label on is set aside; everything before it is compared.
  const label = all.findIndex((line) => line.startsWith("-- Root pane setup file: "));
  const setupPreview = label < 0 ? [] : all.slice(label);
  for (const raw of label < 0 ? all : all.slice(0, label)) {
    if (raw.startsWith("-- Backend: ") || raw.startsWith("-- Launch: ")) { headers.push(raw); continue; }
    lines.push(raw);
  }
  const { lines: collapsedLines, collapsed } = collapseRootSetup(lines);
  return { lines: collapsedLines, collapsed, headers, setupPreview };
}

it("keeps an explicit new tab for the first project of a group", () => {
  const home = join(tempRoot, "session");
  const config = join(home, ".config", "summon");
  mkdirSync(join(config, "sessions"), { recursive: true });
  for (const name of ["api", "web"]) mkdirSync(join(home, name));
  writeFileSync(join(config, "projects"), ["api", "web"].map(name => name + "=" + join(home, name)).join("\n"));
  writeFileSync(join(config, "sessions", "group"), "api\nweb\n");
  const result = spawnSync(process.execPath, [cli, "session", "group", "--dry-run", "--clean", "--new-tab", "--editor", "vim"], {
    env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 30_000,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.match(/-- Open a new tab/g)).toHaveLength(2);
  expect(result.stdout).not.toContain("close last terminal of targetTab");
});

it.each(["minimal", "reviewtree"])("never closes the caller's panes for a separate tab with layout %s", (layout) => {
  const home = join(tempRoot, layout);
  const layouts = join(home, ".config", "summon", "layouts");
  mkdirSync(layouts, { recursive: true });
  writeFileSync(join(layouts, "reviewtree"), "tree=editor | side\npane.editor=vim\npane.side=top\n");
  const target = join(tempRoot, "summon-dryrun-fixture");
  for (const args of [[], ["--new-tab"]]) {
    const result = spawnSync(process.execPath, [cli, target, "--dry-run", "--clean", "--layout", layout, "--editor", "vim", ...args], {
      env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.includes("summon-newtab-failed")).toBe(args.length > 0);
    expect(result.stdout.includes("close last terminal of targetTab")).toBe(args.length === 0);
    expect(result.stderr.includes("closes only those, by their IDs")).toBe(args.length === 0);
  }
});

describe("dry-run parity with develop (plan D8)", () => {
  it("differs only by the backend/launch header lines and the root pane setup", () => {
    const target = join(tempRoot, "summon-dryrun-fixture");
    const result = spawnSync("node", [cli, target, "--dry-run", "--editor", "nvim", "--sidebar", "lazygit"], {
      encoding: "utf-8",
      env: { ...process.env, HOME: join(tempRoot, "home") },
      timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(0);

    const current = normalize(result.stdout, target);
    const pinned = normalize(readFileSync(FIXTURE, "utf-8"), FIXTURE_TARGET);

    expect(pinned.headers).toEqual([]);
    expect(pinned.collapsed).toBe(1);
    expect(current.collapsed).toBe(1);
    expect(current.headers).toHaveLength(2);
    expect(current.headers[0]).toBe("-- Backend: ghostty");
    expect(current.headers[1]?.slice("-- Launch: ".length)).toMatch(LAUNCH_ID_RE);
    expect(pinned.setupPreview).toEqual([]);
    expect(current.setupPreview[0]).toMatch(/^-- Root pane setup file: /);
    // The preview follows the script's last line and holds only setup lines, each one comment line.
    expect(current.lines.at(-1)).toBe("end tell");
    expect(current.setupPreview.length).toBeGreaterThan(1);
    expect(current.setupPreview.slice(1).every((line) => line.startsWith("--   "))).toBe(true);
    expect(current.setupPreview).toContain("--   export SUMMON_WORKSPACE='1'");
    expect(current.setupPreview.some((line) => line.includes("__summon_cleanup()"))).toBe(true);
    expect(current.lines).toEqual(pinned.lines);
  });
});

describe("Ghostty ignores pane.<name>.background (plan D12)", () => {
  const LAUNCH_ID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

  /** `--dry-run` of a custom tree layout under the Ghostty backend, with `extra` lines appended to the layout file. */
  function ghosttyDryRun(name: string, extra: string[]): string {
    const home = join(tempRoot, `home-${name}`);
    const layouts = join(home, ".config", "summon", "layouts");
    mkdirSync(layouts, { recursive: true });
    writeFileSync(join(layouts, "bgtest"), ["tree=editor | server", "pane.editor=vim", "pane.server=npm run dev", ...extra, ""].join("\n"));
    const target = join(tempRoot, "summon-dryrun-fixture");
    const result = spawnSync("node", [cli, target, "--dry-run", "--layout", "bgtest"], {
      encoding: "utf-8",
      env: { ...process.env, HOME: home, TERM_PROGRAM: "ghostty" },
      timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(0);
    // The root pane's setup line names a file under this run's own HOME (SE-M2).
    return result.stdout.replaceAll(LAUNCH_ID, "<LAUNCH>").replaceAll(home, "<HOME>");
  }

  it("prints the same Ghostty script with the key as without it", () => {
    const without = ghosttyDryRun("plain", []);
    const forced = ghosttyDryRun("true", ["pane.server.background=true"]);
    const refused = ghosttyDryRun("false", ["pane.server.background=false"]);
    expect(without).toContain("-- Backend: ghostty");
    expect(without).toContain("npm run dev");
    expect(forced).toBe(without);
    expect(refused).toBe(without);
  });
});
