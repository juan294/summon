/** Thrown when Ghostty fails to open a new tab for a workspace launch.
 *  Recoverable for multi-project sessions: callers may skip and continue. */
export class TabOpenError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TabOpenError";
  }
}

/**
 * A user-facing refusal whose message is complete (an untrusted or refused `.summon`, a refused session file, a restart
 * that Rex refused): it is printed as one `summon: error:` line, without the debug hint.
 */
export class SummonError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SummonError";
  }
}

/** A project whose lock or status files would keep its launch from being recorded: `summon session` skips it and goes on. */
export class ProjectBlockedError extends SummonError {
  constructor(message: string) {
    super(message);
    this.name = "ProjectBlockedError";
  }
}
