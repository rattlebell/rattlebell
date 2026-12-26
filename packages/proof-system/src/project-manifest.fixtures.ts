import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { z } from 'zod';

import { projectManifestSchema } from '@rattlebell/contract/manifest';

type ProjectManifestFields = z.input<typeof projectManifestSchema>;

export const buildSpecManifest = (
  name: string,
  fields: Partial<Omit<ProjectManifestFields, 'name'>> = {},
): ProjectManifest =>
{
  return projectManifestSchema.parse({
    name: name,
    version: '1.0.0',
    description: 'A package of a spec.',
    license: 'MIT',
    ...fields,
  });
};
