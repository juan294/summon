import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "./fixtures/cli-builds.js";
import { writeFakeRex } from "./fixtures/fake-rex.js";
import type { ContextSnapshot } from "./snapshot.js";

// Charter snapshot-git of v2.3.13: `summon snapshot` and `summon briefing` of the bundled CLI over real repositories,
// under a synthetic HOME. A recorded workspace belongs to a fake `rex` without sessions, so no real terminal is asked.
let root = "";
let cli = "";
let count = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "summon-snapshot-cli-")));
  cli = cliBuild("unsplit");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function sandbox() {
  const base = join(root, String(count++));
  const home = join(base, "home");
  const config = join(home, ".config", "summon");
  const bin = join(base, "bin");
  const repo = join(base, "p");
  mkdirSync(config, { recursive: true });
  mkdirSync(bin);
  const env = {
    HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/zsh", TERM_PROGRAM: "ghostty", NO_COLOR: "1",
    GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com",
  };
  const git = (args: string[], input?: string | Buffer) => execFileSync("/usr/bin/git", args, { env, input, encoding: "utf8", maxBuffer: 1 << 28 }).trim();
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: base, encoding: "utf8", input: "", timeout: 25_000, env });
    return { status: result.status, out: result.stdout + result.stderr };
  };
  const stored = (project = "p"): ContextSnapshot => JSON.parse(readFileSync(join(config, "snapshots", `${project}.json`), "utf8")) as ContextSnapshot;
  const briefing = (directory: string) => {
    writeFileSync(join(config, "projects"), `p=${directory}\n`);
    return run("briefing").out;
  };
  /** A repository on `main` with two commits. */
  const commits = () => {
    git(["init", "-q", "-b", "main", repo]);
    for (const subject of ["one", "two"]) git(["-C", repo, "commit", "-q", "--allow-empty", "-m", subject]);
    return repo;
  };
  /** Staged paths that need no file on disk, so a name can be anything Git stores. */
  const stage = (paths: Array<string | Buffer>) => {
    const blob = git(["-C", repo, "hash-object", "-w", "--stdin"], "");
    git(["-C", repo, "update-index", "-z", "--index-info"], Buffer.concat(paths.flatMap((path) => [Buffer.from(`100644 ${blob} 0\t`), Buffer.from(path), Buffer.from([0])])));
  };
  return { base, home, config, bin, repo, env, git, run, stored, briefing, commits, stage };
}

describe("a directory without a working tree", () => {
  it.each(["bare repository", ".git file that names a bare repository"])("saves its branch and commits: %s", (kind) => {
    const { base, repo, git, run, stored, briefing, commits } = sandbox();
    const source = commits();
    const bare = join(base, "q", ".bare");
    git(["clone", "-q", "--bare", source, bare]);
    writeFileSync(join(base, "q", ".git"), "gitdir: ./.bare\n");
    const directory = kind === "bare repository" ? bare : join(base, "q");
    expect(run("snapshot", "save", "p", "--dir", directory)).toEqual({ status: 0, out: "Snapshot saved for p\n" });
    expect(stored().git).toEqual({ branch: "main", dirty: [], recentCommits: git(["-C", repo, "log", "--format=%h %s"]).split("\n") });
    const brief = briefing(directory);
    expect(brief).toContain("Branch: main");
    expect(brief).toContain("2 commits since yesterday");
    expect(brief).not.toContain("unavailable");
  });

  it("a worktree of a bare repository keeps its changed files", () => {
    const { base, git, run, stored, briefing, commits } = sandbox();
    const bare = join(base, "q", ".bare");
    const worktree = join(base, "q", "feature");
    git(["clone", "-q", "--bare", commits(), bare]);
    git(["-C", bare, "worktree", "add", "-q", worktree]);
    writeFileSync(join(worktree, "changed.txt"), "");
    expect(run("snapshot", "save", "p", "--dir", worktree).status).toBe(0);
    expect(stored().git).toMatchObject({ branch: "feature", dirty: ["changed.txt"] });
    expect(briefing(worktree)).toContain("1 modified file (uncommitted)");
  });

  it.each(["repository", "subdirectory", "linked worktree", "submodule", "separate Git directory"])("a working tree that a wrong setting calls bare is no clean one: %s", (kind) => {
    const { base, repo, git, run, stored, briefing, commits } = sandbox();
    commits();
    let directory = repo;
    if (kind === "linked worktree") {
      directory = join(base, "linked");
      git(["-C", repo, "worktree", "add", "-q", directory]);
      git(["-C", repo, "config", "extensions.worktreeConfig", "true"]);
    } else if (kind === "submodule" || kind === "separate Git directory") {
      directory = join(base, "above", "sub");
      const above = join(base, "above");
      git(["init", "-q", above]);
      if (kind === "submodule") git(["-C", above, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub"]);
      else git(["clone", "-q", "--separate-git-dir", join(base, "store"), repo, directory]);
    } else if (kind === "subdirectory") mkdirSync(directory = join(repo, "part"));
    writeFileSync(join(directory, "changed.txt"), "");
    expect(run("snapshot", "save", "p", "--dir", directory).status).toBe(0);
    const good = stored();
    expect(good.git.dirty).toEqual([kind === "subdirectory" ? "part/" : "changed.txt"]);
    git(["-C", kind === "linked worktree" ? repo : directory, "config", "core.bare", "true"]);
    expect(git(["-C", directory, "rev-parse", "--is-bare-repository"])).toBe("true");
    expect(run("snapshot", "save", "p", "--dir", directory)).toEqual({ status: 1, out: expect.stringContaining("Could not read Git status") });
    expect(stored()).toEqual(good);
    expect(briefing(directory)).toContain("Working tree status unavailable");
  });

  it("a bare repository that keeps an index, as for dotfiles, is saved", () => {
    const { base, home, git, run, stored, briefing, commits } = sandbox();
    const bare = join(base, "dotfiles.git");
    git(["clone", "-q", "--bare", commits(), bare]);
    writeFileSync(join(home, ".profile"), "");
    git([`--git-dir=${bare}`, `--work-tree=${home}`, "add", ".profile"]);
    expect(existsSync(join(bare, "index"))).toBe(true);
    expect(run("snapshot", "save", "p", "--dir", bare).status).toBe(0);
    expect(stored().git).toMatchObject({ branch: "main", dirty: [] });
    expect(briefing(bare)).toContain("Clean working tree");
  });

  it("still saves nothing when Git fails in a real working tree", () => {
    const { config, repo, run, commits } = sandbox();
    commits();
    writeFileSync(join(repo, ".git", "index"), "damaged");
    expect(run("snapshot", "save", "p", "--dir", repo)).toEqual({ status: 1, out: expect.stringContaining("Could not read Git status") });
    expect(existsSync(join(config, "snapshots"))).toBe(false);
  });
});

it("saves nothing when Git answers without an error and without a branch", () => {
  const { bin, config, repo, run, commits } = sandbox();
  commits();
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  expect(run("snapshot", "save", "p", "--dir", repo)).toEqual({ status: 1, out: expect.stringContaining("Could not read the Git branch") });
  expect(existsSync(join(config, "snapshots"))).toBe(false);
});

it("says that a directory on another mount is not a repository", () => {
  const { run } = sandbox();
  expect(run("snapshot", "save", "p", "--dir", "/dev")).toEqual({ status: 0, out: "No git repo found in /dev\n" });
});

describe("a branch without a commit", () => {
  it.each(["new repository", "new bare repository", "orphan branch"])("is a normal state: %s", (kind) => {
    const { repo, git, run, briefing, commits } = sandbox();
    if (kind !== "orphan branch") git(["init", "-q", "-b", "fresh", ...(kind === "new bare repository" ? ["--bare"] : []), repo]);
    else {
      commits();
      git(["-C", repo, "checkout", "-q", "--orphan", "fresh"]);
    }
    expect(run("snapshot", "save", "p", "--dir", repo)).toEqual({ status: 0, out: "Snapshot skipped for p. The current branch has no commits yet.\n" });
    const brief = briefing(repo);
    expect(brief).toContain("Branch: fresh");
    expect(brief).toContain("No new commits");
    expect(brief).toContain("All projects clean");
  });
});

describe("more changed files than fit", () => {
  it("names the size of the snapshot, and the briefing counts the files", () => {
    const { repo, run, briefing, commits, stage } = sandbox();
    commits();
    stage(Array.from({ length: 28_000 }, (_, i) => `directory/a-file-with-a-long-name-${String(i).padStart(6, "0")}.txt`));
    expect(run("snapshot", "save", "p", "--dir", repo)).toEqual({ status: 1, out: expect.stringContaining("It exceeds the 1048576-byte limit.") });
    expect(briefing(repo)).toContain("28000 modified files (uncommitted)");
  });

  it("does not call an output past the read limit a Git access problem", () => {
    const { bin, repo, run, briefing, commits } = sandbox();
    commits();
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" status "*) exec /usr/bin/head -c 20000000 /dev/zero ;; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
    const saved = run("snapshot", "save", "p", "--dir", repo);
    expect(saved).toEqual({ status: 1, out: expect.stringContaining("exceeds the 1048576-byte limit") });
    expect(saved.out).not.toContain("Git access");
    const brief = briefing(repo);
    expect(brief).toContain("Too many modified files to count");
    expect(brief).not.toContain("unavailable");
    expect(brief).not.toContain("clean");
  });
});

it("reads commits the same way whatever the user's Git display settings are", () => {
  const { base, home, repo, git, run, stored, briefing, commits } = sandbox();
  const gpg = join(base, "gpg");
  writeFileSync(gpg, `#!/bin/sh
case " $* " in
  *" --verify "*) echo "gpg: Good signature from Ada" >&2; echo "[GNUPG:] GOODSIG 0123456789ABCDEF Ada" ;;
  *) /bin/cat >/dev/null; printf '\\n[GNUPG:] SIG_CREATED \\n' >&2; printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nabc\\n-----END PGP SIGNATURE-----\\n' ;;
esac
`, { mode: 0o755 });
  commits();
  git(["-C", repo, "-c", `gpg.program=${gpg}`, "commit", "-q", "-S", "--allow-empty", "-m", "signed Ω"]);
  git(["-C", repo, "tag", "v1"]);
  expect(run("snapshot", "save", "p", "--dir", repo).status).toBe(0);
  const plain = stored().git;
  const brief = briefing(repo);
  expect(brief).toContain("\u2022 signed Ω (you)");
  writeFileSync(join(home, ".gitconfig"), `[log]\n\tshowSignature = true\n\tdecorate = full\n\tabbrevCommit = false\n[color]\n\tui = always\n[format]\n\tpretty = fuller\n[pager]\n\tlog = sed s/^/paged/\n[i18n]\n\tlogOutputEncoding = ISO-8859-7\n[gpg]\n\tprogram = ${gpg}\n`);
  expect(run("snapshot", "save", "p", "--dir", repo).status).toBe(0);
  expect(stored().git).toEqual(plain);
  expect(briefing(repo)).toBe(brief);
});

it("keeps names that are not valid UTF-8 distinct and printable", () => {
  const { repo, run, stored, commits, stage } = sandbox();
  commits();
  stage([Buffer.from("caf\xe8.txt", "latin1"), Buffer.from("caf\xe9.txt", "latin1"), Buffer.from('q"\\\xe9', "latin1"), "caf\u00e9.txt", 'a"b\\c']);
  expect(run("snapshot", "save", "p", "--dir", repo).status).toBe(0);
  expect([...stored().git.dirty].sort()).toEqual(['"caf\\350.txt"', '"caf\\351.txt"', '"q\\"\\\\\\351"', 'a"b\\c', "caf\u00e9.txt"].sort());
  expect(run("snapshot", "show", "p").out).toContain('"caf\\350.txt"');
});

describe("a snapshot that cannot be removed or written", () => {
  function saved() {
    const box = sandbox();
    box.commits();
    expect(box.run("snapshot", "save", "p", "--dir", box.repo).status).toBe(0);
    const directory = join(box.config, "snapshots");
    return { ...box, directory, file: join(directory, "p.json") };
  }

  it("clear says so and exits 1", () => {
    const { directory, file, run } = saved();
    chmodSync(directory, 0o500);
    try {
      expect(run("snapshot", "clear", "p")).toEqual({ status: 1, out: expect.stringMatching(/^summon: error: Could not remove the snapshot of p\. .*p\.json.*EACCES/) });
      expect(existsSync(file)).toBe(true);
    } finally {
      chmodSync(directory, 0o700);
    }
    expect(run("snapshot", "clear", "p")).toEqual({ status: 0, out: "Snapshot cleared for p\n" });
    expect(run("snapshot", "clear", "p")).toEqual({ status: 0, out: "No snapshot found for p\n" });
  });

  it("clear removes a link that leads nowhere", () => {
    const { base, directory, file, run } = saved();
    rmSync(file);
    symlinkSync(join(base, "nowhere"), file);
    expect(run("snapshot", "clear", "p")).toEqual({ status: 0, out: "Snapshot cleared for p\n" });
    expect(readdirSync(directory)).toEqual([]);
  });

  // unlink refuses a directory with EPERM on macOS and with EISDIR on Linux, where CI runs this suite.
  it.runIf(process.platform === "darwin")("clear names a directory in the way", () => {
    const { file, run } = saved();
    rmSync(file);
    mkdirSync(file);
    expect(run("snapshot", "clear", "p")).toEqual({ status: 1, out: expect.stringContaining(`${file} is a directory`) });
  });

  it("a file in place of the snapshots directory gets a readable message", () => {
    const { directory, repo, run } = saved();
    rmSync(directory, { recursive: true });
    writeFileSync(directory, "");
    for (const args of [["save", "p", "--dir", repo], ["show", "p"], ["clear", "p"]]) {
      expect(run("snapshot", ...args)).toEqual({ status: 1, out: expect.stringContaining(`${directory} is not a directory`) });
    }
  });

  it("a write that fails leaves no temporary file and keeps the last snapshot", () => {
    const { directory, file, repo, env, base } = saved();
    const before = readFileSync(file);
    const result = spawnSync("/bin/sh", ["-c", 'ulimit -f 0; exec "$0" "$@"', process.execPath, cli, "snapshot", "save", "p", "--dir", repo], { cwd: base, encoding: "utf8", env });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("EFBIG");
    expect(readdirSync(directory)).toEqual(["p.json"]);
    expect(readFileSync(file)).toEqual(before);
  });
});

it("a save without --layout takes the layout of the workspace record, then that of the snapshot it replaces", () => {
  const { config, repo, run, stored, commits } = sandbox();
  commits();
  const save = (...args: string[]) => {
    expect(run("snapshot", "save", "p", "--dir", repo, ...args)).toEqual({ status: 0, out: "Snapshot saved for p\n" });
    return stored().layout;
  };
  expect(save()).toBe("unknown");
  expect(save("--layout", "pair")).toBe("pair");
  expect(save()).toBe("pair");
  mkdirSync(join(config, "status"), { recursive: true });
  writeFileSync(join(config, "status", "p.json"), JSON.stringify({ version: 1, project: "p", directory: repo, pid: 1, startedAt: new Date().toISOString(), layout: "full", panes: ["editor"], source: "summon" }));
  expect(save()).toBe("full");
  expect(save("--layout", "cli")).toBe("cli");
});

it.each([
  ["inspect", ["inspect", "p"]],
  ["inspect --json", ["inspect", "p", "--json"]],
  ["focus", ["focus", "p"]],
  ["title", ["title", "p"]],
])("%s says on stderr that it recorded the end of the workspace, as status does", (name, args) => {
  const { base, bin, config, repo, env, stored, commits } = sandbox();
  commits();
  writeFakeRex(join(bin, "rex"), `const a = process.argv.slice(2);
if (a.includes("ls")) console.log(JSON.stringify({ sessions: [] }));
else process.exit(1);
`);
  const id = (kind: string, n: number) => `${kind}:0000aaaa-0000-0000-0000-00000000000${n}`;
  mkdirSync(join(config, "status"), { recursive: true });
  const record = join(config, "status", "p.json");
  writeFileSync(record, JSON.stringify({
    version: 1, project: "p", directory: repo, pid: 1, startedAt: new Date().toISOString(), layout: "minimal", panes: ["editor"], source: "summon",
    launchId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", backend: "rex",
    rex: { server: `unix://${base}/s.sock`, hostId: "host-1", sessionId: id("session", 1), windowId: id("window", 2), rootBlockId: id("block", 3), blocks: [{ name: "editor", blockId: id("block", 3), label: "editor" }] },
  }));
  const run = () => spawnSync(process.execPath, [cli, ...args], { cwd: base, encoding: "utf8", input: "", timeout: 25_000, env: { ...env, REX_BIN_DIR: bin } });
  const first = run();
  expect((JSON.parse(readFileSync(record, "utf8")) as { endedAt?: string }).endedAt).toBeDefined();
  expect(first.stderr).toContain(`summon: note: p: workspace ended outside Summon; snapshot saved ${stored().timestamp}\n`);
  expect(first.stdout).not.toContain("ended outside Summon");
  if (name === "inspect --json") expect(JSON.parse(first.stdout)).toMatchObject({ project: "p", state: "stopped" });
  expect(first.status).toBe(2);
  expect(run().stderr).not.toContain("ended outside Summon");
});

it("open says on stderr that it recorded the end of a workspace that was still running in its list", () => {
  const { base, bin, config, repo, env, stored, commits } = sandbox();
  commits();
  const id = (kind: string, n: number) => `${kind}:0000aaaa-0000-0000-0000-00000000000${n}`;
  const ended = join(base, "ended");
  // The session is there for the list and gone after it.
  writeFakeRex(join(bin, "rex"), `const fs = require("node:fs"); const a = process.argv.slice(2);
const there = !fs.existsSync(${JSON.stringify(ended)});
if (a.includes("ls")) console.log(JSON.stringify({ sessions: there ? [{ session_id: ${JSON.stringify(id("session", 1))}, label: "p" }] : [] }));
else if (a.includes("session.view") && there) {
  fs.writeFileSync(${JSON.stringify(ended)}, "");
  console.log(JSON.stringify({ session_id: ${JSON.stringify(id("session", 1))}, label: "p", revision: 1, windows: [{ window_id: ${JSON.stringify(id("window", 2))}, label: "p", layers: [{ layer_id: "l", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: [{ block_id: ${JSON.stringify(id("block", 3))}, host_id: "host-1" }] }] }] }));
} else process.exit(1);
`);
  mkdirSync(join(config, "status"), { recursive: true });
  writeFileSync(join(config, "projects"), `p=${repo}\n`);
  const record = join(config, "status", "p.json");
  writeFileSync(record, JSON.stringify({
    version: 1, project: "p", directory: repo, pid: 1, startedAt: new Date().toISOString(), layout: "minimal", panes: ["editor"], source: "summon", backend: "rex",
    launchId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    rex: { server: `unix://${base}/s.sock`, hostId: "host-1", sessionId: id("session", 1), windowId: id("window", 2), rootBlockId: id("block", 3), blocks: [{ name: "editor", blockId: id("block", 3), label: "editor" }] },
  }));
  const run = spawnSync(process.execPath, [cli, "open", "p"], { cwd: base, encoding: "utf8", input: "", timeout: 25_000, env: { ...env, REX_BIN_DIR: bin } });
  expect((JSON.parse(readFileSync(record, "utf8")) as { endedAt?: string }).endedAt).toBeDefined();
  expect(run.stderr).toContain(`summon: note: p: workspace ended outside Summon; snapshot saved ${stored().timestamp}\n`);
  expect(run.status).toBe(2);
});

it("asks Git for messages in one language, because they decide what a failure means", () => {
  const { bin, base, repo, env, commits } = sandbox();
  commits();
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$LC_ALL" >> '${base}/languages'\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  const result = spawnSync(process.execPath, [cli, "snapshot", "save", "p", "--dir", repo], { cwd: base, encoding: "utf8", input: "", timeout: 25_000, env: { ...env, LC_ALL: "es_ES.UTF-8" } });
  expect(result.status, result.stderr).toBe(0);
  expect(new Set(readFileSync(join(base, "languages"), "utf8").trim().split("\n"))).toEqual(new Set(["C"]));
});

/** Two registered projects, each with an ended Rex workspace that no read has ended yet. `slowGit`: Git takes the five seconds of one read for the first. */
function twoEnded({ slowGit }: { slowGit: boolean }) {
  const { base, bin, config, git, env, stored } = sandbox();
  const names = ["a", "b"];
  writeFakeRex(join(bin, "rex"), `const a = process.argv.slice(2);
if (a.includes("ls")) console.log(JSON.stringify({ sessions: [] }));
else process.exit(1);
`);
  if (slowGit) writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$2 $3" in ${join(base, "a")}\\ rev-parse|${join(base, "a")}\\ status) sleep 2.6;; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  mkdirSync(join(config, "status"), { recursive: true });
  writeFileSync(join(config, "projects"), names.map((name) => `${name}=${join(base, name)}\n`).join(""));
  const record = (name: string) => join(config, "status", `${name}.json`);
  for (const [index, name] of names.entries()) {
    git(["init", "-q", "-b", "main", join(base, name)]);
    git(["-C", join(base, name), "commit", "-q", "--allow-empty", "-m", "one"]);
    // Not trusted, so the launch stops before it asks a terminal for anything.
    writeFileSync(join(base, name, ".summon"), "panes=1\n");
    const id = (kind: string, n: number) => `${kind}:0000aaaa-0000-0000-000${index}-00000000000${n}`;
    writeFileSync(record(name), JSON.stringify({
      version: 1, project: name, directory: join(base, name), pid: 1, startedAt: new Date().toISOString(), layout: "minimal", panes: ["editor"], source: "summon", backend: "rex",
      launchId: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
      rex: { server: `unix://${base}/s.sock`, hostId: "host-1", sessionId: id("session", 1), windowId: id("window", 2), rootBlockId: id("block", 3), blocks: [{ name: "editor", blockId: id("block", 3), label: "editor" }] },
    }));
  }
  const run = (input: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: base, encoding: "utf8", input, timeout: 25_000, env: { ...env, REX_BIN_DIR: bin } });
  const ended = (name: string) => (JSON.parse(readFileSync(record(name), "utf8")) as { endedAt?: string }).endedAt !== undefined;
  return { config, stored, run, ended };
}

it("a workspace whose end had no Git time in the list is ended before open launches it again", { timeout: 30_000 }, () => {
  const { stored, run, ended } = twoEnded({ slowGit: true });
  const opened = run("2\n", "open");
  expect(opened.stdout).toMatch(/^ {2}2 .* b +stopped/m);
  expect(opened.stderr).toContain("This project has a .summon file.");
  expect(ended("a")).toBe(true);
  expect(ended("b")).toBe(true);
  expect(opened.stderr).toContain(`summon: note: b: workspace ended outside Summon; snapshot saved ${stored("b").timestamp}\n`);
  expect(stored("b").git.dirty).toEqual([".summon"]);
});

// Recheck finding G8 of v2.3.13: a later launch of the other project by its name would drop its snapshot.
it.each([["another project is chosen", "1\n"], ["nothing is chosen", ""]])("open names the workspace whose snapshot waits when %s", { timeout: 30_000 }, (_case, input) => {
  const { run, ended } = twoEnded({ slowGit: true });
  const opened = run(input, "open");
  expect(opened.stdout).toMatch(/^ {2}2 .* b +stopped/m);
  expect(opened.stderr.match(/note: b: .* its snapshot waits for the next status read, .* Run summon inspect b before you launch it again\.\n/g)).toHaveLength(1);
  expect(opened.stderr).not.toContain("note: a: workspace ended outside Summon; its snapshot waits");
  expect(ended("b")).toBe(false);
});

// Review finding G2 of v2.3.13: the launch that follows replaces the record, and then no snapshot can be made.
it.each(["briefing", "ports"])("%s names the workspace whose snapshot waits, with the command that saves it", { timeout: 30_000 }, (command) => {
  const { stored, run, ended } = twoEnded({ slowGit: true });
  expect(run("", command).stderr).toContain("summon: note: b: workspace ended outside Summon; its snapshot waits for the next status read, because Git was slow in this one. Run summon inspect b before you launch it again.\n");
  expect(ended("b")).toBe(false);
  run("", "inspect", "b");
  expect(ended("b")).toBe(true);
  expect(stored("b").git.dirty).toEqual([".summon"]);
});

// Review finding G7 of v2.3.13.
it("open tries a snapshot that cannot be written once for each workspace", () => {
  const { config, run, ended } = twoEnded({ slowGit: false });
  mkdirSync(join(config, "snapshots"), { mode: 0o500 });
  const opened = run("2\n", "open");
  expect(opened.stderr).toContain("This project has a .summon file.");
  expect(opened.stderr.match(/note: b: workspace ended outside Summon; snapshot failed: EACCES/g)).toHaveLength(1);
  expect(ended("b")).toBe(false);
});
