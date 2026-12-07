/**
 * The dispatch registry's subcommand names (src/index.ts), for code that must not load the entry point (UX-L4).
 * project.test.ts checks this list against the registry, so a new subcommand without an entry here fails the tests.
 */
export const SUBCOMMAND_NAMES: ReadonlySet<string> = new Set([
  "add", "remove", "list", "set", "config", "setup", "completions", "title", "inspect", "focus", "doctor",
  "keybindings", "freeze", "status", "snapshot", "briefing", "ports", "switch", "open", "export", "layout",
  "session", "trust", "clean",
]);
