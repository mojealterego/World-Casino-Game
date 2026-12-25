/**
 * Deterministic cryptographic primitives for Provably Fair game outcomes.
 *
 * The implementation is synchronous and platform-neutral so the same byte
 * stream can be reproduced by the API, test harness and compatible clients.
 *
 * SECURITY NOTES
 * - Generate server seeds with a cryptographically secure random generator.
 * - Keep an unrevealed server seed secret until its betting period is closed.
 * - Publish SHA-256(serverSeed) before accepting bets for that period.
 * - Bind each bet to an authenticated account, client seed and monotonic nonce.
 * - Persist the nonce/idempotency state transactionally on the server.
 * - This module does not generate entropy, manage seed rotation or authorize bets.
 * - JavaScript memory wiping is best-effort; it cannot guarantee erasure.
 */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const utf8Encoder = new TextEncoder();
const UINT32_RANGE = 0x1_0000_0000;
const MAX_STREAM_READ_BYTES = 16 * 1024 * 1024;
const MAX_HASH_CHAIN_LENGTH = 100_000;
const SHA256_HEX_LENGTH = 64;
const HEX_PATTERN = /^[0-9a-f]{64}$/i;

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function assertString(value: string, name: string): void {
  if (typeof value !== 'string') {
    throw new TypeError(`${name} must be a string.`);
  }
}

function assertUint8Array(value: Uint8Array, name: string): void {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError(`${name} must be a Uint8Array.`);
  }
}

export function utf8ToBytes(input: string): Uint8Array {
  assertString(input, 'input');
  return utf8Encoder.encode(input);
}

export function bytesToHex(bytes: Uint8Array): string {
  assertUint8Array(bytes, 'bytes');

  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * SHA-256 as defined by FIPS 180-4. Input is not mutated.
 * Length is encoded as an unsigned 64-bit big-endian bit count.
 */
export function sha256Bytes(data: Uint8Array): Uint8Array {
  assertUint8Array(data, 'data');

  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data, 0);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / UINT32_RANGE), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }

    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function sha256Hex(input: string): string {
  return bytesToHex(sha256Bytes(utf8ToBytes(input)));
}

/**
 * HMAC-SHA-256 (RFC 2104). Empty keys are accepted by the primitive as
 * required by the standard; game seed policy must enforce strong server seeds.
 */
export function hmacSha256Bytes(key: string, message: string): Uint8Array {
  assertString(key, 'key');
  assertString(message, 'message');

  const originalKeyBytes = utf8ToBytes(key);
  let normalizedKeyBytes = originalKeyBytes;
  const blockKey = new Uint8Array(64);
  const oKeyPad = new Uint8Array(64);
  const iKeyPad = new Uint8Array(64);
  const messageBytes = utf8ToBytes(message);
  let innerInput: Uint8Array | undefined;
  let outerInput: Uint8Array | undefined;
  let innerHash: Uint8Array | undefined;

  try {
    if (normalizedKeyBytes.length > 64) {
      normalizedKeyBytes = sha256Bytes(normalizedKeyBytes);
    }

    blockKey.set(normalizedKeyBytes, 0);

    for (let i = 0; i < 64; i += 1) {
      const keyByte = blockKey[i] ?? 0;
      oKeyPad[i] = keyByte ^ 0x5c;
      iKeyPad[i] = keyByte ^ 0x36;
    }

    innerInput = new Uint8Array(64 + messageBytes.length);
    innerInput.set(iKeyPad, 0);
    innerInput.set(messageBytes, 64);
    innerHash = sha256Bytes(innerInput);

    outerInput = new Uint8Array(64 + 32);
    outerInput.set(oKeyPad, 0);
    outerInput.set(innerHash, 64);
    return sha256Bytes(outerInput);
  } finally {
    originalKeyBytes.fill(0);
    if (normalizedKeyBytes !== originalKeyBytes) {
      normalizedKeyBytes.fill(0);
    }
    blockKey.fill(0);
    oKeyPad.fill(0);
    iKeyPad.fill(0);
    messageBytes.fill(0);
    innerInput?.fill(0);
    outerInput?.fill(0);
    innerHash?.fill(0);
  }
}

export function hmacSha256Hex(key: string, message: string): string {
  return bytesToHex(hmacSha256Bytes(key, message));
}

/**
 * Verifies SHA-256(serverSeed) against a published 32-byte hexadecimal hash.
 * Invalid hash encodings return false. Comparison is constant-work over all
 * 64 hex characters; JavaScript cannot promise VM-level constant-time behavior.
 */
export function verifyServerSeedCommitment(serverSeed: string, expectedHash: string): boolean {
  assertString(serverSeed, 'serverSeed');
  assertString(expectedHash, 'expectedHash');

  if (serverSeed.length === 0 || expectedHash.length !== SHA256_HEX_LENGTH || !HEX_PATTERN.test(expectedHash)) {
    return false;
  }

  const actualHash = sha256Hex(serverSeed);
  const normalizedExpectedHash = expectedHash.toLowerCase();
  let difference = 0;

  for (let i = 0; i < SHA256_HEX_LENGTH; i += 1) {
    difference |= actualHash.charCodeAt(i) ^ normalizedExpectedHash.charCodeAt(i);
  }

  return difference === 0;
}

/**
 * Creates a reverse-ordered SHA-256 chain.
 *
 * For length N, result[N - 1] = SHA256(terminalSeed), while result[0] is
 * SHA256 applied N times. This preserves the ordering used by the source
 * contract. Maximum length is capped to avoid unbounded allocation/CPU use.
 */
export function buildReverseHashChain(terminalSeed: string, length: number): string[] {
  assertString(terminalSeed, 'terminalSeed');

  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_HASH_CHAIN_LENGTH) {
    throw new RangeError(`length must be an integer between 0 and ${MAX_HASH_CHAIN_LENGTH}.`);
  }

  const chain: string[] = new Array<string>(length);
  let current = sha256Hex(terminalSeed);

  for (let i = length - 1; i >= 0; i -= 1) {
    chain[i] = current;
    current = sha256Hex(current);
  }

  return chain;
}

export class DeterministicByteStream {
  private readonly serverSeed: string;
  private readonly clientSeed: string;
  private readonly nonce: number;
  private roundCursor = 0;
  private buffer: Uint8Array = new Uint8Array(0);
  private offset = 0;

  constructor(serverSeed: string, clientSeed: string, nonce: number) {
    assertString(serverSeed, 'serverSeed');
    assertString(clientSeed, 'clientSeed');

    if (serverSeed.length === 0) {
      throw new RangeError('serverSeed must not be empty.');
    }
    if (clientSeed.length === 0) {
      throw new RangeError('clientSeed must not be empty.');
    }
    if (!Number.isSafeInteger(nonce) || nonce < 0) {
      throw new RangeError('nonce must be a non-negative safe integer.');
    }

    this.serverSeed = serverSeed;
    this.clientSeed = clientSeed;
    this.nonce = nonce;
  }

  /**
   * Reads bytes from the deterministic HMAC stream. Chunking does not affect
   * output: nextBytes(a + b) equals nextBytes(a) followed by nextBytes(b).
   */
  public nextBytes(count: number): Uint8Array {
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_STREAM_READ_BYTES) {
      throw new RangeError(
        `count must be an integer between 0 and ${MAX_STREAM_READ_BYTES}.`,
      );
    }

    const out = new Uint8Array(count);
    let written = 0;

    while (written < count) {
      if (this.offset >= this.buffer.length) {
        if (!Number.isSafeInteger(this.roundCursor)) {
          throw new RangeError('Deterministic stream exhausted its safe round counter.');
        }

        const message = `${this.clientSeed}:${this.nonce}:${this.roundCursor}`;
        this.buffer = hmacSha256Bytes(this.serverSeed, message);
        this.offset = 0;
        this.roundCursor += 1;
      }

      const take = Math.min(count - written, this.buffer.length - this.offset);
      out.set(this.buffer.subarray(this.offset, this.offset + take), written);
      this.offset += take;
      written += take;
    }

    return out;
  }

  /** Returns the next uniformly distributed unsigned 32-bit integer. */
  public nextUint32(): number {
    const bytes = this.nextBytes(4);
    return (
      ((bytes[0] ?? 0) << 24) |
      ((bytes[1] ?? 0) << 16) |
      ((bytes[2] ?? 0) << 8) |
      (bytes[3] ?? 0)
    ) >>> 0;
  }

  /**
   * Returns a 32-bit-resolution float in [0, 1).
   * Prefer nextInt() for bounded integer outcomes because it removes modulo bias.
   */
  public nextFloat(): number {
    return this.nextUint32() / UINT32_RANGE;
  }

  /**
   * Returns an unbiased integer in [0, maxExclusive) using rejection sampling.
   * maxExclusive is limited to 2^32 because the stream draws 32-bit words.
   */
  public nextInt(maxExclusive: number): number {
    if (
      !Number.isSafeInteger(maxExclusive) ||
      maxExclusive < 1 ||
      maxExclusive > UINT32_RANGE
    ) {
      throw new RangeError(`maxExclusive must be an integer between 1 and ${UINT32_RANGE}.`);
    }

    const acceptanceLimit = Math.floor(UINT32_RANGE / maxExclusive) * maxExclusive;

    while (true) {
      const value = this.nextUint32();
      if (value < acceptanceLimit) {
        return value % maxExclusive;
      }
    }
  }
}
