/**
 * A turn's lock older than this is treated as abandoned (process crashed mid-turn). Longer than
 * any turn can legitimately take: agent timeoutMs is at most 120 s and sub-runs share the deadline.
 */
export const SESSION_LOCK_STALE_MS = 180_000;

/** How often expired sessions and turns are deleted (retention). */
export const SESSION_PURGE_INTERVAL_MS = 60 * 60 * 1000;
/** First purge shortly after boot (not at boot: keeps startup fast). */
export const SESSION_PURGE_FIRST_DELAY_MS = 30_000;

export const MAX_MESSAGE_CHARS = 20_000;
export const DEFAULT_PAGE_TURNS = 20;
export const MAX_PAGE_TURNS = 100;
export const DEFAULT_PAGE_SESSIONS = 20;
export const MAX_PAGE_SESSIONS = 100;

/** Rough token estimate for the memory window (no tokenizer per provider): ~4 characters per token. */
export const CHARS_PER_TOKEN = 4;

export const DAY_MS = 24 * 60 * 60 * 1000;
