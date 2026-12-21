import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheck } from '@rattlebell/contract/platform-checks';
import type { Range, Version } from '@rattlebell/contract/versions';

import { listPackageEntries } from '@rattlebell/contract/names';
import { rangeSchema } from '@rattlebell/contract/versions';

export const CHECK_PROJECT_ROOT_NAME = 'platform_check_root';

export type CheckProjectFile = {
  // Relative to the folder of the project, with / between segments.
  relativePath: string;
  text: string;
};

// A semantic version spelled as a range is satisfied by that one version alone, so the resolver has one candidate per
// name.
const toExactRange = (version: Version): Range =>
{
  return rangeSchema.parse(version);
};

// The throwaway project of one check: the version under check and every dependency version of the check stand in
// unsafeDependencies at their exact versions, since only a root entry there waives the platform check, and no override
// forces a graph that contradicts a declared range.
export const buildCheckProjectFiles = (check: PlatformCheck): CheckProjectFile[] =>
{
  const unsafeDependencies: Record<PackageName, Range> = {};

  unsafeDependencies[check.name] = toExactRange(check.version);

  for (const [name, version] of listPackageEntries(check.dependencies))
  {
    unsafeDependencies[name] = toExactRange(version);
  }

  const manifest = {
    name: CHECK_PROJECT_ROOT_NAME,
    version: '0.0.0',
    description: 'The throwaway project of one platform check.',
    license: 'Apache-2.0',
    private: true,
    rattle: check.rattle,
    minimumReleaseAgeHours: 0,
    unsafeDependencies: unsafeDependencies,
  };

  return [
    { relativePath: 'rattlebell.json', text: `${JSON.stringify(manifest, null, 2)}\n` },
    { relativePath: 'src/lib.rt', text: '' },
  ];
};
