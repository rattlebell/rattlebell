import { z } from 'zod';

import { packageNameSchema } from './names.ts';
import { versionSchema } from './versions.ts';

// What names one version of a package.
export const versionIdentitySchema = z.object({ name: packageNameSchema, version: versionSchema });

export type VersionIdentity = z.infer<typeof versionIdentitySchema>;
