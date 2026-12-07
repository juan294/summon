/**
 * Shared validation utilities for CLI argument parsing.
 *
 * Extracts the common `parseInt + isNaN + range check` pattern
 * into a reusable function.
 */

import { exitWithUsageHint } from "./utils.js";

/** Valid environment variable key name: letters, digits, underscores, starting with letter or underscore. */
export const ENV_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** Valid project name: alphanumeric or _ start, alphanumerics and _.- body, 1-64 chars total. */
export const PROJECT_NAME_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;

/** PROJECT_NAME_RE in words, after "must": every message that refuses a project name says it this way. */
export const PROJECT_NAME_RULE = `start with a letter, digit, or underscore, contain only letters, digits, and "_.-", and be 1-64 chars`;

export function validateProjectNameOrExit(name: string, label = "project name"): void {
  if (!PROJECT_NAME_RE.test(name)) {
    exitWithUsageHint(`${label} must ${PROJECT_NAME_RULE}. Got: "${name}".`);
  }
}

export function sanitizeProjectName(raw: string): string {
  const s = raw
    .replace(/[^a-zA-Z0-9_.-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (s.length === 0) return "project";
  return s.length > 64 ? s.slice(0, 64) : s;
}

/** A menu accepts a whole decimal choice; its caller owns bounds, defaults and back navigation. */
export function parseMenuNumber(input: string): number {
  const choice = input.trim();
  return /^\d+$/.test(choice) ? Number(choice) : NaN;
}

type ParseResult = {
  ok: true;
  value: number;
} | {
  ok: false;
}

/**
 * Parse a string as an integer and validate it falls within [min, max].
 * Returns `{ ok: true, value }` on success, `{ ok: false }` on failure
 * (NaN, out of range, etc.).
 */
export function parseIntInRange(
  raw: string,
  min: number,
  max: number = Number.MAX_SAFE_INTEGER,
): ParseResult {
  const parsed = parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < min || parsed > max) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

/**
 * Parse a string as a float and validate it is positive (> 0).
 * Returns `{ ok: true, value }` on success, `{ ok: false }` on failure
 * (NaN, zero, negative, etc.).
 */
export function parsePositiveFloat(raw: string): ParseResult {
  const parsed = parseFloat(raw);
  if (Number.isNaN(parsed) || parsed <= 0) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

/**
 * Validate a numeric CLI flag at parse time.
 * Exits with a standardized error if invalid.
 * Returns the parsed value on success.
 */
export function validateIntFlag(
  flagName: string,
  value: string,
  min: number,
  max?: number,
): number {
  const result = parseIntInRange(value, min, max);
  if (!result.ok) {
    const rangeDesc = max !== undefined
      ? `an integer between ${min}-${max}`
      : "a positive integer";
    exitWithUsageHint(`--${flagName} must be ${rangeDesc}, got "${value}".`);
  }
  return result.value;
}

/**
 * Validate a positive float CLI flag at parse time.
 * Exits with a standardized error if invalid.
 * Returns the parsed value on success.
 */
export function validateFloatFlag(
  flagName: string,
  value: string,
): number {
  const result = parsePositiveFloat(value);
  if (!result.ok) {
    exitWithUsageHint(`--${flagName} must be a positive number, got "${value}".`);
  }
  return result.value;
}

/** The project argument of a workspace command: exactly one positional (up to `max`), validated. */
export function projectArgOrExit(args: string[], max: number, usage: string): string {
  if (!args[0] || args.length > max) exitWithUsageHint(usage);
  validateProjectNameOrExit(args[0]);
  return args[0];
}

