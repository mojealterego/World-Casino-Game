import { describe, expect, it } from 'vitest';
import {
  DeterministicByteStream,
  buildReverseHashChain,
  bytesToHex,
  hmacSha256Hex,
  sha256Hex,
  sha256Bytes,
  utf8ToBytes,
  verifyServerSeedCommitment,
} from './provablyFair';

describe('SHA-256', () => {
  it('matches the FIPS/RFC known vector for an empty message', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('matches the known vector for abc', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('matches the standard quick-brown-fox SHA-256 vector', () => {
    expect(sha256Hex('The quick brown fox jumps over the lazy dog')).toBe(
      'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592',
    );
  });

  it('handles padding boundaries and multi-block input', () => {
    const vectors = [
      [55, '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318'],
      [56, 'b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a'],
      [63, '7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34'],
      [64, 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb'],
      [100, '2816597888e4a0d3a36b82b83316ab32680eb8f00f8cd3b904d681246d285a0e'],
    ] as const;

    for (const [length, expected] of vectors) {
      expect(sha256Hex('a'.repeat(length))).toBe(expected);
    }
  });

  it('does not mutate the input bytes', () => {
    const input = utf8ToBytes('abc');
    const before = input.slice();

    sha256Bytes(input);

    expect(input).toEqual(before);
  });
});

describe('HMAC-SHA-256', () => {
  it('matches the standard quick-brown-fox test vector', () => {
    expect(
      hmacSha256Hex('key', 'The quick brown fox jumps over the lazy dog'),
    ).toBe(
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    );
  });

  it('handles keys longer than the 64-byte SHA-256 block size', () => {
    const key = 'a'.repeat(100);
    const message = 'long-key-path';

    // Expected value is pinned as a regression vector from an independent
    // RFC 2104-compatible HMAC-SHA-256 implementation.
    expect(hmacSha256Hex(key, message)).toBe(
      '3f08c2e8993dc8e791abf9f44192777588a2514b1238cfee7e753f225195f29d',
    );
  });
});

describe('encoding helpers', () => {
  it('encodes UTF-8 and produces lowercase hexadecimal', () => {
    expect(new TextDecoder().decode(utf8ToBytes('Zażółć'))).toBe('Zażółć');
    expect(bytesToHex(new Uint8Array([0, 15, 16, 255]))).toBe('000f10ff');
  });
});

describe('server seed commitment', () => {
  it('accepts a matching hash and uppercase hexadecimal', () => {
    const commitment = sha256Hex('server-seed');

    expect(verifyServerSeedCommitment('server-seed', commitment)).toBe(true);
    expect(verifyServerSeedCommitment('server-seed', commitment.toUpperCase())).toBe(true);
  });

  it('rejects a mismatch, malformed hash and empty server seed', () => {
    expect(verifyServerSeedCommitment('server-seed', '0'.repeat(64))).toBe(false);
    expect(verifyServerSeedCommitment('server-seed', 'not-a-hash')).toBe(false);
    expect(verifyServerSeedCommitment('', sha256Hex(''))).toBe(false);
  });
});

describe('reverse hash chain', () => {
  it('preserves reverse ordering and returns the requested length', () => {
    const terminalSeed = 'terminal-seed';
    const chain = buildReverseHashChain(terminalSeed, 3);

    const last = sha256Hex(terminalSeed);
    const middle = sha256Hex(last);
    const first = sha256Hex(middle);

    expect(chain).toEqual([first, middle, last]);
  });

  it('accepts an empty chain and rejects invalid or excessive lengths', () => {
    expect(buildReverseHashChain('terminal-seed', 0)).toEqual([]);
    expect(() => buildReverseHashChain('terminal-seed', -1)).toThrow(RangeError);
    expect(() => buildReverseHashChain('terminal-seed', 1.5)).toThrow(RangeError);
    expect(() => buildReverseHashChain('terminal-seed', 100_001)).toThrow(RangeError);
  });
});

describe('DeterministicByteStream', () => {
  it('matches the published stream serialization regression vector', () => {
    const stream = new DeterministicByteStream('server-seed', 'client-seed', 7);

    expect(bytesToHex(stream.nextBytes(32))).toBe(
      '11d52cc1f80611aa1234ea30f07dd78905ad1d409880426fb6d3654422cfe1f0',
    );
  });

  it('reproduces identical bytes for identical seeds and nonce', () => {
    const first = new DeterministicByteStream('server-seed', 'client-seed', 7);
    const second = new DeterministicByteStream('server-seed', 'client-seed', 7);

    expect(first.nextBytes(128)).toEqual(second.nextBytes(128));
  });

  it('is invariant to how the caller splits byte reads', () => {
    const whole = new DeterministicByteStream('server-seed', 'client-seed', 7);
    const chunked = new DeterministicByteStream('server-seed', 'client-seed', 7);

    const expected = whole.nextBytes(97);
    const actual = new Uint8Array(97);
    actual.set(chunked.nextBytes(5), 0);
    actual.set(chunked.nextBytes(28), 5);
    actual.set(chunked.nextBytes(64), 33);

    expect(actual).toEqual(expected);
  });

  it('changes the stream when the nonce changes', () => {
    const first = new DeterministicByteStream('server-seed', 'client-seed', 7);
    const second = new DeterministicByteStream('server-seed', 'client-seed', 8);

    expect(first.nextBytes(32)).not.toEqual(second.nextBytes(32));
  });

  it('returns a float in [0, 1)', () => {
    const stream = new DeterministicByteStream('server-seed', 'client-seed', 1);
    const value = stream.nextFloat();

    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThan(1);
  });

  it('uses the pinned unbiased bounded-integer mapping', () => {
    const stream = new DeterministicByteStream('server-seed', 'client-seed', 7);

    expect(stream.nextInt(10)).toBe(7);
  });

  it('returns bounded integers for non-power-of-two and full 32-bit ranges', () => {
    const stream = new DeterministicByteStream('server-seed', 'client-seed', 2);

    for (let i = 0; i < 2_000; i += 1) {
      const decimal = stream.nextInt(10);
      expect(decimal).toBeGreaterThanOrEqual(0);
      expect(decimal).toBeLessThan(10);

      const fullRange = stream.nextInt(0x1_0000_0000);
      expect(fullRange).toBeGreaterThanOrEqual(0);
      expect(fullRange).toBeLessThan(0x1_0000_0000);
    }
  });

  it('rejects invalid constructor arguments', () => {
    expect(() => new DeterministicByteStream('', 'client-seed', 1)).toThrow(RangeError);
    expect(() => new DeterministicByteStream('server-seed', '', 1)).toThrow(RangeError);
    expect(() => new DeterministicByteStream('server-seed', 'client-seed', -1)).toThrow(RangeError);
    expect(() => new DeterministicByteStream('server-seed', 'client-seed', 1.5)).toThrow(RangeError);
  });

  it('rejects invalid read sizes and integer bounds', () => {
    const stream = new DeterministicByteStream('server-seed', 'client-seed', 3);

    expect(() => stream.nextBytes(-1)).toThrow(RangeError);
    expect(() => stream.nextBytes(1.5)).toThrow(RangeError);
    expect(() => stream.nextBytes(16 * 1024 * 1024 + 1)).toThrow(RangeError);
    expect(() => stream.nextInt(0)).toThrow(RangeError);
    expect(() => stream.nextInt(1.5)).toThrow(RangeError);
    expect(() => stream.nextInt(0x1_0000_0001)).toThrow(RangeError);
  });

  it('returns an empty byte array without advancing the stream', () => {
    const withEmptyRead = new DeterministicByteStream('server-seed', 'client-seed', 4);
    const withoutEmptyRead = new DeterministicByteStream('server-seed', 'client-seed', 4);

    expect(withEmptyRead.nextBytes(0)).toHaveLength(0);
    expect(withEmptyRead.nextBytes(32)).toEqual(withoutEmptyRead.nextBytes(32));
  });
});
