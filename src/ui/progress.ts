/**
 * progress.ts -- transient progress lines on stdout (UX-L2 #519, UX-M1).
 *
 * Shared by both backends: the Ghostty launch spinner and the Rex launch line. Never written to
 * stderr, so the Rex launcher-tab watch (D1) never counts it as something to read.
 */

import { supportsColor } from "./color-support.js";
import { truncate } from "./width.js";

const LAUNCH_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Reserve the glyph, its space and the final column so a progress line cannot wrap. */
export function fitProgressLabel(label: string, width: number): string {
  return truncate(label, width - 3);
}

/**
 * The progress line where nothing animates (`isStaticLaunchSpinner`): whole for a pipe or a file, and cut to the width
 * of a terminal, so a long label cannot wrap there (known issue S4 since v2.3.3: with NO_COLOR it was written whole).
 * Empty when the terminal is too narrow for one character of it.
 */
export function staticProgressLine(label: string, stream: Pick<NodeJS.WriteStream, "isTTY" | "columns"> = process.stdout): string {
  return stream.isTTY ? fitProgressLabel(label, stream.columns || 80) : label;
}

/**
 * N4: a frame wider than the terminal wraps, and "\r" with "\x1b[K" erase only its last row, so the rows above stay.
 * The label is cut to the width at each draw (it follows a resize): the glyph and its space take 2 columns, and the
 * last column stays free so the cursor never wraps.
 */
function frameText(glyph: string, label: string): string {
  const width = process.stdout.columns || 80;
  // Too narrow for the glyph, its space and one character: draw nothing rather than wrap.
  return width < 4 ? "" : `${glyph} ${fitProgressLabel(label, width)}`;
}

/** Returns true when the spinner should run in static (non-animating) mode.
 *  Static: NO_COLOR set, SUMMON_NO_SPINNER set, or stdout is not a TTY. */
export function isStaticLaunchSpinner(): boolean {
  if (!process.stdout.isTTY) return true;
  if (process.env["SUMMON_NO_SPINNER"] !== undefined) return true;
  return !supportsColor();
}

interface Spinner {
  pause(): void;
  resume(): void;
  holds: number;
}

let activeSpinner: Spinner | undefined;

/** Stop animation while the prompt owns stdout. Nested holds release independently. */
export function holdProgress(): () => void {
  const spinner = activeSpinner;
  if (!spinner) return () => {};
  if (spinner.holds++ === 0) spinner.pause();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--spinner.holds === 0 && activeSpinner === spinner) spinner.resume();
  };
}

/** Write a line that stays (on either stream) where the spinner may have drawn a frame: the frame is erased first. */
export function besideProgress(write: () => void): void {
  const release = holdProgress();
  write();
  release();
}

/** Animate the session's current project until its launch settles. */
export async function spinWhile<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (isStaticLaunchSpinner()) {
    const line = staticProgressLine(label);
    if (line) process.stdout.write(`${line}\n`);
    return fn();
  }
  if (activeSpinner) return fn();
  let frame = 0;
  let shown = false;
  let timer: NodeJS.Timeout;
  const spinner = {
    holds: 0,
    resume() {
      timer = setInterval(() => {
        const text = frameText(LAUNCH_SPINNER_FRAMES[frame++ % LAUNCH_SPINNER_FRAMES.length]!, label);
        if (!text) return;
        process.stdout.write(`\r${text}`);
        shown = true;
      }, 80);
    },
    pause() {
      clearInterval(timer);
      if (shown) process.stdout.write("\r\x1b[K");
      shown = false;
    },
  };
  activeSpinner = spinner;
  try {
    spinner.resume();
    return await fn();
  } finally {
    activeSpinner = undefined;
    spinner.pause();
  }
}

/** One transient stdout line: `show` replaces it, `clear` erases it. */
export interface TransientLine {
  show(label: string): void;
  clear(): void;
}

/**
 * A transient status line on stdout, shown only where the launch spinner animates (see
 * `isStaticLaunchSpinner`); elsewhere both calls write nothing. Never written to stderr.
 */
export function transientLine(): TransientLine {
  let shown = false;
  // The spinner of `summon session` would draw over a longer line and leave its end (D1 of the v2.3.11 charter on 826130b).
  let release: (() => void) | undefined;
  return {
    show(label) {
      if (isStaticLaunchSpinner()) return;
      release ??= holdProgress();
      const text = frameText(LAUNCH_SPINNER_FRAMES[0], label);
      const erase = shown ? "\r\x1b[K" : "";
      if (erase || text) process.stdout.write(erase + text);
      shown = text !== "";
    },
    clear() {
      if (shown) process.stdout.write("\r\x1b[K");
      shown = false;
      release?.();
      release = undefined;
    },
  };
}
