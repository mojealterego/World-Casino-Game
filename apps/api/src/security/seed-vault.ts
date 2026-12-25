import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config.ts';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';

export function encryptServerSeed(serverSeed: string): string {
  if (typeof serverSeed !== 'string' || serverSeed.length < 32 || serverSeed.length > 512) {
    throw new RangeError('serverSeed must contain 32 to 512 characters.');
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, config.seedEncryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(serverSeed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptServerSeed(envelope: string): string {
  if (typeof envelope !== 'string' || envelope.length > 2_048) {
    throw new TypeError('Invalid encrypted server-seed envelope.');
  }

  const [version, ivText, tagText, ciphertextText, extra] = envelope.split('.');
  if (version !== VERSION || !ivText || !tagText || !ciphertextText || extra !== undefined) {
    throw new TypeError('Unsupported encrypted server-seed envelope.');
  }

  const iv = Buffer.from(ivText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  const ciphertext = Buffer.from(ciphertextText, 'base64url');
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length < 32 || ciphertext.length > 512) {
    throw new TypeError('Malformed encrypted server-seed envelope.');
  }

  const decipher = createDecipheriv(ALGORITHM, config.seedEncryptionKey, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const serverSeed = plaintext.toString('utf8');

  if (serverSeed.length < 32 || serverSeed.length > 512) {
    throw new Error('Decrypted server seed failed integrity validation.');
  }
  return serverSeed;
}
