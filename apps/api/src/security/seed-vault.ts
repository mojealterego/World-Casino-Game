import { config } from '../config.ts';
import { decryptSeedEnvelope, encryptSeedEnvelope } from './seed-crypto.ts';

export function encryptServerSeed(serverSeed: string): string {
  return encryptSeedEnvelope(serverSeed, config.seedEncryptionKey);
}

export function decryptServerSeed(envelope: string): string {
  return decryptSeedEnvelope(envelope, config.seedEncryptionKey);
}
