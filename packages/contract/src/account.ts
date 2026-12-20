import { z } from 'zod';

import { scopeSchema } from './names.ts';

// What an account shows of itself. The email the registry stores is no part of it.
export const accountViewSchema = z.object({
  githubLogin: z.string(),
  scopes: z.array(z.object({
    scope: scopeSchema,
    kind: z.enum(['personal', 'organization']),
  })),
  createdAt: z.iso.datetime(),
});

export type AccountView = z.infer<typeof accountViewSchema>;
