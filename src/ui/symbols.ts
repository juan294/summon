/**
 * Canonical glyph vocabulary for summon UI output.
 * Use these symbols consistently across all commands to ensure
 * a uniform visual language regardless of color support.
 */
export const sym = {
  ok: "✓",     // U+2713 — success / pass
  warn: "⚠",   // U+26A0 — warning
  fail: "✗",   // U+2717 — failure
  info: "·",   // middle dot — informational
  bullet: "•", // U+2022 — list item
  // UX-M2 (#601): workspace state dots — shared across monitor, ports, briefing, sessions
  dotFilled: "●", // U+25CF — active / running workspace
  dotEmpty:  "○", // U+25CB — stopped / unknown workspace
  dotHalf:   "◐", // U+25D0 — restored workspace: its session is back, its commands are not running (D6)
} as const;
