import { z } from 'zod';
import { MAX_MESSAGE_CHARS, MAX_PAGE_SESSIONS, MAX_PAGE_TURNS, DEFAULT_PAGE_SESSIONS, DEFAULT_PAGE_TURNS } from '../constants/sessions.constants.js';

const subject = z.string().min(1).max(200);

export const createSessionBody = z
  .object({
    agent: z.string().min(1).max(128),
    /** Opaque end-user id in the caller's namespace (e.g. "user:42"); every message runs as this subject. */
    subject,
    /** A label for lists, stored as plaintext: don't put message content here. */
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type CreateSessionBody = z.output<typeof createSessionBody>;

export const sendMessageBody = z
  .object({
    content: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
    /** Values for the agent's USER inputs (and overridable ones), as in POST /v1/runs. */
    inputs: z.record(z.string(), z.unknown()).default({}),
    context: z.object({ timezone: z.string().max(64).optional() }).strict().default({}),
  })
  .strict();
export type SendMessageBody = z.output<typeof sendMessageBody>;

export const listSessionsQuery = z
  .object({
    subject: subject.optional(),
    agent: z.string().min(1).max(128).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PAGE_SESSIONS).default(DEFAULT_PAGE_SESSIONS),
    /** Paging: sessions whose last activity is before this time (the previous page's last lastActivityAt). */
    before: z.coerce.date().optional(),
  })
  .strict();
export type ListSessionsQuery = z.output<typeof listSessionsQuery>;

export const transcriptQuery = z
  .object({
    /** How many turns (newest first, returned oldest first). */
    turns: z.coerce.number().int().min(1).max(MAX_PAGE_TURNS).default(DEFAULT_PAGE_TURNS),
    /** Paging: turns before this turn number. */
    beforeTurn: z.coerce.number().int().min(1).optional(),
  })
  .strict();
export type TranscriptQuery = z.output<typeof transcriptQuery>;

export const sessionIdParam = z.uuid();
export const subjectParam = subject;
