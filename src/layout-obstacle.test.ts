import { afterAll, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = realpathSync(mkdtempSync(join(tmpdir(), "summon-layout-obstacle-")));
vi.mock("./paths.js", async (original) => ({ ...((await original()) as typeof import("./paths.js")), LAYOUTS_DIR: join(HOME, "layouts") }));
const { assertLayoutsWritable, layoutObstacle } = await import("./config.js");

afterAll(() => rmSync(HOME, { recursive: true, force: true }));

// R8 of the v2.3.11 recheck: the builder asked to overwrite a directory, and failed only when it saved.
it("tells what is in the way of a layout before the builder asks anything", () => {
  const at = (name: string): string => join(HOME, "layouts", name);
  expect(layoutObstacle("dev")).toBeUndefined();
  mkdirSync(at("dir"), { recursive: true });
  symlinkSync(at("dir"), at("link"));
  symlinkSync(at("missing"), at("broken"));
  writeFileSync(at("dev"), "editor=vim\n");
  expect(layoutObstacle("dev")).toBeUndefined();
  expect(layoutObstacle("dir")).toBe(`${at("dir")} is a directory, not a file. Move it away, then retry.`);
  expect(layoutObstacle("link")).toBe(`${at("link")} is a symbolic link to a directory (${at("dir")}), not to a file. Replace the link, then retry.`);
  expect(layoutObstacle("broken")).toContain("leads to no file");
});

it("a layouts directory that cannot be written is found before the builder asks anything (N2 of the v2.3.11 final check)", () => {
  const layouts = join(HOME, "layouts");
  mkdirSync(layouts, { recursive: true });
  expect(() => assertLayoutsWritable("new")).not.toThrow();
  chmodSync(layouts, 0o500);
  try {
    expect(() => assertLayoutsWritable("new")).toThrow(`the layouts directory ${layouts} cannot be written (EACCES).`);
    // A link is written at its target.
    expect(() => assertLayoutsWritable("broken")).not.toThrow();
  } finally {
    chmodSync(layouts, 0o700);
  }
});
