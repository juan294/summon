/**
 * progress.ts -- transient progress lines on stdout (UX-L2 #519, UX-M1).
 *
 * Shared by both backends: the Ghostty launch spinner and the Rex launch line. Never written to
 * stderr, so the Rex launcher-tab watch (D1) never counts it as something to read.
 */

import { supportsColor } from "./color-support.js";

const LAUNCH_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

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

/** Animate the session's current project until its launch settles. */
export async function spinWhile<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (isStaticLaunchSpinner()) {
    process.stdout.write(`${label}\n`);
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
        process.stdout.write(`\r${LAUNCH_SPINNER_FRAMES[frame++ % LAUNCH_SPINNER_FRAMES.length]} ${label}`);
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
  return {
    show(label) {
      if (isStaticLaunchSpinner()) return;
      process.stdout.write(`${shown ? "\r\x1b[K" : ""}${LAUNCH_SPINNER_FRAMES[0]} ${label}`);
      shown = true;
    },
    clear() {
      if (!shown) return;
      process.stdout.write("\r\x1b[K");
      shown = false;
    },
  };
}
