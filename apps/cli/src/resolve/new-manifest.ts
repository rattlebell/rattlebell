import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

const firstVersion = versionSchema.parse('0.1.0');

// What bell init writes for a package that states neither.
export const buildDefaultManifestFields = (name: PackageName): Pick<ProjectManifest, 'version' | 'description'> =>
{
  return { version: firstVersion, description: `The package ${formatPackageDisplayName(name)}.` };
};
