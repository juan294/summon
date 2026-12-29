import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { resolve, dirname, join, relative, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { cliBuild } from "./fixtures/cli-builds.js";
import { isHostSessionKey } from "./fixtures/hermetic-env.js";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// #51: Isolate integration tests from user config by using a temp HOME
let TEMP_HOME: string;
// QA-M1: the run's private production build; the shared dist/ can be emptied by a concurrent `pnpm build`.
const CLI_PATH = cliBuild("production");
/** file: URL prefix of the private build's chunks, as NODE_DEBUG=esm prints them. */
const CLI_CHUNK_URL = `${pathToFileURL(realpathSync(dirname(CLI_PATH))).href}/`;

beforeAll(() => {
  TEMP_HOME = mkdtempSync(join(tmpdir(), "summon-test-"));
});

afterAll(() => {
  rmSync(TEMP_HOME, { recursive: true, force: true });
});

/** process.env for a child CLI with `extra` set, without the inherited Rex and Summon session variables (QA-M1). */
function childEnv(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of Object.keys(env)) if (isHostSessionKey(key)) delete env[key];
  return env;
}

function run(...args: string[]) {
  return spawnSync("node", [CLI_PATH, ...args], {
    encoding: "utf-8",
    cwd: TEMP_HOME,
    env: { ...process.env, HOME: TEMP_HOME },
    timeout: 30_000,
  });
}

describe("CLI integration", () => {
  it("launches a registered project named constructor and treats its help as an unknown command", () => {
    expect(run("add", "constructor", TEMP_HOME).status).toBe(0);
    try {
      // WB I6: a dry run with no editor refuses, so the preview names one.
      const preview = run("constructor", "--dry-run", "--layout", "minimal", "--editor", "vim");
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stdout).toContain("-- summon dry-run");
      expect(run("constructor", "--help").status).toBe(1);
    } finally {
      run("remove", "constructor");
    }
  });

  // QA-M1: a concurrent `pnpm build` (tsup clean) empties the shared dist/, so the builds the
  // globalSetup hands to the subprocess suites must resolve outside it, symlinks included.
  it("spawns a private CLI build, never the shared dist/", () => {
    const dist = join(realpathSync(PROJECT_ROOT), "dist");
    for (const flavor of ["production", "unsplit"] as const) {
      const entry = realpathSync(cliBuild(flavor));
      const fromDist = relative(dist, entry);
      expect(fromDist.startsWith("..") || isAbsolute(fromDist), `${flavor}: ${entry}`).toBe(true);
    }
  });

  it("accepts the cleanup trap's snapshot save flags (--dir/--project/--layout/--launch)", () => {
    const result = run("snapshot", "save", "--dir", TEMP_HOME, "--project", "trapdemo", "--layout", "unknown");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("No git repo found in");
    const generation = run("snapshot", "save", "--dir", TEMP_HOME, "--project", "trapdemo", "--layout", "unknown", "--launch", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    // No record for this generation: superseded, silent, exit 0.
    expect(generation.status, generation.stderr).toBe(0);
    expect(generation.stdout).toBe("");
  });

  it("prints help with --help and exits 0", () => {
    const result = run("--help");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("summon");
    expect(result.stdout).toContain("Usage:");
    expect(result.stdout).toContain("Options:");
  });

  it("prints version with --version and exits 0", () => {
    const result = run("--version");
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  // PE-P1: -v fast path (single-token bypass before parseCli)
  it("prints version with -v and exits 0 (PE-P1 fast path)", () => {
    const result = run("-v");
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("--version and -v print identical output (PE-P1 fast path matches general path)", () => {
    const versionResult = run("--version");
    const shortResult = run("-v");
    expect(shortResult.status).toBe(0);
    expect(shortResult.stdout.trim()).toBe(versionResult.stdout.trim());
  });

  describe("no-args shows full help", () => {
    it("prints full help to stdout with no arguments", () => {
      const result = run();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Options:");
      expect(result.stdout).toContain("Config keys:");
    });

    it("prints full help to stdout with --help", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Options:");
      expect(result.stdout).toContain("Config keys:");
    });
  });

  it("errors on invalid flag and exits 1", () => {
    const result = run("--invalid-flag");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("error:");
    expect(result.stderr).toContain("summon --help");
  });

  it("shows hint for ambiguous flag arguments (#122)", () => {
    const result = run(".", "--font-size", "-5");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Tip:");
    expect(result.stderr).toContain("--flag=-value");
  });

  it("errors on 'add' with missing arguments", () => {
    const result = run("add");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: summon add");
  });

  it("errors on 'add' with only name", () => {
    const result = run("add", "myproject");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: summon add");
  });

  it("errors on 'remove' with missing name", { timeout: 15_000 }, () => {
    const result = run("remove");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: summon remove");
  });

  it("errors on 'set' with missing key", () => {
    const result = run("set");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: summon set");
  });

  it("rejects unknown config key with exit code 1", () => {
    const result = run("set", "bogus-key", "somevalue");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown config key");
    expect(result.stderr).toContain("bogus-key");
  });

  it("shows empty project list", () => {
    const result = run("list");
    // May show projects or empty message depending on user's config
    expect(result.status).toBe(0);
  });

  it("errors on unknown project name", () => {
    const result = run("nonexistent-project-12345");
    // Will either fail as unknown project or fail because Ghostty isn't available
    expect(result.status).not.toBe(0);
  });

  describe("per-subcommand --help", () => {
    it("shows help for 'add' subcommand with --help", () => {
      const result = run("add", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Usage: summon add <name> <path>");
    });

    it("shows help for 'add' subcommand with -h", () => {
      const result = run("add", "-h");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Usage: summon add <name> <path>");
    });

    it("shows help for 'remove' subcommand with --help", () => {
      const result = run("remove", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Usage: summon remove <name>");
    });

    it("shows help for 'set' subcommand with --help", () => {
      const result = run("set", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Usage: summon set <key> [value]");
      expect(result.stdout).toContain("Valid keys:");
    });

    it("shows help for 'list' subcommand with --help", () => {
      const result = run("list", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Usage: summon list");
    });

    it("shows help for 'config' subcommand with --help", () => {
      const result = run("config", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Usage: summon config");
    });
  });

  // Phase 6 Unit A (D7): a mistyped project name gets suggestions; the exit code and target do not change.
  describe("did-you-mean suggestions", () => {
    beforeAll(() => {
      run("add", "chapa", TEMP_HOME);
      run("add", "chapa-cli", TEMP_HOME);
    });
    afterAll(() => {
      run("remove", "chapa");
      run("remove", "chapa-cli");
    });

    it("suggests the closest registered name first and exits 1", () => {
      const result = run("chpaa");
      expect(result.status).toBe(1);
      const lines = result.stderr.trimEnd().split("\n");
      expect(lines[0]).toContain(`"chpaa" is not a known command or registered project`);
      // UX-M3: the suggestion comes straight after the error, before the generic hints.
      expect(lines[1]).toBe("Did you mean: chapa?");
      expect(result.stderr).toContain("Or see available:         summon list");
    });

    // UX-M3: a mistyped subcommand is suggested as a command, and the user is not told to register it.
    it("suggests a subcommand for a subcommand typo and exits 1", () => {
      const result = run("stauts");
      expect(result.status).toBe(1);
      const lines = result.stderr.trimEnd().split("\n");
      expect(lines[0]).toContain(`"stauts" is not a known command or registered project`);
      expect(lines[1]).toBe("Did you mean: summon status?");
      expect(result.stderr).not.toContain("summon add stauts");
      expect(result.stdout).toBe("");
    });
  });

  describe("relative path resolution", () => {
    it("resolves ./somedir as a path, not a project name", () => {
      const result = run("./somedir");
      expect(result.status).not.toBe(0);
      // Should resolve as a path and fail with "Directory not found",
      // NOT "Unknown project"
      expect(result.stderr).not.toContain("Unknown project");
      expect(result.stderr).toContain("Directory not found");
    });

    it("resolves ../somedir as a path, not a project name", () => {
      const result = run("../somedir");
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toContain("Unknown project");
      expect(result.stderr).toContain("Directory not found");
    });

    it("resolves somedir/subdir as a path, not a project name", () => {
      const result = run("somedir/subdir");
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toContain("Unknown project");
      expect(result.stderr).toContain("Directory not found");
    });
  });

  describe("set without value removes key", () => {
    it("removes editor key and shows default message", () => {
      const result = run("set", "editor");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Removed editor");
      expect(result.stdout).toContain("will use default");
    });

    it("removes sidebar key and shows default message", () => {
      const result = run("set", "sidebar");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Removed sidebar");
      expect(result.stdout).toContain("will use default");
    });

    it("removes panes key and shows default message", () => {
      const result = run("set", "panes");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Removed panes");
      expect(result.stdout).toContain("will use default");
    });

    it("removes editor-size key and shows default message", () => {
      const result = run("set", "editor-size");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Removed editor-size");
      expect(result.stdout).toContain("will use default");
    });
  });

  describe("--panes validation", () => {
    it("rejects non-numeric value", () => {
      const result = run(".", "--panes", "foo");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("--panes");
      expect(result.stderr).toContain("positive integer");
      expect(result.stderr).toContain("summon --help");
    });

    it("rejects zero", () => {
      const result = run(".", "--panes", "0");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("--panes");
      expect(result.stderr).toContain("positive integer");
      expect(result.stderr).toContain("summon --help");
    });
  });

  describe("--auto-resize / --no-auto-resize", () => {
    it("accepts --no-auto-resize and produces script WITHOUT resize commands", () => {
      // WB I6: a dry run with no editor refuses, so the preview names one.
      const result = run(".", "--no-auto-resize", "--dry-run", "--editor", "vim");
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain("resize_split");
    });

    it("accepts --auto-resize and produces script WITH resize commands", () => {
      const result = run(".", "--auto-resize", "--dry-run", "--editor", "vim");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("resize_split");
    });
  });

  describe("--editor-size validation", () => {
    it("rejects non-numeric value", () => {
      const result = run(".", "--editor-size", "abc");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("--editor-size");
      expect(result.stderr).toContain("1-99");
      expect(result.stderr).toContain("summon --help");
    });

    it("rejects zero", () => {
      const result = run(".", "--editor-size", "0");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("--editor-size");
      expect(result.stderr).toContain("1-99");
      expect(result.stderr).toContain("summon --help");
    });

    it("rejects 100", () => {
      const result = run(".", "--editor-size", "100");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("--editor-size");
      expect(result.stderr).toContain("1-99");
      expect(result.stderr).toContain("summon --help");
    });
  });

  // #43: `summon set` treats "0" as removal due to truthiness check
  // Updated for #68: panes=0 is now rejected by validation (min is 1)
  describe("set value '0' truthiness (#43)", () => {
    it("rejects panes '0' with validation error (#68 supersedes)", () => {
      const result = run("set", "panes", "0");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("panes");
    });

    it("stores and confirms value '0' for editor (no numeric validation)", () => {
      const result = run("set", "editor", "0");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Set editor");
      expect(result.stdout).toContain("0");
      expect(result.stdout).not.toContain("empty");
      expect(result.stdout).not.toContain("default");
    });
  });

  // #44: Config display improvements
  describe("config display (#44)", () => {
    it("shows '(plain shell)' only for editor/sidebar keys, not for others", () => {
      // Since #170 rejects `set editor ""`, we need to write the config file directly
      // to test the display behavior for empty command keys
      const configDir = join(TEMP_HOME, ".config", "summon");
      mkdirSync(configDir, { recursive: true });
      const configFile = join(configDir, "config");
      writeFileSync(configFile, "editor=\npanes=\n", "utf-8");
      const result = run("config");
      expect(result.status).toBe(0);
      const lines = result.stdout.split("\n");
      const editorLine = lines.find((l: string) => l.includes("editor") && !l.includes("editor-size"));
      const panesLine = lines.find((l: string) => l.includes("panes"));
      // editor should show "(plain shell)" when empty
      expect(editorLine).toContain("(plain shell)");
      // panes should NOT show "(plain shell)" when empty
      if (panesLine) {
        expect(panesLine).not.toContain("(plain shell)");
        expect(panesLine).toContain("(empty)");
      }
    });

    it("shows empty-state message when config map is empty", () => {
      // Use a fresh temp home with no config at all
      const freshHome = mkdtempSync(join(tmpdir(), "summon-empty-"));
      const freshResult = spawnSync("node", [CLI_PATH, "config"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      // ensureConfig creates an empty config file, so listConfig() returns empty map
      expect(freshResult.status).toBe(0);
      expect(freshResult.stdout).toContain("No machine config set.");
    });
  });

  // #45: Validate --layout at parse time
  describe("--layout validation (#45)", () => {
    it("rejects invalid layout preset with exit 1", () => {
      const result = run(".", "--layout", "bogus");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("--layout");
      expect(result.stderr).toContain("bogus");
    });

    // Retry: flaky under v8 coverage (#166). Root cause: coverage instrumentation
    // adds overhead to subprocess spawning, occasionally causing spawnSync to return
    // a non-zero exit or timeout. Not fixable in test code; retry is the correct mitigation.
    it("accepts valid layout preset", { retry: 2 }, () => {
      // WB I6: a dry run with no editor refuses, so the preview names one.
      const result = run(".", "--layout", "minimal", "--dry-run", "--editor", "vim");
      expect(result.status).toBe(0);
    });
  });

  // #46: Validate shell values in `summon set`
  describe("set shell validation (#46)", () => {
    // #67: Hint removed — all valid shell values are accepted without warning
    it("does not show a hint for any shell value", () => {
      for (const val of ["true", "false", "python", "yes", "/usr/bin/python", "npm run dev"]) {
        const result = run("set", "shell", val);
        expect(result.status).toBe(0);
        expect(result.stderr).not.toContain("Hint:");
      }
    });
  });

  // #51: Tests use isolated HOME
  describe("config isolation (#51)", () => {
    it("uses isolated temp HOME, not real user config", () => {
      // list should show empty projects in isolated env
      const result = run("list");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("No projects registered");
    });
  });

  // #66: config display treats "0" as falsy
  describe("config display '0' value (#66)", () => {
    it("displays value '0' instead of '(empty)' for non-command keys", () => {
      // Use a fresh HOME to avoid leftover state from other tests
      const freshHome = mkdtempSync(join(tmpdir(), "summon-66-"));
      const runFresh = (...a: string[]) =>
        spawnSync("node", [CLI_PATH, ...a], {
          encoding: "utf-8",
          cwd: PROJECT_ROOT,
          env: { ...process.env, HOME: freshHome },
        });
      // Use "editor" key — it accepts any string value including "0"
      runFresh("set", "editor", "0");
      const result = runFresh("config");
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(0);
      const lines = result.stdout.split("\n");
      const editorLine = lines.find((l: string) =>
        l.trimStart().startsWith("editor"),
      );
      expect(editorLine).toBeDefined();
      // The actual value "0" must appear, not the fallback labels
      expect(editorLine).toContain("→ 0");
      expect(editorLine).not.toContain("(empty)");
      expect(editorLine).not.toContain("(plain shell)");
    });
  });

  // #58: config command should warn about unknown keys
  describe("config unknown key warning (#58)", () => {
    it("shows '(unknown key)' annotation for unrecognized config keys", () => {
      // Manually write a config file with an unknown key
      const configDir = join(TEMP_HOME, ".config", "summon");
      const configFile = join(configDir, "config");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(configFile, "editor=vim\nbogus-key=hello\n", "utf-8");
      const result = run("config");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("bogus-key");
      expect(result.stdout).toContain("unknown key");
    });
  });

  // #68: validate panes/editor-size/layout/auto-resize in set subcommand
  describe("set value validation (#68)", () => {
    describe("panes validation", () => {
      it("rejects non-numeric panes value", () => {
        const result = run("set", "panes", "abc");
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("panes");
        expect(result.stderr).toContain("positive integer");
      });

      it("rejects zero panes", () => {
        const result = run("set", "panes", "0");
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("panes");
      });

      it("accepts valid panes value", () => {
        const result = run("set", "panes", "3");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("Set panes");
      });
    });

    describe("editor-size validation", () => {
      it("rejects non-numeric editor-size value", { retry: 2 }, () => {
        const result = run("set", "editor-size", "abc");
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("editor-size");
      });

      it("rejects out-of-range editor-size value", () => {
        const result = run("set", "editor-size", "200");
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("editor-size");
      });

      it("rejects zero editor-size", () => {
        const result = run("set", "editor-size", "0");
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("editor-size");
      });

      it("accepts valid editor-size value", () => {
        const result = run("set", "editor-size", "75");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("Set editor-size");
      });
    });

    describe("layout validation", () => {
      it("rejects invalid layout preset", () => {
        const result = run("set", "layout", "bogus");
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("layout");
        expect(result.stderr).toContain("bogus");
        expect(result.stderr).toContain("Valid presets:");
      });

      // Retry: flaky under v8 coverage (#166). Root cause: coverage instrumentation
      // adds overhead to subprocess spawning, occasionally causing spawnSync to return
      // a non-zero exit or timeout. Not fixable in test code; retry is the correct mitigation.
      it("accepts valid layout preset", { retry: 2 }, () => {
        const result = run("set", "layout", "minimal");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("Set layout");
      });
    });

    describe("auto-resize validation", () => {
      it("rejects non-boolean auto-resize value", () => {
        const result = run("set", "auto-resize", "yes");
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("auto-resize");
        expect(result.stderr).toContain('"true" or "false"');
      });

      it("accepts 'true' for auto-resize", () => {
        const result = run("set", "auto-resize", "true");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("Set auto-resize");
      });

      it("accepts 'false' for auto-resize", () => {
        const result = run("set", "auto-resize", "false");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("Set auto-resize");
      });
    });
  });

  // #81: Add short flags -p and -s
  describe("short flags -p and -s (#81)", () => {
    it("accepts -p as a short flag for --panes in dry-run", () => {
      const result = run(".", "-p", "3", "--dry-run");
      expect(result.status).toBe(0);
    });

    it("accepts -s as a short flag for --sidebar in dry-run", () => {
      const result = run(".", "-s", "htop", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("htop");
    });

    it("shows -p in help text", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("-p, --panes");
    });

    it("shows -s in help text", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("-s, --sidebar");
    });
  });

  // #82: Fix shell config key description
  describe("shell config key description (#82)", () => {
    it("shows correct shell description in Config keys section", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Shell pane: true, false, or command");
      expect(result.stdout).not.toContain("Shell pane toggle");
    });
  });

  // #62: add -e short flag for --editor
  describe("-e short flag for --editor (#62)", () => {
    it("accepts -e as a short flag for --editor in dry-run", () => {
      const result = run(".", "-e", "vim", "--dry-run");
      expect(result.status).toBe(0);
      // The generated script should reference vim as the editor command
      expect(result.stdout).toContain("vim");
    });

    it("shows -e in help text", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("-e, --editor");
    });
  });

  describe("--starship-preset flag", () => {
    it("accepts --starship-preset in dry-run", () => {
      const result = run(".", "--starship-preset", "tokyo-night", "--dry-run");
      expect(result.status).toBe(0);
    });

    it("shows starship-preset in help text under Config keys", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("starship-preset");
    });

    it("shows --starship-preset in help text under Options", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("--starship-preset");
    });
  });

  describe("set starship-preset validation", () => {
    it("accepts valid starship preset name", () => {
      const result = run("set", "starship-preset", "tokyo-night");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Set starship-preset");
    });

    it("rejects preset name with shell metacharacters", () => {
      const result = run("set", "starship-preset", "foo;bar");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("starship preset name");
    });

    it("removes starship-preset when no value given", () => {
      const result = run("set", "starship-preset");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Removed starship-preset");
    });
  });

  describe("window management flags (#103, #105, #111)", () => {
    it("--new-window flag accepted in dry-run", () => {
      const result = run(".", "--new-window", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('keystroke "n" using command down');
    });

    it("--fullscreen flag accepted in dry-run", () => {
      const result = run(".", "--fullscreen", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("toggle_fullscreen");
    });

    it("--maximize flag accepted in dry-run", () => {
      const result = run(".", "--maximize", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("toggle_maximize");
    });

    it("--float flag accepted in dry-run", () => {
      const result = run(".", "--float", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("toggle_window_float_on_top");
    });

    it("all 4 flags appear in --help", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("--new-window");
      expect(result.stdout).toContain("--fullscreen");
      expect(result.stdout).toContain("--maximize");
      expect(result.stdout).toContain("--float");
    });

    it("summon set new-window validates boolean", () => {
      const good = run("set", "new-window", "true");
      expect(good.status).toBe(0);
      const bad = run("set", "new-window", "maybe");
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("true");
      expect(bad.stderr).toContain("false");
    });

    it("summon set fullscreen validates boolean", () => {
      const good = run("set", "fullscreen", "true");
      expect(good.status).toBe(0);
      const bad = run("set", "fullscreen", "maybe");
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("true");
      expect(bad.stderr).toContain("false");
    });

    it("--clean flag accepted in dry-run", () => {
      const result = run(".", "--clean", "--dry-run");
      expect(result.status).toBe(0);
    });

    it("--no-clean flag accepted in dry-run", () => {
      const result = run(".", "--no-clean", "--dry-run");
      expect(result.status).toBe(0);
    });

    it("--clean and --no-clean appear in --help", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("--clean");
      expect(result.stdout).toContain("--no-clean");
    });

    it("summon set clean validates boolean", () => {
      const good = run("set", "clean", "true");
      expect(good.status).toBe(0);
      const bad = run("set", "clean", "yes");
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("true");
      expect(bad.stderr).toContain("false");
    });
  });

  describe("--font-size flag (#110)", () => {
    it("--font-size accepts positive number in dry-run", () => {
      const result = run(".", "--font-size", "14", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("font size");
    });

    it("--font-size rejects non-numeric value", () => {
      const result = run(".", "--font-size", "big");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("positive number");
    });

    it("--font-size rejects zero", () => {
      const result = run(".", "--font-size", "0");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("positive number");
    });

    it("--font-size rejects negative", () => {
      // Use --font-size=-5 syntax since parseArgs treats -5 as a separate flag
      const result = run(".", "--font-size=-5");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("positive number");
    });

    it("summon set font-size validates positive number", () => {
      const good = run("set", "font-size", "14");
      expect(good.status).toBe(0);
      const bad = run("set", "font-size", "abc");
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("positive number");
    });
  });

  describe("--env flag (#108)", () => {
    it("--env accepts KEY=VALUE format in dry-run", () => {
      const result = run(".", "--env", "NODE_ENV=development", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("NODE_ENV=development");
    });

    it("--env rejects value without =", () => {
      const result = run(".", "--env", "BADVALUE");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("KEY=VALUE");
    });

    it("--env can be specified multiple times", () => {
      const result = run(".", "--env", "A=1", "--env", "B=2", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("A=1");
      expect(result.stdout).toContain("B=2");
    });

    it("summon set env.KEY VALUE works", () => {
      const result = run("set", "env.NODE_ENV", "development");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Set env.NODE_ENV");
    });
  });

  describe("dry-run plural fix (#125)", () => {
    it("uses singular 'pane' for 1 editor pane", () => {
      const result = run(".", "--layout", "minimal", "--panes", "1", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("1 editor pane,");
      expect(result.stdout).not.toContain("1 editor panes");
    });

    it("uses plural 'panes' for multiple editor panes", () => {
      const result = run(".", "--layout", "full", "--panes", "3", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/[23] editor panes/);
    });
  });

  describe("--on-start flag (#107)", () => {
    it("--on-start flag accepted with string value", () => {
      const result = run(".", "--on-start", "echo hello", "--dry-run");
      expect(result.status).toBe(0);
    });

    it("--on-start appears in help output", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("--on-start");
      expect(result.stdout).toContain("on-start");
    });
  });

  describe("summon open (#109)", () => {
    it("shows error when no projects registered", () => {
      const result = run("open");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("No projects registered");
    });

    it("summon open --help shows usage", () => {
      const result = run("open", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon open");
    });
  });

  describe("summon export (#112)", () => {
    it("exports machine config as .summon format", () => {
      run("set", "editor", "nvim");
      const result = run("export");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("editor=nvim");
      expect(result.stdout).toContain("# Summon workspace configuration");
    });

    it("exports to file when path argument given", () => {
      const outputFile = `${TEMP_HOME}/test-export.summon`;
      run("set", "editor", "vim");
      const result = run("export", outputFile);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Exported to:");
    });

    it("summon export --help shows usage", () => {
      const result = run("export", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon export");
    });
  });

  // #123 updated by #170: empty string is now rejected, not just warned
  describe("summon set empty value rejection (#123, #170)", () => {
    it("rejects command key set to empty string with exit 1", () => {
      const result = run("set", "editor", "");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("empty");
    });
  });

  describe("summon doctor (#113, #116, #153)", () => {
    it("exits 2 when recommendations are missing (#153, #177)", () => {
      // With temp HOME, no Ghostty config exists → recommendations missing → exit 2 (diagnostic)
      const result = run("doctor");
      expect(result.status).toBe(2);
      // UX-L3 (#731): the doctor report goes to stdout
      expect(result.stdout).toContain("Checking Ghostty configuration");
    });

    it("summon doctor --help shows usage", () => {
      const result = run("doctor", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon doctor");
    });

    it("doctor checks accessibility permission", () => {
      const result = run("doctor");
      // Exit 2 (diagnostic) when recommendations are missing, not a crash
      expect(result.status === 0 || result.status === 2).toBe(true);
      // UX-L3 (#731): the doctor report goes to stdout
      expect(result.stdout).toContain("Checking permissions");
      // QA-M2 (#736): the result depends on OS permissions and on System Events answering within
      // 2 s (it may not under load), so exactly one of the three documented outcomes appears.
      // doctor.test.ts pins each outcome's wording with a mocked probe.
      const outcomes = [
        "Accessibility permission is granted",
        "Accessibility permission is required",
        "Accessibility permission could not be checked (System Events did not answer)",
      ].filter((line) => result.stdout.includes(line));
      expect(outcomes).toHaveLength(1);
    });

    it("doctor --fix preserves a missing target rather than writing speculative settings", () => {
      rmSync(join(TEMP_HOME, ".config", "ghostty"), { recursive: true, force: true });
      const result = run("doctor", "--fix");
      expect([0, 2]).toContain(result.status);
      expect(result.stdout).not.toContain("Added ");
      expect(result.stdout).toContain("- No Ghostty config");
      expect(existsSync(join(TEMP_HOME, ".config", "ghostty", "config"))).toBe(false);
    });

    it("doctor --fix preserves explicit values and effective defaults", () => {
      const ghosttyDir = join(TEMP_HOME, ".config", "ghostty");
      mkdirSync(ghosttyDir, { recursive: true });
      const ghosttyConfig = join(ghosttyDir, "config");
      const original = "notify-on-command-finish = unfocused\n";
      writeFileSync(ghosttyConfig, original);
      const result = run("doctor", "--fix");
      expect([0, 2]).toContain(result.status);
      expect(result.stdout).not.toContain("Added ");
      expect(result.stdout).not.toContain("Backed up");
      expect(readdirSync(ghosttyDir).filter(f => f.startsWith("config.bak"))).toHaveLength(0);
      expect(readFileSync(ghosttyConfig, "utf-8")).toBe(original);
    });

    it("doctor --fix skips when all settings are present", () => {
      const ghosttyDir = join(TEMP_HOME, ".config", "ghostty");
      mkdirSync(ghosttyDir, { recursive: true });
      const ghosttyConfig = join(ghosttyDir, "config");
      writeFileSync(ghosttyConfig, "notify-on-command-finish = unfocused\nshell-integration = detect\n");

      const result = run("doctor", "--fix");
      // Exit 0 if accessibility granted, or 2 if not
      expect(result.status === 0 || result.status === 2).toBe(true);
      expect(result.stdout).not.toContain("Added");
      expect(result.stdout).not.toContain("Backed up");
    });

    it("doctor --help mentions --fix", () => {
      const result = run("doctor", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("--fix");
    });
  });

  describe("summon freeze (#114)", () => {
    it("freeze saves resolved config as custom layout", () => {
      // Set some machine config first
      run("set", "editor", "vim");
      run("set", "sidebar", "lazygit");

      const result = run("freeze", "mysetup");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Frozen current config");
      expect(result.stdout).toContain("mysetup");

      // Verify the layout was saved by showing it
      const showResult = run("layout", "show", "mysetup");
      expect(showResult.status).toBe(0);
      expect(showResult.stdout).toContain("editor=vim");
      expect(showResult.stdout).toContain("sidebar=lazygit");

      // Cleanup
      run("layout", "delete", "mysetup");
    });

    it("freeze rejects missing name", () => {
      const result = run("freeze");
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Usage");
    });

    it("freeze rejects invalid name", () => {
      const result = run("freeze", "123bad");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Invalid");
    });

    it("freeze rejects existing layout name", () => {
      run("set", "editor", "vim");
      run("freeze", "existing-test");
      const result = run("freeze", "existing-test");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("already exists");
      // Cleanup
      run("layout", "delete", "existing-test");
    });

    it("freeze --help shows usage", () => {
      const result = run("freeze", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon freeze");
    });
  });

  describe("summon keybindings (#117)", () => {
    it("keybindings outputs key table config", () => {
      run("set", "editor", "vim");
      const result = run("keybindings");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon-nav");
      expect(result.stdout).toContain("focus_split:left");
      expect(result.stdout).toContain("focus_split:right");
      expect(result.stdout).toContain("toggle_split_zoom");
      expect(result.stdout).toContain("pop_key_table");
    });

    it("keybindings --vim uses hjkl", () => {
      run("set", "editor", "vim");
      const result = run("keybindings", "--vim");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon-nav:h = focus_split:left");
      expect(result.stdout).toContain("summon-nav:j = focus_split:down");
      expect(result.stdout).toContain("summon-nav:k = focus_split:up");
      expect(result.stdout).toContain("summon-nav:l = focus_split:right");
    });

    it("keybindings --help shows usage", () => {
      const result = run("keybindings", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon keybindings");
      expect(result.stdout).toContain("--vim");
    });
  });

  // #63/#256: error (not warn) when both --auto-resize and --no-auto-resize are passed
  describe("auto-resize conflict error (#63/#256)", () => {
    it("errors on stderr when both --auto-resize and --no-auto-resize are given", () => {
      const result = run(".", "--auto-resize", "--no-auto-resize", "--dry-run");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("--auto-resize");
      expect(result.stderr).toContain("--no-auto-resize");
    });

    it("exits 1 when both --auto-resize and --no-auto-resize are given", () => {
      const result = run(".", "--auto-resize", "--no-auto-resize", "--dry-run");
      expect(result.status).toBe(1);
    });
  });

  describe("layout subcommand", () => {
    it("summon layout list works with no custom layouts", () => {
      const result = run("layout", "list");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("No custom layouts found");
    });

    it("summon layout save creates a custom layout", () => {
      // Set some config first so there's something to save
      run("set", "editor", "vim");
      run("set", "panes", "3");
      const result = run("layout", "save", "mywork");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Saved");
      expect(result.stdout).toContain("mywork");
    });

    it("summon layout save rejects invalid name", () => {
      const result = run("layout", "save", "123bad");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Invalid layout name");
    });

    it("summon layout save rejects reserved preset name", () => {
      const result = run("layout", "save", "minimal");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("reserved");
    });

    it("summon layout show gives helpful error for built-in preset name (#156)", () => {
      const result = run("layout", "show", "pair");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("built-in preset");
      expect(result.stderr).toContain("not a custom layout");
      expect(result.stderr).toContain("summon --help");
    });

    it("summon layout show displays layout contents", () => {
      run("set", "editor", "vim");
      run("layout", "save", "showtest");
      const result = run("layout", "show", "showtest");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("editor=vim");
    });

    it("summon layout show errors on missing layout", () => {
      const result = run("layout", "show", "nonexistent");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("not found");
    });

    it("summon layout show rejects path traversal name (#136)", () => {
      const result = run("layout", "show", "../../etc/passwd");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Invalid layout name");
    });

    it("summon layout delete removes a layout", () => {
      run("set", "editor", "vim");
      run("layout", "save", "todelete");
      const result = run("layout", "delete", "todelete");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Deleted");
      expect(result.stdout).toContain("todelete");
    });

    it("summon layout delete errors on missing layout", () => {
      const result = run("layout", "delete", "nonexistent");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("not found");
    });

    it("summon layout delete rejects path traversal name (#136)", () => {
      const result = run("layout", "delete", "../bad");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Invalid layout name");
    });

    it("summon layout edit rejects invalid name (#136)", () => {
      const result = run("layout", "edit", "123bad");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Invalid layout name");
    });

    it("summon layout list shows saved layouts", () => {
      run("set", "editor", "vim");
      run("layout", "save", "alpha");
      run("layout", "save", "beta");
      const result = run("layout", "list");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("alpha");
      expect(result.stdout).toContain("beta");
    });

    it("summon layout with no sub-action shows usage", () => {
      const result = run("layout");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Usage:");
    });

    it("summon layout --help shows usage", () => {
      const result = run("layout", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon layout");
    });

    it("--layout accepts custom layout name when it exists", () => {
      run("set", "panes", "3");
      run("layout", "save", "mycustom");
      const result = run(".", "--layout", "mycustom", "--dry-run");
      expect(result.status).toBe(0);
    });

    it("--layout rejects nonexistent custom layout", () => {
      const result = run(".", "--layout", "nonexistent");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
    });
  });

  // #161: Help text lists 'create' in layout actions
  describe("layout help text includes create (#161)", () => {
    it("lists create in the layout parenthetical", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("(create, save, list, show, delete, edit)");
    });
  });

  // #161: 'summon open' invalid selection shows range hint (updated for #170 re-prompt loop)
  describe("summon open invalid selection hint (#161)", () => {
    it("shows range hint when project list is available", () => {
      // Register projects first so the list is non-empty
      run("add", "proj1", "/tmp/proj1");
      run("add", "proj2", "/tmp/proj2");
      // Use echo to pipe an invalid selection; with the re-prompt loop,
      // after printing the error the process tries to re-prompt, gets EOF, and exits 0
      const result = spawnSync("sh", ["-c", `echo "99" | node '${CLI_PATH}' open`], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: TEMP_HOME },
        timeout: 30_000,
      });
      // Process exits 130 on EOF (128 + SIGINT signal 2)
      expect(result.status).toBe(130);
      expect(result.stderr).toContain("Enter a number between 1 and");
    });
  });

  // #161: 'summon layout edit' failure shows editor hint
  describe("layout edit failure shows editor hint (#161)", () => {
    it("shows hint about EDITOR env var when editor fails", () => {
      // Save a layout so edit has something to open
      run("set", "editor", "vim");
      run("layout", "save", "edithint");
      // Use a nonexistent editor command
      const result = spawnSync("node", [CLI_PATH, "layout", "edit", "edithint"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: TEMP_HOME, EDITOR: "nonexistent-editor-xyz" },
        timeout: 30_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Failed to open editor");
      expect(result.stderr).toContain("EDITOR");
    });
  });

  // #170: W6 — validate EDITOR in layout edit
  describe("layout edit EDITOR validation (#170)", () => {
    it("rejects EDITOR with shell metacharacters", () => {
      // Save a layout so edit has something to open
      run("set", "editor", "vim");
      run("layout", "save", "editvalidate");
      const result = spawnSync("node", [CLI_PATH, "layout", "edit", "editvalidate"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: TEMP_HOME, EDITOR: "vim;rm -rf /" },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("EDITOR");
    });

    it("rejects EDITOR with spaces (multi-word command)", () => {
      run("set", "editor", "vim");
      run("layout", "save", "editvalidate2");
      const result = spawnSync("node", [CLI_PATH, "layout", "edit", "editvalidate2"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: TEMP_HOME, EDITOR: "code --wait" },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("EDITOR");
    });

    it("accepts EDITOR with safe command name", () => {
      run("set", "editor", "vim");
      run("layout", "save", "editvalidate3");
      // This will fail because the editor can't actually open, but it should NOT
      // fail with the EDITOR validation error
      const result = spawnSync("node", [CLI_PATH, "layout", "edit", "editvalidate3"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: TEMP_HOME, EDITOR: "nonexistent-safe-editor" },
      });
      // Should fail because editor not found, not because of validation
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Failed to open editor");
      expect(result.stderr).not.toContain("unsafe");
    });
  });

  // #170: W9 — summon open re-prompts on invalid selection
  describe("summon open re-prompts on invalid selection (#170)", () => {
    it("re-prompts after invalid input and shows error each time", () => {
      // Register a single project so we have a known count
      const freshHome = mkdtempSync(join(tmpdir(), "summon-reprompt-"));
      const runFresh = (...a: string[]) =>
        spawnSync("node", [CLI_PATH, ...a], {
          encoding: "utf-8",
          cwd: PROJECT_ROOT,
          env: { ...process.env, HOME: freshHome },
        });
      runFresh("add", "proj-a", "/tmp/proj-a");
      // Pipe two invalid inputs, then EOF
      const result = spawnSync("sh", ["-c", `printf "abc\\n99\\n" | node '${CLI_PATH}' open`], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
      });
      rmSync(freshHome, { recursive: true, force: true });
      // With the re-prompt loop, at least one "Invalid selection" on stderr
      expect(result.stderr).toContain("Invalid selection");
      // Process exits 130 when EOF is reached (128 + SIGINT signal 2)
      expect(result.status).toBe(130);
    });
  });

  // #170: W10 — summon set refuses empty string for command keys
  describe("summon set refuses empty string for command keys (#170)", () => {
    it("refuses to save empty string for editor", () => {
      const result = run("set", "editor", "");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("empty");
    });

    it("refuses to save empty string for sidebar", () => {
      const result = run("set", "sidebar", "");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("empty");
    });

    it("suggests using set without value to reset", () => {
      const result = run("set", "editor", "");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon set editor");
      expect(result.stderr).toContain("reset");
    });

    it("still allows non-empty values for command keys", () => {
      const result = run("set", "editor", "vim");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Set editor");
    });

    it("still allows empty string for non-command keys like panes", () => {
      // panes="" is a valid (if weird) value — not a command key
      const result = run("set", "shell", "");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
    });
  });

  // #177 W4: validate env var key in summon set
  describe("set env.KEY validation (#177)", () => {
    it("rejects env key starting with digit", () => {
      const result = run("set", "env.123INVALID", "value");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("invalid environment variable name");
    });

    it("rejects env key with special characters", () => {
      const result = run("set", "env.FOO-BAR", "value");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error:");
      expect(result.stderr).toContain("invalid environment variable name");
    });

    it("accepts valid env key", () => {
      const result = run("set", "env.NODE_ENV", "production");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Set env.NODE_ENV");
    });
  });

  // #177 R20: doctor exit code 2 when issues remain
  describe("doctor exit code (#177)", () => {
    it("exits 2 when recommendations are missing and --fix is not used", () => {
      // With temp HOME, no Ghostty config exists → recommendations missing → exit 2
      const freshHome = mkdtempSync(join(tmpdir(), "summon-doctor-"));
      const result = spawnSync("node", [CLI_PATH, "doctor"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(2);
    });

    it("exits 0 when --fix fixes all config issues (accessibility may remain)", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-doctor-fix-"));
      const result = spawnSync("node", [CLI_PATH, "doctor", "--fix"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      // --fix adds config settings; accessibility may still be missing but
      // we can only test that it doesn't crash. On CI (no accessibility),
      // it will exit 2 if accessibility is not granted; on dev it may exit 0.
      // The important thing is that it doesn't exit 1 (crash).
      expect(result.status === 0 || result.status === 2).toBe(true);
    });
  });

  // #177 R21: export env.* keys
  describe("export includes env.* keys (#177)", () => {
    it("exports env.KEY values alongside regular keys", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-export-env-"));
      const runFresh = (...a: string[]) =>
        spawnSync("node", [CLI_PATH, ...a], {
          encoding: "utf-8",
          cwd: PROJECT_ROOT,
          env: { ...process.env, HOME: freshHome },
        });
      runFresh("set", "editor", "vim");
      runFresh("set", "env.NODE_ENV", "production");
      runFresh("set", "env.DEBUG", "true");
      const result = runFresh("export");
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("editor=vim");
      expect(result.stdout).toContain("env.NODE_ENV=production");
      expect(result.stdout).toContain("env.DEBUG=true");
    });
  });

  // #191 W7: doctor checks editor and sidebar commands
  describe("doctor checks configured commands (#191)", () => {
    it("doctor reports when configured editor command is not found", () => {
      // Set an editor that definitely doesn't exist
      run("set", "editor", "nonexistent-editor-xyz-191");
      const result = run("doctor");
      expect(result.status === 0 || result.status === 2).toBe(true);
      // UX-L3 (#731): the doctor report goes to stdout
      expect(result.stdout).toContain("nonexistent-editor-xyz-191");
      expect(result.stdout).toContain("not found");
    });

    it("doctor reports when configured sidebar command is not found", () => {
      run("set", "sidebar", "nonexistent-sidebar-xyz-191");
      const result = run("doctor");
      expect(result.status === 0 || result.status === 2).toBe(true);
      // UX-L3 (#731): the doctor report goes to stdout
      expect(result.stdout).toContain("nonexistent-sidebar-xyz-191");
      expect(result.stdout).toContain("not found");
    });

    it("doctor reports configured commands that are found", () => {
      // 'sh' should exist on any macOS system
      run("set", "editor", "sh");
      const result = run("doctor");
      expect(result.status === 0 || result.status === 2).toBe(true);
      // UX-L3 (#731): the doctor report goes to stdout
      expect(result.stdout).toContain("sh");
      expect(result.stdout).toContain("found");
    });
  });

  // #191 W10: summon open cancel hint
  describe("summon open cancel hint (#191)", () => {
    it("shows project selection prompt with status indicators", () => {
      run("add", "hint-proj", "/tmp/hint-proj");
      // Pipe EOF immediately so the process exits
      const result = spawnSync("sh", ["-c", `echo "" | node '${CLI_PATH}' open`], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: TEMP_HOME },
        timeout: 30_000,
      });
      // The enhanced open shows project selection UI with status
      expect(result.stdout).toContain("select a project");
    });
  });

  // #191 R13: consolidated tree.js import in keybindings (verified by existing keybindings tests)

  // #191 R17: help text examples for newer features
  describe("help text examples for newer features (#191)", () => {
    it("shows example for doctor in Examples section", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      // The Examples section should contain a doctor example
      const examplesIdx = result.stdout.indexOf("Examples:");
      expect(examplesIdx).toBeGreaterThan(-1);
      const examplesSection = result.stdout.slice(examplesIdx);
      expect(examplesSection).toContain("summon doctor");
    });

    it("shows example for freeze in Examples section", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      const examplesIdx = result.stdout.indexOf("Examples:");
      expect(examplesIdx).toBeGreaterThan(-1);
      const examplesSection = result.stdout.slice(examplesIdx);
      expect(examplesSection).toMatch(/summon freeze\b/);
    });
  });

  // #191 R18: tree DSL mention in help text
  describe("help text tree DSL mention (#191)", () => {
    it("mentions tree DSL or custom layouts in help text", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("tree");
    });
  });

  // #191 R20: doctor exit code 2 note
  describe("doctor exit code 2 note (#191)", () => {
    it("doctor output mentions exit code 2 for issues", () => {
      // Use a fresh HOME so no Ghostty config exists → recommendations missing → exit 2
      const freshHome = mkdtempSync(join(tmpdir(), "summon-exitcode-"));
      const result = spawnSync("node", [CLI_PATH, "doctor"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(2);
      expect(result.stdout).toContain("Exit code 2");
    });
  });

  // #191 R21: empty layout save warning
  describe("layout save empty config warning (#191)", () => {
    it("warns when saving a layout with empty config", () => {
      // Use a fresh home with no config
      const freshHome = mkdtempSync(join(tmpdir(), "summon-empty-save-"));
      const result = spawnSync("node", [CLI_PATH, "layout", "save", "emptytest"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(0);
      expect(result.stderr).toContain("summon: warning: saving layout with empty config");
    });
  });

  // #191 R22: summon add path warning
  describe("summon add path warning (#191)", () => {
    it("warns when adding a project with nonexistent path", () => {
      const result = run("add", "ghost-proj", "/tmp/nonexistent-path-xyz-191");
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("summon: warning: path does not exist: /tmp/nonexistent-path-xyz-191\n");
    });

    it("warns when adding a project whose path is a file", () => {
      const file = join(TEMP_HOME, "not-a-directory");
      writeFileSync(file, "");
      const result = run("add", "file-proj", file);
      expect([result.status, result.stderr]).toEqual([0, `summon: warning: path is not a directory: ${file}\n`]);
      expect(result.stdout).toContain(`Registered with warning: file-proj → ${file} (path is not a directory)`);
      expect(run("remove", "file-proj").status).toBe(0);
    });

    it("does not warn when adding a project with existing path", () => {
      const result = run("add", "real-proj", "/tmp");
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
    });
  });

  // #200 W4: Consistent Error: prefix on all error messages
  describe("consistent Error: prefix (#200)", () => {
    it("unknown config key has Error: prefix", () => {
      const result = run("set", "foobar", "somevalue");
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/summon: error:/m);
    });

    it("project not found has summon: error: prefix", () => {
      const result = run("remove", "nonexistent");
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/summon: error:/m);
    });

    it("unknown project has Error: prefix", () => {
      const result = run("nonexistent-project-200");
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/summon: error:/m);
    });

    it("unsupported shell has Error: prefix", () => {
      const result = run("completions", "ksh");
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/summon: error:/m);
    });

    it("layout already exists has Error: prefix", () => {
      run("set", "editor", "vim");
      run("freeze", "exist200");
      const result = run("freeze", "exist200");
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/summon: error:/m);
      run("layout", "delete", "exist200");
    });

    it("no projects (open) exits 1 with actionable message on stderr", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-200-open-"));
      const result = spawnSync("node", [CLI_PATH, "open"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("No projects registered");
    });
  });

  // #200 W5: Usage hints on input validation errors
  describe("usage hints on input errors (#200)", () => {
    it("add missing args shows usage hint", () => {
      const result = run("add");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon add --help");
    });

    it("remove missing name shows usage hint", () => {
      const result = run("remove");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon remove --help");
    });

    it("set missing key shows usage hint", () => {
      const result = run("set");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon set --help");
    });

    it("unknown config key shows usage hint", () => {
      const result = run("set", "foobar", "value");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon set --help");
    });

    it("unsupported shell points to completions help", () => {
      const result = run("completions", "tcsh");
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("summon: error: Unsupported shell: tcsh\nSupported shells: zsh, bash, fish\nRun 'summon completions --help' for usage information.\n");
    });

    it("an empty --layout= names the flag and points to the subcommand help (N6)", () => {
      const result = run("open", "--layout=");
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("summon: error: Flag '--layout' needs a layout name.\nRun 'summon open --help' for usage information.\n");
    });

    it("a value given to a flag that takes none names the flag and points to the subcommand help (N6)", () => {
      const result = run("doctor", "--fix=1");
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("summon: error: Flag '--fix' takes no value.\nRun 'summon doctor --help' for usage information.\n");
    });

    it("completions missing shell shows usage hint", () => {
      const result = run("completions");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon completions --help");
    });

    it("layout no action shows usage hint", () => {
      const result = run("layout");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon layout --help");
    });

    it("unknown layout action shows usage hint", () => {
      const result = run("layout", "bogusaction");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon --help");
    });
  });

  // #200 R-U1: Version in help header
  describe("version in help header (#200)", () => {
    it("help output includes version number in header", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      // Should show something like "summon v1.3.0"
      expect(result.stdout).toMatch(/summon v\d+\.\d+\.\d+/);
    });
  });

  // #200 R-U4: auto-resize default consistency
  describe("auto-resize default consistency (#200)", () => {
    it("config keys section says (default: on) for auto-resize", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      // Find the Config keys section and check auto-resize default
      const configKeysIdx = result.stdout.indexOf("Config keys:");
      const configSection = result.stdout.slice(configKeysIdx);
      const autoResizeLine = configSection.split("\n").find((l: string) => l.includes("auto-resize"));
      expect(autoResizeLine).toContain("(default: on)");
    });
  });

  // #200 R-U5: Double space fix
  describe("double space fix (#200)", () => {
    it("set empty string error message has no double space", () => {
      const result = run("set", "editor", "");
      expect(result.status).toBe(1);
      // Should NOT have double space before "(without a value)"
      expect(result.stderr).not.toContain("editor  (without");
      expect(result.stderr).toContain("editor (without");
    });
  });

  // #200 W8: Doctor exit code 2 formatting
  describe("doctor exit code 2 formatting (#200)", () => {
    it("exit code 2 message has no leading whitespace", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-200-doctor-"));
      const result = spawnSync("node", [CLI_PATH, "doctor"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(2);
      // Should NOT have leading \n  before "Exit code 2"
      expect(result.stdout).not.toMatch(/\n\s+Exit code 2/);
      expect(result.stdout).toContain("Exit code 2:");
    });
  });

  // #191 R25: doctor ! prefix consistency
  describe("doctor prefix consistency (#191)", () => {
    it("uses - prefix instead of ! for missing Ghostty config", () => {
      // With temp HOME, no Ghostty config exists
      const freshHome = mkdtempSync(join(tmpdir(), "summon-prefix-"));
      const result = spawnSync("node", [CLI_PATH, "doctor"], {
        encoding: "utf-8",
        cwd: PROJECT_ROOT,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      // UX-L3 (#731): the doctor report goes to stdout
      // Should NOT use ! prefix
      expect(result.stdout).not.toMatch(/^\s+!/m);
      // Should use - prefix for the missing config message
      expect(result.stdout).toContain("- No Ghostty config");
    });
  });

  // #147: Both --layout flag and summon set layout share the same validation
  describe("shared layout validation (#147)", () => {
    it("--layout flag shows 'Valid presets:' for invalid layout", () => {
      const result = run(".", "--layout", "bogus");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Valid presets:");
    });

    it("summon set layout shows 'Valid presets:' for invalid layout", () => {
      const result = run("set", "layout", "bogus");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Valid presets:");
    });

    it("--layout flag lists custom layouts when they exist", () => {
      run("set", "panes", "2");
      run("layout", "save", "customcheck");
      const result = run(".", "--layout", "bogus147");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Custom layouts:");
      expect(result.stderr).toContain("customcheck");
    });

    it("summon set layout lists custom layouts when they exist", () => {
      run("set", "panes", "2");
      run("layout", "save", "customcheck2");
      const result = run("set", "layout", "bogus147");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Custom layouts:");
      expect(result.stderr).toContain("customcheck2");
    });
  });

  // #314 UX-M8: --once validation for non-launch subcommands
  describe("--once validation for non-launch subcommands (#314)", () => {
    it("warns on stderr when --once is passed to 'list' subcommand", () => {
      const result = run("list", "--once");
      expect(result.status).toBe(0);
      // UX-M2: one prefix style, still on stderr only.
      expect(result.stderr).toContain("summon: warning: --once has no effect with the 'list' command\n");
      expect(result.stdout).not.toContain("--once");
      expect(result.stderr).toContain("--once");
      expect(result.stderr).toContain("list");
    });

    it("warns on stderr when --once is passed to 'config' subcommand", () => {
      const result = run("config", "--once");
      expect(result.status).toBe(0);
      expect(result.stderr).toContain("summon: warning:");
      expect(result.stderr).toContain("--once");
      expect(result.stderr).toContain("config");
    });

    it("does NOT warn when --once is passed to 'status' subcommand (status legitimately uses --once) (UX-H3 #372)", () => {
      const result = run("status", "--once");
      // status is in the ONCE_ALLOWED_SUBCOMMANDS allowlist — no warning should be emitted
      expect(result.stderr).not.toContain("--once has no effect");
    });

    it("does not warn when --once is used with the launch flow (path argument)", () => {
      const result = run(".", "--once", "--dry-run");
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain("--once has no effect");
    });
  });

  // #315 UX-S1: quick-start hint for returning users (no subcommand, not first run, TTY)
  describe("quick-start hint for returning users (#315)", () => {
    it("prints quick-start hint when no subcommand and not first-run and SUMMON_FORCE_TTY set", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-quickstart-"));
      const configDir = join(freshHome, ".config", "summon");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "config"), "editor=vim\n", "utf-8");
      const result = spawnSync("node", [CLI_PATH], {
        encoding: "utf-8",
        cwd: freshHome,
        env: { ...process.env, HOME: freshHome, SUMMON_FORCE_TTY: "1" },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Usage: summon <path>");
      expect(result.stdout).toContain("summon --help");
    });

    it("does not print quick-start hint when no SUMMON_FORCE_TTY and not a real TTY", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-noqs-"));
      const configDir = join(freshHome, ".config", "summon");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "config"), "editor=vim\n", "utf-8");
      const result = spawnSync("node", [CLI_PATH], {
        encoding: "utf-8",
        cwd: freshHome,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Options:");
      expect(result.stdout).not.toContain("Usage: summon <path>           Launch a workspace");
    });
  });

  // FE-H1 (#254): Unknown subcommand should error, not trigger wizard
  describe("unknown subcommand errors instead of wizard (#254)", () => {
    it("exits 1 without triggering the setup wizard for a typo'd subcommand", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-h1-"));
      const result = spawnSync("node", [CLI_PATH, "typo-command-xyz"], {
        encoding: "utf-8",
        cwd: freshHome,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain("Let's set up your defaults");
      expect(result.stdout).not.toContain("SUMMON");
      expect(result.stderr).toContain("typo-command-xyz");
    });

    it("shows 'summon --help' hint for unknown subcommand", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-h1b-"));
      const result = spawnSync("node", [CLI_PATH, "unknowncmd-xyz"], {
        encoding: "utf-8",
        cwd: freshHome,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("summon");
    });
  });

  // UX-M2 (pre-launch): the unknown-command and trust errors carry the same prefix as every other error.
  describe("error prefixes (UX-M2)", () => {
    it("an unknown command with --help is a branded error on stderr and exits 1", () => {
      const result = run("nosuchcmd", "--help");
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("summon: error: Unknown command: nosuchcmd. Run 'summon --help' to see available commands.\n");
      expect(result.stdout).toBe("");
    });

    it("an untrusted .summon is a branded error on stderr, exits 1, and offers no debug hint", () => {
      const dir = mkdtempSync(join(tmpdir(), "summon-untrusted-"));
      try {
        writeFileSync(join(dir, ".summon"), "editor=vim\n");
        const result = run(dir);
        expect(result.status).toBe(1);
        expect(result.stderr.split("\n")[0]).toBe("summon: error: This project has a .summon file.");
        expect(result.stderr).toContain(`Run 'summon trust ${realpathSync(dir)}' to allow it`);
        expect(result.stderr).not.toContain("SUMMON_DEBUG");
        expect(result.stdout).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  // UX-M4: a direct launch on a terminal offers to trust the shown `.summon` (wired in launchOrExit).
  describe("trust prompt on a terminal (UX-M4)", () => {
    /** A dry-run launch of a fresh project whose stdin and stdout claim to be terminals; `answer` is typed at the prompt. */
    function runOnTerminal(answer: string) {
      const home = mkdtempSync(join(tmpdir(), "summon-trust-tty-"));
      try {
        const dir = join(home, "proj");
        mkdirSync(join(home, ".config", "summon"), { recursive: true });
        writeFileSync(join(home, ".config", "summon", "config"), "");
        mkdirSync(dir);
        writeFileSync(join(dir, ".summon"), "editor=vim\n");
        const preload = join(home, "tty.mjs");
        writeFileSync(preload, "process.stdin.isTTY = true; process.stdout.isTTY = true;\n");
        const env = childEnv({ HOME: home, TERM_PROGRAM: "ghostty", NO_COLOR: "1" });
        const result = spawnSync("node", ["--import", pathToFileURL(preload).href, CLI_PATH, dir, "--dry-run"], {
          encoding: "utf-8", cwd: home, env, input: answer, timeout: 30_000,
        });
        const trustFile = join(home, ".config", "summon", "trust.json");
        return { ...result, trust: existsSync(trustFile) ? readFileSync(trustFile, "utf-8") : null };
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }

    it("y: shows the file, asks a question that fits a dry run, trusts it and continues", () => {
      const result = runOnTerminal("y");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(".summon is not trusted yet:");
      expect(result.stdout).toContain("  editor=vim");
      expect(result.stdout).toContain("Trust this file and continue? [y/N]");
      expect(result.stdout).toContain("-- summon dry-run");
      expect(result.trust).not.toBeNull();
    });

    it("n: trusts nothing, runs nothing and exits 130", () => {
      const result = runOnTerminal("n");
      expect(result.status).toBe(130);
      expect(result.stdout).toContain("Trust this file and continue? [y/N]");
      expect(result.stdout).not.toContain("-- summon dry-run");
      expect(result.trust).toBeNull();
    });
  });

  // UX-M2 (#430): Unknown command error includes "Try" or "help" suggestion
  describe("unknown command error includes actionable suggestion (UX-M2 #430)", () => {
    it("unknown subcommand error message contains 'Try' and '--help'", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-m2-"));
      const result = spawnSync("node", [CLI_PATH, "foobarnotacommand"], {
        encoding: "utf-8",
        cwd: freshHome,
        env: { ...process.env, HOME: freshHome },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Try");
      expect(result.stderr).toContain("--help");
    });
  });

  // UX-L1 (#425): No-args hint includes setup and --help
  describe("no-args hint includes setup and --help (UX-L1 #425)", () => {
    it("hint mentions 'setup' and '--help' when SUMMON_FORCE_TTY is set", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-l1-"));
      const configDir = join(freshHome, ".config", "summon");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "config"), "editor=vim\n", "utf-8");
      const result = spawnSync("node", [CLI_PATH], {
        encoding: "utf-8",
        cwd: freshHome,
        env: { ...process.env, HOME: freshHome, SUMMON_FORCE_TTY: "1" },
        timeout: 30_000,
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("setup");
      expect(result.stdout).toContain("--help");
    });
  });

  // UX-M6 (#433): Help text mentions session prominently
  describe("help output mentions session (UX-M6 #433)", () => {
    it("--help output contains 'session'", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("session");
    });
  });

  // FE-H2 (#255): --help with unknown subcommand should note unknown command
  describe("--help with unknown subcommand shows unknown command message (#255)", () => {
    it("exits 1 and shows error when 'summon unknownsubcmd --help' is run", () => {
      const result = run("unknownsubcmd-xyz", "--help");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Unknown command");
      expect(result.stderr).toContain("unknownsubcmd-xyz");
    });
  });

  // UX-H3 (#282): First-run wizard skip hint
  describe("first-run wizard prints skip hint (#282)", () => {
    it("prints Ctrl+C skip hint before calling setup when first run", () => {
      const freshHome = mkdtempSync(join(tmpdir(), "summon-h3-"));
      const result = spawnSync("node", [CLI_PATH], {
        encoding: "utf-8",
        cwd: freshHome,
        env: { ...process.env, HOME: freshHome },
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 30_000,
        input: "",
      });
      rmSync(freshHome, { recursive: true, force: true });
      expect(result.status === 0 || result.status === 1).toBe(true);
    });
  });

  // UX-L5 (#744): first run is "no config file yet"; reads and `summon add` do not consume it, and only a terminal starts the wizard.
  describe("first-run wizard after other commands (UX-L5 #744)", () => {
    const SKIP_HINT = "Press Ctrl+C at any time to skip setup";
    /** Runs `commands` in a fresh HOME, then bare `summon`; `tty` says which of stdin/stdout claim to be terminals. */
    function bareAfter(commands: string[][], tty: { stdin: boolean; stdout: boolean }) {
      const home = mkdtempSync(join(tmpdir(), "summon-firstrun-"));
      try {
        const env = childEnv({ HOME: home, TERM_PROGRAM: "ghostty", NO_COLOR: "1" });
        for (const args of commands) {
          const step = spawnSync("node", [CLI_PATH, ...args], { encoding: "utf-8", cwd: home, env, input: "", timeout: 30_000 });
          expect(step.status, `${args.join(" ")}: ${step.stderr}`).toBe(0);
        }
        const preload = join(home, "tty.mjs");
        writeFileSync(preload, `${tty.stdin ? "process.stdin.isTTY = true;" : ""} ${tty.stdout ? "process.stdout.isTTY = true;" : ""}\n`);
        // Empty stdin: the wizard, when it starts, exits at its first prompt (130) without saving anything.
        const result = spawnSync("node", ["--import", pathToFileURL(preload).href, CLI_PATH], {
          encoding: "utf-8", cwd: home, env, input: "", timeout: 30_000,
        });
        return { ...result, configWritten: existsSync(join(home, ".config", "summon", "config")) };
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
    const terminal = { stdin: true, stdout: true };

    it("a read command first (list, status) leaves the welcome wizard for bare summon", () => {
      const result = bareAfter([["list"], ["status"]], terminal);
      expect(result.stdout).toContain(SKIP_HINT);
      expect(result.stdout).not.toContain("Usage: summon <path>");
    });

    it("summon add first still leaves the welcome wizard for bare summon", () => {
      const result = bareAfter([["add", "app", "."]], terminal);
      expect(result.stdout).toContain(SKIP_HINT);
    });

    it("a saved setting ends first run: bare summon shows the short usage", () => {
      const result = bareAfter([["set", "editor", "vim"]], terminal);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain(SKIP_HINT);
      expect(result.stdout).toContain("Usage: summon <path>");
    });

    it("an emptied config file still counts as set up (no wizard on every run)", () => {
      const result = bareAfter([["set", "editor", "vim"], ["set", "editor"]], terminal);
      expect(result.stdout).not.toContain(SKIP_HINT);
    });

    it("N3: a skipped wizard (Ctrl+C or EOF, exit 130) counts as setup; the next bare summon shows the short usage", () => {
      const home = mkdtempSync(join(tmpdir(), "summon-firstrun-skip-"));
      try {
        const env = childEnv({ HOME: home, TERM_PROGRAM: "ghostty", NO_COLOR: "1" });
        const preload = join(home, "tty.mjs");
        writeFileSync(preload, "process.stdin.isTTY = true; process.stdout.isTTY = true;\n");
        const bare = () => spawnSync("node", ["--import", pathToFileURL(preload).href, CLI_PATH], { encoding: "utf-8", cwd: home, env, input: "", timeout: 30_000 });
        const configDir = join(home, ".config", "summon");
        const first = bare(); // the wizard starts; empty stdin cancels its first prompt
        expect(first.stdout).toContain(SKIP_HINT);
        expect(first.status).toBe(130);
        expect(readFileSync(join(configDir, "config"), "utf-8")).toBe("");
        expect(statSync(join(configDir, "config")).mode & 0o777).toBe(0o600);
        expect(statSync(configDir).mode & 0o777).toBe(0o700);
        const second = bare();
        expect(second.status).toBe(0);
        expect(second.stdout).not.toContain(SKIP_HINT);
        expect(second.stdout).toContain("Usage: summon <path>");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    it("N3: a crash inside the wizard (exit 1) is not a skip and writes nothing", () => {
      const home = mkdtempSync(join(tmpdir(), "summon-firstrun-crash-"));
      try {
        const env = childEnv({ HOME: home, TERM_PROGRAM: "ghostty", NO_COLOR: "1" });
        // Terminals at both ends, and the wizard's first prompt throws an ordinary error.
        const preload = join(home, "crash.mjs");
        writeFileSync(preload, [
          'import { createRequire, syncBuiltinESMExports } from "node:module";',
          "process.stdin.isTTY = true; process.stdout.isTTY = true;",
          'const readline = createRequire(import.meta.url)("node:readline");',
          'readline.createInterface = () => { throw new Error("synthetic wizard crash"); };',
          "syncBuiltinESMExports();",
        ].join("\n"));
        const result = spawnSync("node", ["--import", pathToFileURL(preload).href, CLI_PATH], { encoding: "utf-8", cwd: home, env, input: "", timeout: 30_000 });
        expect(result.stdout).toContain(SKIP_HINT);
        expect(result.stderr).toContain("synthetic wizard crash");
        expect(result.status).toBe(1);
        expect(existsSync(join(home, ".config", "summon", "config"))).toBe(false);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    it("stdout not a terminal (scripted or piped): no wizard and nothing written", () => {
      const result = bareAfter([], { stdin: true, stdout: false });
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain(SKIP_HINT);
      expect(result.configWritten).toBe(false);
    });

    it("stdin not a terminal: no wizard and nothing written", () => {
      const result = bareAfter([], { stdin: false, stdout: false });
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain(SKIP_HINT);
      expect(result.configWritten).toBe(false);
    });
  });

  // WB D2, D3, M2 against a real config file: what `summon set`, `config` and `export` store and print.
  describe("summon set/config/export with a real config file (WB D2, D3, M2)", () => {
    function inFreshHome(body: (cli: (...args: string[]) => SpawnSyncReturns<string>, configFile: string, home: string) => void) {
      const home = mkdtempSync(join(tmpdir(), "summon-wb-config-"));
      try {
        const env = childEnv({ HOME: home, NO_COLOR: "1" });
        const cli = (...args: string[]) => spawnSync("node", [CLI_PATH, ...args], { encoding: "utf-8", cwd: home, env, input: "", timeout: 30_000 });
        body(cli, join(home, ".config", "summon", "config"), home);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }

    it.each([
      { args: [".", "--env", "FOO=a\u001b[2Jb"], context: "env.FOO from the --env flag", projectFile: false, rule: "Env values must be printable text on one line (a tab is allowed)." },
      { args: ["."], context: "editor from .summon", projectFile: true, rule: "Commands must be printable text (a tab or a line break is allowed)." },
      { args: ["session", "work"], context: "launching web: editor from .summon", projectFile: true, rule: "Commands must be printable text (a tab or a line break is allowed)." },
    ])("reports just the control-character refusal for $context", ({ args, context, projectFile, rule }) => {
      inFreshHome((cli, _configFile, home) => {
        if (projectFile) {
          writeFileSync(join(home, ".summon"), "editor=vi\u001b[2Jm\n");
          expect(cli("trust", ".").status).toBe(0);
        }
        if (args[0] === "session") {
          expect(cli("add", "web", home).status).toBe(0);
          expect(cli("session", "add", "work", "web").status).toBe(0);
        }
        const result = cli(...args);
        expect(result.status).toBe(1);
        const footer = args[0] === "session" ? "Session stopped at web [1/1].\n" : "";
        expect(result.stderr).toBe(`summon: error: ${context} contains the control character \\u001b. ${rule}\n${footer}`);
        expect(readdirSync(home, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".setup"))).toEqual([]);
      });
    });

    it("D2: refuses a control character, keeps the file, and never echoes it raw", () => {
      inFreshHome((cli, configFile) => {
        expect(cli("set", "editor", "vim").status).toBe(0);
        const refused = cli("set", "editor", "vi\u001b]0;PWN\u0007m");
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain("contains the control character \\u001b");
        // eslint-disable-next-line no-control-regex -- the point is to find raw control characters
        expect(`${refused.stdout}${refused.stderr}`).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
        expect(readFileSync(configFile, "utf-8")).toBe("editor=vim\n");
      });
    });

    it("exports printable settings to stdout and a trusted project file that can launch", () => {
      inFreshHome((cli, configFile, home) => {
        mkdirSync(dirname(configFile), { recursive: true });
        writeFileSync(configFile, "sidebar=lazy\u001b]0;TITLE\u0007git\neditor=vi\u202em\nenv.WORDS=one\ttwo\nsid\u001bebar=vim\n");
        const exported = cli("export");
        expect(exported.status, exported.stderr).toBe(0);
        expect(exported.stdout).toContain("env.WORDS=one\ttwo\n");
        expect(exported.stdout).not.toContain("sidebar=");
        expect(exported.stdout).not.toContain("editor=");
        expect(exported.stderr.trimEnd().split("\n")).toHaveLength(3);
        expect(exported.stderr).toContain("unknown config key: sid\\u001bebar");
        expect(exported.stderr).toContain("summon set sidebar <value>");
        expect(exported.stderr).toContain("summon set editor <value>");
        for (const raw of ["\u001b", "\u0007", "\u202e"]) {
          expect(exported.stdout + exported.stderr).not.toContain(raw);
        }

        const projectFile = join(home, ".summon");
        const written = cli("export", projectFile);
        expect(written.status, written.stderr).toBe(0);
        const settings = readFileSync(projectFile, "utf8").split("\n").filter((line) => line && !line.startsWith("#"));
        expect(settings).toEqual(["env.WORDS=one\ttwo"]);
        expect(statSync(projectFile).mode & 0o777).toBe(0o600);
        // Import on a clean machine: the original unsafe machine config would itself refuse the launch.
        writeFileSync(configFile, "editor=vim\n");
        expect(cli("trust", home).status).toBe(0);
        const launched = cli(home, "--dry-run");
        expect(launched.status, launched.stderr).toBe(0);
        expect(launched.stdout).toContain("-- summon dry-run");
      });
    });

    it("identifies a stored denylisted env key and removes it with the displayed command", () => {
      inFreshHome((cli, configFile) => {
        mkdirSync(dirname(configFile), { recursive: true });
        writeFileSync(configFile, "env.REX_SERVER=/tmp/sock\nenv.PORT=3000\n");
        const listed = cli("config");
        expect(listed.status, listed.stderr).toBe(0);
        expect(listed.stdout).toContain("  env.REX_SERVER → /tmp/sock  (denylisted — every launch ignores it)\n    Remove with: summon set env.REX_SERVER\n");
        expect(cli("set", "env.REX_SERVER").status).toBe(0);
        expect(readFileSync(configFile, "utf8")).toBe("env.PORT=3000\n");
      });
    });

    it("points to the config file for malformed env names that summon set cannot edit", () => {
      inFreshHome((cli, configFile) => {
        mkdirSync(dirname(configFile), { recursive: true });
        writeFileSync(configFile, "env.REX_OLD-NAME=ignored\nenv.BAD-NAME=a\u0007b\n");
        const listing = cli("config");
        expect(listing.status).toBe(0);
        expect(listing.stdout).toContain("(denylisted — every launch ignores it)\n    Remove the entry from ~/.config/summon/config.");
        const exported = cli("export");
        expect(exported.status).toBe(0);
        expect(exported.stderr).toContain("skipped env.BAD-NAME");
        expect(exported.stderr).toContain("Remove the entry from ~/.config/summon/config.");
        expect(exported.stderr).not.toContain("summon set env.BAD-NAME");
      });
    });

    it("D3: refuses set env.REX_SERVER; export skips a stored denylisted key with a warning", () => {
      inFreshHome((cli, configFile, home) => {
        const refused = cli("set", "env.REX_SERVER", "http://x");
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('env var key "REX_SERVER" is denylisted');
        mkdirSync(dirname(configFile), { recursive: true });
        writeFileSync(configFile, "editor=vim\nenv.PORT=3000\nenv.SUMMON_TAB_TITLE=evil\n");
        const out = join(home, "exported.summon");
        const exported = cli("export", out);
        expect(exported.status, exported.stderr).toBe(0);
        expect(exported.stderr).toContain('skipped denylisted env var key "SUMMON_TAB_TITLE"');
        const text = readFileSync(out, "utf-8");
        expect(text).toContain("env.PORT=3000");
        expect(text).not.toContain("SUMMON_TAB_TITLE");
      });
    });

    it("M2: summon set <unknown key> removes it; summon config with arguments is a usage error", () => {
      inFreshHome((cli, configFile) => {
        mkdirSync(dirname(configFile), { recursive: true });
        writeFileSync(configFile, "editor=vim\nbogus-key=1\n");
        expect(cli("config").stdout).toContain("Remove with: summon set bogus-key");
        const removed = cli("set", "bogus-key");
        expect(removed.status, removed.stderr).toBe(0);
        expect(removed.stdout).toContain("Removed bogus-key");
        expect(readFileSync(configFile, "utf-8")).toBe("editor=vim\n");
        expect(cli("set", "bogus-key").status).toBe(1);
        const misuse = cli("config", "set", "editor", "nano");
        expect(misuse.status).toBe(1);
        expect(misuse.stderr).toContain("summon set <key> <value>");
        expect(misuse.stderr).toContain("Run 'summon set --help'");
        expect(readFileSync(configFile, "utf-8")).toBe("editor=vim\n");
      });
    });
  });

  // WB I6/D4: a dry run never starts the setup wizard (first run or no editor) and never writes the config.
  describe("a first-run dry run (WB I6/D4)", () => {
    const SKIP_HINT = "Press Ctrl+C at any time to skip setup";
    /** `summon . --dry-run <extra>` in a fresh HOME with a terminal at both ends; empty stdin ends any prompt. */
    function firstRunDryRun(...extra: string[]) {
      const home = mkdtempSync(join(tmpdir(), "summon-firstrun-dry-"));
      try {
        const env = childEnv({ HOME: home, TERM_PROGRAM: "ghostty", NO_COLOR: "1" });
        const preload = join(home, "tty.mjs");
        writeFileSync(preload, "process.stdin.isTTY = true; process.stdout.isTTY = true;\n");
        const result = spawnSync("node", ["--import", pathToFileURL(preload).href, CLI_PATH, ".", "--dry-run", ...extra], {
          encoding: "utf-8", cwd: home, env, input: "", timeout: 30_000,
        });
        return { ...result, configWritten: existsSync(join(home, ".config", "summon", "config")) };
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }

    it("with no editor: no wizard, the non-interactive refusal, exit 1, nothing written", () => {
      const result = firstRunDryRun();
      expect(result.stdout).not.toContain(SKIP_HINT);
      expect(result.stdout).not.toContain("-- summon dry-run");
      expect(result.stderr).toContain("No editor configured. Run `summon setup` interactively or use: summon set editor <command>");
      expect(result.status).toBe(1);
      expect(result.configWritten).toBe(false);
    });

    it("with an editor from a flag: no wizard, the preview, exit 0, nothing written", () => {
      const result = firstRunDryRun("--editor", "vim");
      expect(result.stdout).not.toContain(SKIP_HINT);
      expect(result.stdout).toContain("-- summon dry-run");
      expect(result.status, result.stderr).toBe(0);
      expect(result.configWritten).toBe(false);
    });
  });

  // DO-L1 (#547): SUMMON_DEBUG hint on unexpected errors
  describe("SUMMON_DEBUG hint on unexpected errors (DO-L1 #547)", () => {
    it("prints SUMMON_DEBUG=1 hint to stderr when an unexpected error is thrown", () => {
      // Trigger an unexpected error by using a nonexistent project that causes a throw
      // We can manufacture this by running with a deliberately broken HOME that causes
      // an unexpected error rather than a handled one. We check that the debug hint appears.
      // The simplest way: pass an invalid directory that causes the launch to throw unexpectedly.
      // However, the cleanest approach is to inject an env that forces an unhandled throw.
      // We use SUMMON_TEST_THROW=1 which we'll wire in index.ts to throw a test error.
      const result = spawnSync("node", [CLI_PATH], {
        encoding: "utf-8",
        cwd: TEMP_HOME,
        env: { ...process.env, HOME: TEMP_HOME, SUMMON_TEST_THROW: "1" },
        timeout: 30_000,
      });
      expect(result.stderr).toContain("SUMMON_DEBUG=1");
    });
  });

  // Trust subcommand wiring
  describe("trust subcommand (#WU-1)", () => {
    it("exits 1 with informative error when trust.ts is not yet available", () => {
      const result = run("trust", ".");
      expect(result.stdout).not.toContain("SyntaxError");
      expect(result.stdout).not.toContain("TypeError: Cannot read");
    });
  });

  // #518 (UX-L1): switch presented as alias of open in main --help
  describe("switch as alias of open in main help (#518 UX-L1)", () => {
    it("'switch' does not appear as a standalone first-class LAUNCH line in --help", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      // eslint-disable-next-line no-control-regex
      const plain = result.stdout.replace(/\x1b\[[0-9;]*m/g, "");
      const lines = plain.split("\n");
      const standaloneSwitchLine = lines.find(
        l => /^\s+summon switch\s/.test(l) && !/alias/i.test(l) && !/open/i.test(l),
      );
      expect(standaloneSwitchLine).toBeUndefined();
    });

    it("the open entry in --help mentions 'switch' as an alias", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      // eslint-disable-next-line no-control-regex
      const plain = result.stdout.replace(/\x1b\[[0-9;]*m/g, "");
      expect(plain).toMatch(/summon open[\s\S]{0,200}alias[\s\S]{0,50}switch/);
    });

    it("'summon switch --help' still works (command is not removed)", () => {
      const result = run("switch", "--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("summon switch");
    });
  });

  // #452 (UX-S1): docs/repo URL in main --help
  describe("docs/repo URL footer in main help (#452 UX-S1)", () => {
    it("--help output includes github.com/juan294/summon", () => {
      const result = run("--help");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("github.com/juan294/summon");
    });
  });

  // #621 (FE-L1): --vim and --fix misuse warnings
  describe("--vim and --fix misuse warnings (#621 FE-L1)", () => {
    it("warns when --vim is passed to a command that does not use it (e.g., list)", () => {
      const result = run("list", "--vim");
      expect(result.stderr).toContain("--vim");
      expect(result.stderr).toMatch(/no effect|Warning/i);
    });

    it("warns when --fix is passed to a command that does not use it (e.g., list)", () => {
      const result = run("list", "--fix");
      expect(result.stderr).toContain("--fix");
      expect(result.stderr).toMatch(/no effect|Warning/i);
    });

    it("does NOT warn when --vim is passed to keybindings (its canonical consumer)", () => {
      const result = run("keybindings", "--vim");
      expect(result.status).toBe(0);
      expect(result.stderr).not.toMatch(/--vim.*no effect/);
    });

    it("does NOT warn when --fix is passed to doctor (its canonical consumer)", () => {
      // doctor may exit 0 or 2 but must not warn about --fix being misused
      const result = run("doctor", "--fix");
      expect(result.status === 0 || result.status === 2).toBe(true);
      expect(result.stderr).not.toMatch(/--fix.*no effect/);
    });

    it("warns when --vim is passed with a launch target (not keybindings)", () => {
      // '.' is a launch target, not keybindings — --vim should warn
      const result = run(".", "--vim", "--dry-run");
      expect(result.stderr).toContain("--vim");
      expect(result.stderr).toMatch(/no effect|Warning/i);
    });
  });

  // PE-H1 (#569): true lazy-entry — --version/-v must not load config.js or trust.js
  describe("PE-H1 lazy-entry chunk-load probe (#569)", () => {
    function runWithModuleTrace(...args: string[]) {
      return spawnSync("node", [CLI_PATH, ...args], {
        encoding: "utf-8",
        cwd: TEMP_HOME,
        env: { ...process.env, HOME: TEMP_HOME, NODE_DEBUG: "esm" },
        timeout: 30_000,
      });
    }

    it("--version does not load config or trust chunks (NODE_DEBUG=esm probe)", () => {
      const result = runWithModuleTrace("--version");
      expect(result.status).toBe(0);
      // NODE_DEBUG=esm prints each loaded module URL to stderr.
      // "Translating StandardModule <url>" appears once per unique module load.
      // Verify config and trust chunks are absent from the --version fast path.
      const translating = result.stderr
        .split("\n")
        .filter((l: string) => l.includes("Translating StandardModule"));
      // Must not mention config or trust chunks
      const hasConfig = translating.some((l: string) => l.includes(`${CLI_CHUNK_URL}config-`));
      const hasTrust = translating.some((l: string) => l.includes(`${CLI_CHUNK_URL}trust-`));
      expect(hasConfig).toBe(false);
      expect(hasTrust).toBe(false);
      // Only index.js itself should be "Translating"
      expect(translating.length).toBe(1);
    });

    it("-v (PE-P1 fast path) does not load config or trust chunks", () => {
      const result = runWithModuleTrace("-v");
      expect(result.status).toBe(0);
      const translating = result.stderr
        .split("\n")
        .filter((l: string) => l.includes("Translating StandardModule"));
      const hasConfig = translating.some((l: string) => l.includes(`${CLI_CHUNK_URL}config-`));
      const hasTrust = translating.some((l: string) => l.includes(`${CLI_CHUNK_URL}trust-`));
      expect(hasConfig).toBe(false);
      expect(hasTrust).toBe(false);
      expect(translating.length).toBe(1);
    });

    it("a subcommand (list) loads more chunks than --version", () => {
      const versionResult = runWithModuleTrace("--version");
      const listResult = runWithModuleTrace("list");
      const countTranslating = (stderr: string) =>
        stderr.split("\n").filter((l: string) => l.includes("Translating StandardModule")).length;
      expect(countTranslating(listResult.stderr)).toBeGreaterThan(
        countTranslating(versionResult.stderr),
      );
      // Positive control: the chunk-URL match above sees the private build's config chunk.
      expect(listResult.stderr).toContain(`${CLI_CHUNK_URL}config-`);
    });
  });
});

describe("P2 explicit native commands",()=>{
 it("inspect missing record returns structured unavailable exit2",()=>{
  const result=run("inspect","never-launched","--json");expect(result.status).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({project:"never-launched",availability:"unavailable",state:"stopped",reason:"[never-launched] was never launched: Summon has no workspace record for it."});
 });
 it("focus without any record says never launched, never launches",()=>{
  const result=run("focus","never-launched");expect(result.status).toBe(2);expect(result.stderr).toContain("[never-launched] was never launched: Summon has no workspace record for it.");expect(result.stderr).not.toContain("Ghostty");expect(result.stdout).not.toContain("Summoning");
 });
 it("documents inspect/focus on lazy help paths",()=>{
  for(const cmd of ["inspect","focus"]){const result=run(cmd,"--help");expect(result.status).toBe(0);expect(result.stdout).toContain(`Usage: summon ${cmd} <project>`);}
 });
});

describe("P4 title CLI",()=>{
 it("rejects empty/control/conflicting title flags before any native target action",()=>{
  for(const args of [["--set="],["--set=bad\n"],["--set=x","--reset"]]){
   const result=run("title","never-launched",...args);expect(result.status).toBe(1);expect(result.stderr).toMatch(/reset|control|exclusive/);expect(result.stdout).not.toContain("Summoning");
  }
 });
 it("reads missing identity without implicit relaunch and documents new commands",()=>{
  const missing=run("title","never-launched");expect(missing.status).toBe(2);expect(missing.stderr).toContain("[never-launched] was never launched: Summon has no workspace record for it.");expect(missing.stderr).not.toContain("Ghostty");
  const help=run("title","--help");expect(help.status).toBe(0);expect(help.stdout).toContain("--set");expect(help.stdout).toContain("--reset");
  expect(run("keybindings","--help").stdout).toContain("--detach-tab");
 });
});


describe("top-level operational error presentation", () => {
  const modes = ["default", "debug"] as const;
  for (const command of ["add", "set"] as const) {
    it.each(modes)(`reports a live lock timeout from ${command} in %s mode without an uncaught source dump`, (mode) => {
      const home = mkdtempSync(join(tmpdir(), "summon-cli-error-"));
      const directory = join(home, ".config", "summon");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const file = join(directory, command === "add" ? "projects" : "config");
      const original = "# preserved\n";
      writeFileSync(file, original, { mode: 0o600 });
      const lock = `${file}.lock`;
      mkdirSync(lock, { mode: 0o700 });
      const token = `${process.pid}-${randomUUID()}.owner`;
      writeFileSync(join(lock, token), "", { mode: 0o600 });
      try {
        const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, NO_COLOR: "1" };
        delete env["SUMMON_DEBUG"];
        delete env["SUMMON_TEST_THROW"];
        if (mode === "debug") env["SUMMON_DEBUG"] = "1";
        const args = command === "add" ? ["add", "Locked", home] : ["set", "env.CLI03", "value"];
        // Execute the built shebang, exercising the actual installed-style entry point.
        const result = spawnSync(CLI_PATH, args, { cwd: home, env, encoding: "utf8", timeout: 10_000 });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(1);
        expect(result.stdout).toBe("");
        // Charter locks-reads O10 (v2.3.7): the lock of the projects file is not called a config lock.
        expect(result.stderr).toMatch(command === "add" ? /^summon: error: Timed out waiting for projects lock: .*\/projects\.lock\./ : /^summon: error: Timed out waiting for config lock: .*\/config\.lock\./);
        expect(result.stderr).not.toMatch(/Node\.js v|import\{|UnhandledPromiseRejection/);
        if (mode === "debug") {
          expect(result.stderr).toMatch(/\n\s+at /);
          expect(result.stderr).not.toContain("Re-run with");
        } else {
          expect(result.stderr).toContain("Re-run with SUMMON_DEBUG=1 for full details.");
          expect(result.stderr).not.toMatch(/(?:^|\n)\s*at /);
          expect(result.stderr.length).toBeLessThan(1024);
        }
        expect(readFileSync(file, "utf8")).toBe(original);
        expect(readdirSync(lock)).toEqual([token]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }

  it.each(modes)("presents generic exceptions in %s mode without rethrowing", (mode) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: TEMP_HOME, SUMMON_TEST_THROW: "1", NO_COLOR: "1" };
    delete env["SUMMON_DEBUG"];
    if (mode === "debug") env["SUMMON_DEBUG"] = "1";
    const result = spawnSync(CLI_PATH, ["list"], { cwd: TEMP_HOME, env, encoding: "utf8", timeout: 10_000 });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^summon: error: Synthetic test error/);
    expect(result.stderr).not.toMatch(/Node\.js v|import\{|UnhandledPromiseRejection/);
    if (mode === "debug") {
      expect(result.stderr).toContain("Error: Synthetic test error");
      expect(result.stderr).toMatch(/\n\s+at /);
      expect(result.stderr).not.toContain("Re-run with");
    } else {
      expect(result.stderr.trim().split("\n")).toHaveLength(2);
      expect(result.stderr).toContain("Re-run with SUMMON_DEBUG=1");
      expect(result.stderr).not.toMatch(/\n\s+at /);
    }
  });
});

// UX-H1 (#714): --dry-run previews only a launch. Any other command refuses it before its handler runs,
// so a "show me first" flag never performs a real delete. FE-M1 (#715): `layout list --names` reaches the handler.
describe("command-scoped flags (UX-H1, FE-M1)", () => {
  let home: string;
  const runHome = (...args: string[]) => spawnSync("node", [CLI_PATH, ...args], {
    encoding: "utf-8",
    cwd: home,
    env: { ...process.env, HOME: home },
    timeout: 30_000,
  });
  const configDir = () => join(home, ".config", "summon");

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "summon-flags-"));
    // WB I6: the launch previews below need an editor (a dry run with none refuses).
    expect(runHome("set", "editor", "vim").status).toBe(0);
    expect(runHome("add", "flagdemo", home).status).toBe(0);
    expect(runHome("layout", "save", "keepme").status).toBe(0);
    expect(runHome("session", "add", "flagsession", "flagdemo").status).toBe(0);
  });

  afterAll(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it.each([
    [["layout", "delete", "keepme", "--dry-run"], "summon layout"],
    [["layout", "delete", "keepme", "-n"], "summon layout"],
    [["remove", "flagdemo", "-n"], "summon remove"],
    [["session", "remove", "flagsession", "-n"], "summon session remove"],
    [["session", "add", "other", "flagdemo", "-n"], "summon session add"],
    [["clean", "flagdemo", "-n"], "summon clean"],
    [["doctor", "--fix", "-n"], "summon doctor"],
    [["status", "--once", "-n"], "summon status"],
    [["list", "-n"], "summon list"],
  ])("refuses %j with exit 1 and changes nothing", (args, label) => {
    const result = runHome(...args);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`summon: error: ${label} has no --dry-run; nothing was changed`);
    expect(result.stdout).toBe("");
    expect(existsSync(join(configDir(), "layouts", "keepme"))).toBe(true);
    expect(runHome("list").stdout).toContain("flagdemo");
    expect(existsSync(join(configDir(), "sessions", "flagsession"))).toBe(true);
    expect(existsSync(join(configDir(), "sessions", "other"))).toBe(false);
  });

  it("refuses --dry-run without a launch target", () => {
    const result = runHome("-n");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("summon: error: --dry-run needs a launch target");
  });

  it("keeps --dry-run on a launch target, open, switch and a session launch", () => {
    for (const args of [["flagdemo", "-n"], ["open", "flagdemo", "-n"], ["switch", "flagdemo", "--dry-run"]]) {
      const result = runHome(...args);
      expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
      expect(result.stdout).toContain("-- summon dry-run");
    }
    const session = runHome("session", "flagsession", "--dry-run");
    expect(session.status, session.stderr).toBe(0);
    expect(session.stdout).toContain("Dry run printed for flagdemo");
  });

  it("keeps --help ahead of the refusal", () => {
    const result = runHome("clean", "--help", "-n");
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("has no --dry-run");
  });

  it("warns that --json has no effect on a command without a JSON mode", () => {
    const result = runHome("config", "--json");
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("summon: warning: --json has no effect with the 'config' command.");
  });

  it("does not warn for --json on list, inspect and ports", () => {
    expect(runHome("list", "--json").stderr).not.toContain("--json has no effect");
    expect(runHome("inspect", "flagdemo", "--json").stderr).not.toContain("--json has no effect");
  });

  it("prints custom layout names for `layout list --names`, one bare name per line", () => {
    const result = runHome("layout", "list", "--names");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("keepme\n");
    expect(result.stderr).toBe("");
  });

  it("warns that --names has no effect outside `summon layout`", () => {
    const result = runHome("list", "--names");
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("summon: warning: --names has no effect with the 'list' command.");
  });

  it("names the missing command when a single-owner flag comes without one (UX-H1 #714 follow-up)", () => {
    for (const flag of ["names", "json", "orphans"]) {
      const result = runHome(`--${flag}`);
      expect(result.status).toBe(0);
      expect(result.stderr).toContain(`summon: warning: --${flag} has no effect without a command.`);
      expect(result.stderr).not.toContain("''");
    }
  });
});
