import { z } from 'zod';

// Loose at both levels, so a field a later CLI adds survives a rewrite by an older one.
export const credentialsFileSchema = z.looseObject({
  registries: z.record(z.string(), z.looseObject({ token: z.string().min(1) })),
});

export type CredentialsFile = z.infer<typeof credentialsFileSchema>;
