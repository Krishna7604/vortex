import { bearerToken, hashKey, safeEqualHex } from '../key-hash.js';

describe('hashKey', () => {
  it('is a deterministic 64-char sha256 hex', () => {
    expect(hashKey('vx_test_abc')).toBe(hashKey('vx_test_abc'));
    expect(hashKey('vx_test_abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashKey('vx_test_abc')).not.toBe(hashKey('vx_test_abd'));
  });
});

describe('safeEqualHex', () => {
  const h = hashKey('k');
  it('matches equal digests', () => expect(safeEqualHex(h, h)).toBe(true));
  it('rejects different digests', () => expect(safeEqualHex(h, hashKey('other'))).toBe(false));
  it('rejects wrong length without throwing', () => expect(safeEqualHex(h, h.slice(0, 63))).toBe(false));
  it('rejects non-hex of the right length without throwing', () => {
    expect(safeEqualHex(h, 'z'.repeat(64))).toBe(false);
  });
});

describe('bearerToken', () => {
  it('extracts the token', () => expect(bearerToken('Bearer abc')).toBe('abc'));
  it('rejects missing, wrong scheme, empty and array headers', () => {
    expect(bearerToken(undefined)).toBeNull();
    expect(bearerToken('Basic abc')).toBeNull();
    expect(bearerToken('Bearer   ')).toBeNull();
    expect(bearerToken(['Bearer abc'])).toBeNull();
  });
});
