import { describe, expect, it } from 'vitest';
import { decryptSeedEnvelope, encryptSeedEnvelope } from './seed-crypto.ts';

const KEY = new Uint8Array(32).fill(0x5a);
const SERVER_SEED = 'neuro-synapse-seed-envelope-test-2026';

describe('AES-256-GCM seed envelope', () => {
  it('round-trips an unrevealed seed using authenticated encryption', () => {
    const envelope = encryptSeedEnvelope(SERVER_SEED, KEY);

    expect(envelope.startsWith('v1.')).toBe(true);
    expect(decryptSeedEnvelope(envelope, KEY)).toBe(SERVER_SEED);
  });

  it('uses a fresh nonce for every encryption', () => {
    const first = encryptSeedEnvelope(SERVER_SEED, KEY);
    const second = encryptSeedEnvelope(SERVER_SEED, KEY);

    expect(first).not.toBe(second);
    expect(decryptSeedEnvelope(first, KEY)).toBe(SERVER_SEED);
    expect(decryptSeedEnvelope(second, KEY)).toBe(SERVER_SEED);
  });

  it('rejects tampering and a wrong key', () => {
    const envelope = encryptSeedEnvelope(SERVER_SEED, KEY);
    const parts = envelope.split('.');
    const tag = parts[2] ?? '';
    parts[2] = (tag[0] === 'A' ? 'B' : 'A') + tag.slice(1);

    expect(() => decryptSeedEnvelope(parts.join('.'), KEY)).toThrow();
    expect(() => decryptSeedEnvelope(envelope, new Uint8Array(32).fill(0x33))).toThrow();
  });

  it('rejects malformed envelopes and invalid keys', () => {
    expect(() => decryptSeedEnvelope('v2.invalid', KEY)).toThrow(TypeError);
    expect(() => encryptSeedEnvelope(SERVER_SEED, new Uint8Array(31))).toThrow(RangeError);
    expect(() => decryptSeedEnvelope('v1.a.b.c', KEY)).toThrow(TypeError);
    expect(() => encryptSeedEnvelope('short', KEY)).toThrow(RangeError);
  });
});
