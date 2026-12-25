import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.ts';

describe('scrypt password storage', () => {
  it('stores passwords as parameterized salted hashes', async () => {
    const first = await hashPassword('Correct Horse Battery 42!');
    const second = await hashPassword('Correct Horse Battery 42!');

    expect(first).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(first).not.toBe(second);
    expect(await verifyPassword('Correct Horse Battery 42!', first)).toBe(true);
  });

  it('rejects incorrect passwords and malformed encodings', async () => {
    const encoded = await hashPassword('Correct Horse Battery 42!');

    expect(await verifyPassword('incorrect password', encoded)).toBe(false);
    expect(await verifyPassword('Correct Horse Battery 42!', 'invalid')).toBe(false);
    expect(await verifyPassword('a'.repeat(129), encoded)).toBe(false);
  });

  it('rejects invalid password lengths before deriving a hash', async () => {
    await expect(hashPassword('short')).rejects.toThrow(RangeError);
    await expect(hashPassword('x'.repeat(129))).rejects.toThrow(RangeError);
  });
});
