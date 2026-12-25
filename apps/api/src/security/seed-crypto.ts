import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';

function assertKey(key: Uint8Array): Buffer {
  if (!(key instanceof Uint8Array) || key.byteLength !== 32) {
    throw new RangeError('Seed encryption key must contain exactly 32 bytes.');
  }
  return Buffer.from(key);
}

export function encryptSeedEnvelope(serverSeed: string, key: Uint8Array): string {
  if (typeof serverSeed !== 'string' || serverSeed.length < 32 || serverSeed.length > 512) {
    throw new RangeError('serverSeed must contain 32 to 512 characters.');
  }

  const encryptionKey = assertKey(key);
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(serverSeed, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return [
      VERSION,
      iv.toString('base64url'),
      tag.toString('base64url'),
      ciphertext.toString('base64url')
    ].join('.');
  } finally {
    encryptionKey.fill(0);
  }
}

export function decryptSeedEnvelope(envelope: string, key: Uint8Array): string {
  if (typeof envelope !== 'string' || envelope.length > 2_048) {
    throw new TypeError('Invalid encrypted server-seed envelope.');
  }

  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new TypeError('Unsupported encrypted server-seed envelope.');
  }

  const ivText = parts[1];
  const tagText = parts[2];
  const ciphertextText = parts[3];
  if (!ivText || !tagText || !ciphertextText) {
    throw new TypeError('Malformed encrypted server-seed envelope.');
  }

  const iv = Buffer.from(ivText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  const ciphertext = Buffer.from(ciphertextText, 'base64url');
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length < 32 || ciphertext.length > 512) {
    throw new TypeError('Malformed encrypted server-seed envelope.');
  }

  const encryptionKey = assertKey(key);
  try {
    const decipher = createDecipheriv(ALGORITHM, encryptionKey, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const serverSeed = plaintext.toString('utf8');
    if (serverSeed.length < 32 || serverSeed.length > 512) {
      throw new Error('Decrypted server seed failed integrity validation.');
    }
    return serverSeed;
  } finally {
    encryptionKey.fill(0);
  }
}
