/**
 * Client-side resource limits.
 *
 * LIMITS holds the shipped defaults; users can adjust them in the Limits
 * dialog. Chosen values are validated against fixed ranges and persisted in
 * localStorage — they never leave the browser.
 */
export interface LimitsConfig {
  /** Maximum size of one input file, in bytes. */
  maxFileBytes: number;
  /** Maximum combined size of the working set, in bytes. */
  maxCombinedBytes: number;
  /** Maximum number of pages across all sources. */
  maxTotalPages: number;
  /** Maximum wall-clock time per processing operation, in milliseconds. */
  maxProcessingMs: number;
  /** Maximum size of each generated PDF, in bytes. */
  maxOutputBytes: number;
}

export const LIMITS: LimitsConfig = {
  maxFileBytes: 50 * 1024 * 1024,
  maxCombinedBytes: 150 * 1024 * 1024,
  maxTotalPages: 200,
  maxProcessingMs: 60_000,
  maxOutputBytes: 150 * 1024 * 1024,
};

/** Bounds the Limits dialog accepts. */
export const LIMIT_RANGES = {
  maxFileBytes: { min: 1024 * 1024, max: 500 * 1024 * 1024 },
  maxCombinedBytes: { min: 1024 * 1024, max: 2048 * 1024 * 1024 },
  maxTotalPages: { min: 1, max: 2000 },
  maxProcessingMs: { min: 1000, max: 600_000 },
  maxOutputBytes: { min: 1024 * 1024, max: 500 * 1024 * 1024 },
} as const;

const STORAGE_KEY = 'pdf-utility.limits';
const MB = 1024 * 1024;

function badInt(value: unknown): boolean {
  return typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0;
}

/** Validate a config; returns user-readable errors, empty when valid. */
export function validateLimits(config: LimitsConfig): string[] {
  const errors: string[] = [];
  const { maxFileBytes, maxCombinedBytes, maxTotalPages, maxProcessingMs, maxOutputBytes } = config;

  if (
    badInt(maxFileBytes) ||
    maxFileBytes < LIMIT_RANGES.maxFileBytes.min ||
    maxFileBytes > LIMIT_RANGES.maxFileBytes.max
  ) {
    errors.push(
      `Per-file limit must be a whole number between ${LIMIT_RANGES.maxFileBytes.min / MB} and ${LIMIT_RANGES.maxFileBytes.max / MB} MB.`
    );
  }
  if (
    badInt(maxCombinedBytes) ||
    maxCombinedBytes < LIMIT_RANGES.maxCombinedBytes.min ||
    maxCombinedBytes > LIMIT_RANGES.maxCombinedBytes.max
  ) {
    errors.push(
      `Combined limit must be a whole number between ${LIMIT_RANGES.maxCombinedBytes.min / MB} and ${LIMIT_RANGES.maxCombinedBytes.max / MB} MB.`
    );
  }
  if (
    badInt(maxTotalPages) ||
    maxTotalPages < LIMIT_RANGES.maxTotalPages.min ||
    maxTotalPages > LIMIT_RANGES.maxTotalPages.max
  ) {
    errors.push(
      `Page limit must be a whole number between ${LIMIT_RANGES.maxTotalPages.min} and ${LIMIT_RANGES.maxTotalPages.max}.`
    );
  }
  if (!badInt(maxFileBytes) && !badInt(maxCombinedBytes) && maxCombinedBytes < maxFileBytes) {
    errors.push('The combined limit must be at least the per-file limit.');
  }
  if (
    badInt(maxProcessingMs) ||
    maxProcessingMs < LIMIT_RANGES.maxProcessingMs.min ||
    maxProcessingMs > LIMIT_RANGES.maxProcessingMs.max
  ) {
    errors.push('Processing time must be between 1 and 600 seconds (in whole milliseconds).');
  }
  if (
    badInt(maxOutputBytes) ||
    maxOutputBytes < LIMIT_RANGES.maxOutputBytes.min ||
    maxOutputBytes > LIMIT_RANGES.maxOutputBytes.max
  ) {
    errors.push('Output size must be between 1 and 500 MB (in whole bytes).');
  }
  return errors;
}

/** Parse unknown persisted data into a config; null when it is not usable. */
export function parseLimits(raw: unknown): LimitsConfig | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const config: LimitsConfig = {
    maxFileBytes: Number(record.maxFileBytes),
    maxCombinedBytes: Number(record.maxCombinedBytes),
    maxTotalPages: Number(record.maxTotalPages),
    // Preserve settings saved before processing/output limits were introduced.
    maxProcessingMs: record.maxProcessingMs === undefined ? LIMITS.maxProcessingMs : Number(record.maxProcessingMs),
    maxOutputBytes: record.maxOutputBytes === undefined ? LIMITS.maxOutputBytes : Number(record.maxOutputBytes),
  };
  if (validateLimits(config).length > 0) return null;
  return config;
}

/** localStorage-like store, injectable so tests can run in Node. */
export interface LimitsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): LimitsStorage | null {
  try {
    return (globalThis as { localStorage?: LimitsStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** Load the stored config; defaults when absent, unreadable, or invalid. */
export function loadLimits(storage: LimitsStorage | null = browserStorage()): LimitsConfig {
  if (!storage) return LIMITS;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return LIMITS;
    return parseLimits(JSON.parse(raw)) ?? LIMITS;
  } catch {
    return LIMITS;
  }
}

/** Persist a config; invalid values are never written. */
export function saveLimits(config: LimitsConfig, storage: LimitsStorage | null = browserStorage()): void {
  if (validateLimits(config).length > 0) return;
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Storage unavailable (private mode, quota): the session config still applies.
  }
}
