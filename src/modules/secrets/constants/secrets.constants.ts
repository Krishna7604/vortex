export const SECRET_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const ENV_VAR_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Signing secrets shorter than this are rejected (HMAC-SHA256 wants ≥ 32 bytes of key). */
export const MIN_SECRET_BYTES = 32;
export const MAX_SECRET_BYTES = 4096;
