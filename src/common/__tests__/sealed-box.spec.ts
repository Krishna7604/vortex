import { randomBytes } from 'node:crypto';
import { open, seal } from '../crypto/sealed-box.js';

describe('sealed-box', () => {
  const key = randomBytes(32);

  it('round-trips, with a fresh IV each time', () => {
    const a = seal(key, 'hello', 's1:1');
    const b = seal(key, 'hello', 's1:1');
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(open(key, a, 's1:1')).toBe('hello');
  });

  it('refuses another AAD (row moved), another key, or a tampered row', () => {
    const a = seal(key, 'hello', 's1:1');
    expect(open(key, a, 's1:2')).toBeNull();
    expect(open(randomBytes(32), a, 's1:1')).toBeNull();
    expect(open(key, { ...a, ciphertext: Buffer.from('xxxxx').toString('base64') }, 's1:1')).toBeNull();
  });
});
