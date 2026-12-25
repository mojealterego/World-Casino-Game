import { createHash } from 'node:crypto';
import { ApiError } from './errors.ts';

function stableJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);

  if (Array.isArray(value)) {
    return '[' + value.map((entry) => stableJson(entry)).join(',') + ']';
  }

  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return '{' + keys.map((key) => {
      const entry = record[key];
      if (entry === undefined) {
        throw new ApiError(400, 'INVALID_REQUEST_BODY', 'Żądanie zawiera nieobsługiwane wartości.');
      }
      return JSON.stringify(key) + ':' + stableJson(entry);
    }).join(',') + '}';
  }

  throw new ApiError(400, 'INVALID_REQUEST_BODY', 'Żądanie zawiera nieobsługiwane wartości.');
}

/** Produces a deterministic SHA-256 digest independent of object key order. */
export function createRequestHash(operation: string, request: unknown): string {
  if (
    typeof operation !== 'string' ||
    operation.length < 1 ||
    operation.length > 64 ||
    !/^[A-Z0-9_]+$/.test(operation)
  ) {
    throw new RangeError('operation must be an uppercase domain identifier.');
  }

  return createHash('sha256')
    .update(operation + ':' + stableJson(request), 'utf8')
    .digest('hex');
}
