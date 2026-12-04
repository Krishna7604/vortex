/**
 * Client keys: lowercase letters/digits, no '-'. A client's key is its namespace:
 * agents '<client>.<name>', providers '<client>' or '<client>-<name>'. Because client
 * keys never contain '-', the owner of any provider key is the part before the first '-'.
 */
export const CLIENT_KEY_PATTERN = /^[a-z][a-z0-9]{1,31}$/;

/** Never usable as client keys. */
export const RESERVED_CLIENT_KEYS = ['admin', 'platform', 'vortex', 'system'];

/** How long a resolved API key is trusted before re-reading it (revocation delay on other instances). */
export const KEY_CACHE_TTL_MS = 30_000;
export const KEY_CACHE_MAX_ENTRIES = 10_000;

/** last_used_at is written at most this often per key. */
export const LAST_USED_THROTTLE_MS = 60_000;
