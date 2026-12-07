import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { cliBuild } from "./fixtures/cli-builds.js";
import { gitSafeEnv } from "./utils.js";

it("distinguishes missing and damaged projects from an empty Git worktree", () => {
  const home = mkdtempSync(join(tmpdir(), "summon-briefing-cli-"));
  try {
    const registry = join(home, ".config", "summon");
    const empty = join(home, "empty");
    const missing = join(home, "missing");
    const damaged = join(home, "damaged");
    const env = { ...gitSafeEnv(), HOME: home, NO_COLOR: "1" };
    mkdirSync(registry, { recursive: true });
    execFileSync("git", ["init", "-q", empty], { env });
    execFileSync("git", ["init", "-q", "-b", "main", damaged], { env });
    writeFileSync(join(damaged, ".git", "refs", "heads", "main"), "a".repeat(40) + "\n");
    writeFileSync(join(registry, "projects"), `empty=${empty}\nmissing=${missing}\ndamaged=${damaged}\n`);
    const output = execFileSync(process.execPath, [cliBuild("unsplit"), "briefing"], {
      encoding: "utf-8", env,
    });
    expect(output.match(/Commit history unavailable/g)).toHaveLength(2);
    expect(output.match(/Working tree status unavailable/g)).toHaveLength(2);
    expect(output.match(/Clean working tree/g)).toHaveLength(1);
    expect(output.match(/No new commits/g)).toHaveLength(1);
    expect(output).not.toContain("All projects clean");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("prints repository text with its control and bidi characters escaped (SE-M1)", () => {
  const home = mkdtempSync(join(tmpdir(), "summon-briefing-cli-"));
  try {
    const registry = join(home, ".config", "summon");
    const repo = join(home, "repo");
    const env = {
      ...gitSafeEnv(), HOME: home, NO_COLOR: "1",
      GIT_AUTHOR_NAME: "Juan", GIT_AUTHOR_EMAIL: "juan@example.com",
      GIT_COMMITTER_NAME: "Juan", GIT_COMMITTER_EMAIL: "juan@example.com",
    };
    mkdirSync(registry, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main\u202Eevil", repo], { env });
    execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "fix: \x1b]0;pwned\x07 a | b"], { env });
    writeFileSync(join(registry, "projects"), `repo=${repo}\n`);
    const output = execFileSync(process.execPath, [cliBuild("unsplit"), "briefing"], { encoding: "utf-8", env });
    // eslint-disable-next-line no-control-regex -- the point is to find raw control characters
    expect(output).not.toMatch(/[\x1b\x07\u202e]/);
    expect(output).toContain("Branch: main\\u202eevil");
    expect(output).toContain("\u2022 fix: \\u001b]0;pwned\\u0007 a | b (you)");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
