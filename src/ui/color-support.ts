/**
 * Lazily check whether output written to `stream` may carry ANSI color.
 * Evaluated at call time so that FORCE_COLOR / NO_COLOR changes after module
 * load are respected (e.g. piped output, testing). A stderr writer passes
 * process.stderr, so `summon x 2> file` gets no escape codes while stdout is a
 * terminal, and the reverse (UX-L3 #731).
 *
 * Priority:
 *   - NO_COLOR (non-empty value) → false  (https://no-color.org/)
 *   - FORCE_COLOR=0 or "false"   → false
 *   - FORCE_COLOR, any other value (1, 2, 3, "true", empty) → true
 *   - Otherwise: stream.isTTY
 */
export function supportsColor(stream: { isTTY?: boolean } = process.stdout): boolean {
  if (process.env["NO_COLOR"]) return false;
  const force = process.env["FORCE_COLOR"];
  if (force !== undefined) return force !== "0" && force !== "false";
  return !!stream.isTTY;
}
