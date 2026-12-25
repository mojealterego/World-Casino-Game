import { describe, expect, it } from 'vitest';
import { ApiError } from './errors.ts';
import { createRequestHash } from './request-hash.ts';

describe('canonical idempotency request hash', () => {
  it('is independent of object insertion order', () => {
    const first = createRequestHash('NEURO_CASCADE_SPIN', {
      betMinor: 1_000,
      metadata: { client: 'mobile', sequence: 4 }
    });
    const second = createRequestHash('NEURO_CASCADE_SPIN', {
      metadata: { sequence: 4, client: 'mobile' },
      betMinor: 1_000
    });

    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it('changes when a semantic request value changes', () => {
    const first = createRequestHash('NEURO_CASCADE_SPIN', { betMinor: 1_000 });
    const second = createRequestHash('NEURO_CASCADE_SPIN', { betMinor: 1_001 });

    expect(first).not.toBe(second);
  });

  it('rejects unsupported values instead of hashing ambiguous JSON', () => {
    expect(() => createRequestHash('TEST_OPERATION', { value: undefined }))
      .toThrow(ApiError);
    expect(() => createRequestHash('TEST_OPERATION', { value: Number.NaN }))
      .toThrow(ApiError);
    expect(() => createRequestHash('TEST_OPERATION', new Date()))
      .toThrow(ApiError);
    expect(() => createRequestHash('TEST_OPERATION', 1n))
      .toThrow(ApiError);
  });

  it('rejects invalid operation identifiers', () => {
    expect(() => createRequestHash('', {})).toThrow(RangeError);
    expect(() => createRequestHash('lowercase', {})).toThrow(RangeError);
    expect(() => createRequestHash('A'.repeat(65), {})).toThrow(RangeError);
  });
});
