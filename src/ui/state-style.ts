import { dim, green, yellow } from "./ansi.js";
import { sym } from "./symbols.js";
import type { WorkspaceState } from "../status-record.js";

/** A workspace state as rows show it; `active-long` is the monitor's `active` with a long uptime. */
export type StyledState = WorkspaceState | "active-long";

/** The one state-to-color table of the monitor, the `summon open` picker, the briefing and `summon ports`. */
export function stateColor(state: StyledState): (s: string) => string {
  switch (state) {
    case "active": return green;
    case "active-long":
    case "partial":
    case "restored": return yellow;
    case "stopped":
    case "unknown": return dim;
  }
}

/** The one state-to-dot table: filled while commands run, half for `restored` (D6), empty otherwise. */
export function stateDot(state: StyledState): string {
  switch (state) {
    case "active":
    case "active-long":
    case "partial": return sym.dotFilled;
    case "restored": return sym.dotHalf;
    case "stopped":
    case "unknown": return sym.dotEmpty;
  }
}

/** The dot in its state's color. */
export function styledDot(state: StyledState): string {
  return stateColor(state)(stateDot(state));
}
