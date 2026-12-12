/**
 * Client-side limits for Milestone 1. Not configurable yet (no settings screen) —
 * these are the enforced ceilings, applied at file-add time.
 */
export const LIMITS = {
  maxFileBytes: 50 * 1024 * 1024, // 50 MB per file
  maxCombinedBytes: 150 * 1024 * 1024, // 150 MB combined
  maxPagesPerFile: 100,
  maxTotalPages: 200,
} as const;
