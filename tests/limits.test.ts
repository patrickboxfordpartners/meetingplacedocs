import { describe, expect, it } from 'vitest';
import {
  LIMITS,
  LIMIT_RANGES,
  loadLimits,
  parseLimits,
  saveLimits,
  validateLimits,
  type LimitsConfig,
  type LimitsStorage,
} from '../src/lib/limits';

function memoryStorage(): LimitsStorage & { dump(): Map<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    dump: () => map,
  };
}

describe('validateLimits', () => {
  it('accepts the shipped defaults', () => {
    expect(validateLimits(LIMITS)).toEqual([]);
  });

  it('rejects zero, negative, fractional, and non-numeric values', () => {
    expect(validateLimits({ ...LIMITS, maxTotalPages: 0 }).length).toBeGreaterThan(0);
    expect(validateLimits({ ...LIMITS, maxFileBytes: -1 }).length).toBeGreaterThan(0);
    expect(validateLimits({ ...LIMITS, maxCombinedBytes: 12.5 * 1024 * 1024 }).length).toBeGreaterThan(0);
    expect(validateLimits({ ...LIMITS, maxFileBytes: Number.NaN }).length).toBeGreaterThan(0);
  });

  it('rejects values outside the allowed ranges', () => {
    expect(validateLimits({ ...LIMITS, maxFileBytes: 512 * 1024 * 1024 }).length).toBeGreaterThan(0);
    expect(
      validateLimits({ ...LIMITS, maxTotalPages: LIMIT_RANGES.maxTotalPages.max + 1 }).length
    ).toBeGreaterThan(0);
    expect(
      validateLimits({ ...LIMITS, maxFileBytes: LIMIT_RANGES.maxFileBytes.min - 1 }).length
    ).toBeGreaterThan(0);
  });

  it('rejects a combined limit below the per-file limit', () => {
    const errors = validateLimits({ ...LIMITS, maxCombinedBytes: LIMITS.maxFileBytes - 1 });
    expect(errors).toContain('The combined limit must be at least the per-file limit.');
  });

  it('validates processing-time and output-size bounds and non-integers', () => {
    for (const key of ['maxProcessingMs', 'maxOutputBytes'] as const) {
      for (const value of [0, -1, 1.5, NaN, Infinity, LIMIT_RANGES[key].min - 1, LIMIT_RANGES[key].max + 1]) {
        expect(validateLimits({ ...LIMITS, [key]: value }).length).toBeGreaterThan(0);
      }
      expect(validateLimits({ ...LIMITS, [key]: LIMIT_RANGES[key].min })).toEqual([]);
      expect(validateLimits({ ...LIMITS, [key]: LIMIT_RANGES[key].max })).toEqual([]);
    }
  });
});

describe('parseLimits', () => {
  it('parses a valid persisted config', () => {
    expect(parseLimits({ ...LIMITS, maxTotalPages: 150 })).toMatchObject({ maxTotalPages: 150 });
  });

  it('returns null for non-objects, missing keys, and invalid values', () => {
    expect(parseLimits(null)).toBeNull();
    expect(parseLimits('50')).toBeNull();
    expect(parseLimits({ maxFileBytes: LIMITS.maxFileBytes })).toBeNull();
    expect(parseLimits({ ...LIMITS, maxTotalPages: 99999 })).toBeNull();
  });

  it('migrates the previous three-field settings without losing user choices', () => {
    expect(parseLimits({ maxFileBytes: 10 * 1024 * 1024, maxCombinedBytes: 20 * 1024 * 1024, maxTotalPages: 25 }))
      .toEqual({ ...LIMITS, maxFileBytes: 10 * 1024 * 1024, maxCombinedBytes: 20 * 1024 * 1024, maxTotalPages: 25 });
  });
});

describe('loadLimits / saveLimits', () => {
  it('falls back to defaults with no storage', () => {
    expect(loadLimits(null)).toEqual(LIMITS);
  });

  it('falls back to defaults for missing, corrupt, or invalid stored data', () => {
    expect(loadLimits(memoryStorage())).toEqual(LIMITS);
    const corrupt = memoryStorage();
    corrupt.setItem('pdf-utility.limits', '{not json');
    expect(loadLimits(corrupt)).toEqual(LIMITS);
    const invalid = memoryStorage();
    invalid.setItem('pdf-utility.limits', JSON.stringify({ ...LIMITS, maxTotalPages: 0 }));
    expect(loadLimits(invalid)).toEqual(LIMITS);
  });

  it('round-trips a saved config', () => {
    const store = memoryStorage();
    const next: LimitsConfig = {
      ...LIMITS,
      maxFileBytes: 20 * 1024 * 1024,
      maxTotalPages: 300,
      maxProcessingMs: 120_000,
      maxOutputBytes: 75 * 1024 * 1024,
    };
    saveLimits(next, store);
    expect(loadLimits(store)).toEqual(next);
  });

  it('never persists an invalid config', () => {
    const store = memoryStorage();
    saveLimits({ ...LIMITS, maxTotalPages: 0 }, store);
    expect(store.dump().size).toBe(0);
    expect(loadLimits(store)).toEqual(LIMITS);
  });

  it('does not throw when storage is missing', () => {
    expect(() => saveLimits(LIMITS, null)).not.toThrow();
  });
});
