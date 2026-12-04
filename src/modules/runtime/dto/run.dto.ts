import { z } from 'zod';

export const runBody = z
  .object({
    agent: z.string().min(1).max(128),
    /** Opaque end-user id in the caller's namespace (e.g. "user:42"); sent to tools, never to the model. */
    subject: z.string().min(1).max(200),
    inputs: z.record(z.string(), z.unknown()).default({}),
    context: z.object({ timezone: z.string().max(64).optional() }).strict().default({}),
  })
  .strict();
export type RunBody = z.output<typeof runBody>;

export const runIdParam = z.coerce.number().int().positive();
