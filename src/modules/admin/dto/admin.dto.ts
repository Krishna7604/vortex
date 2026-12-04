import { z } from 'zod';

export const clientKeyParam = z.string().min(1).max(64);

export const clientBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    status: z.enum(['ACTIVE', 'SUSPENDED']).default('ACTIVE'),
  })
  .strict();
export type ClientBody = z.output<typeof clientBody>;

export const issueKeyBody = z
  .object({
    scopes: z.array(z.enum(['run', 'manage'])).min(1),
    label: z.string().trim().max(100).optional(),
    expiresAt: z.iso
      .datetime()
      .transform((s) => new Date(s))
      .refine((d) => d.getTime() > Date.now(), 'expiresAt must be in the future')
      .optional(),
  })
  .strict();
export type IssueKeyBody = z.output<typeof issueKeyBody>;

export const dryRunBody = z
  .object({
    subject: z.string().min(1).max(200),
    inputs: z.record(z.string(), z.unknown()).default({}),
    context: z.object({ timezone: z.string().max(64).optional() }).strict().default({}),
  })
  .strict();
export type DryRunBody = z.output<typeof dryRunBody>;
