import { z } from 'zod';

import { scopeSchema } from './names.ts';

// What an account shows of itself. The email the registry stores is no part of it.
export const accountViewSchema = z.object({
  githubLogin: z.string(),
  // Every scope the account may publish under, so one whose standing in listOrganizations is lost as well.
  scopes: z.array(z.object({
    scope: scopeSchema,
    kind: z.enum(['personal', 'organization']),
  })),
  createdAt: z.iso.datetime(),
});

export type AccountView = z.infer<typeof accountViewSchema>;

// What an owner of a scope sees of another account of it.
export const githubAccountSchema = z.object({
  // Stands through a rename.
  githubId: z.number().int().positive(),
  githubLogin: z.string(),
});
