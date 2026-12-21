import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheck } from '@rattlebell/contract/platform-checks';
import type { Range, Version } from '@rattlebell/contract/versions';

import { MANIFEST_FILE_NAME, MANIFEST_ROOT_DEFAULT } from '@rattlebell/contract/manifest';
import { listPackageEntries, listPackageNames, packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

const CHECK_PROJECT_ROOT_NAME_BASE = 'platform_check_root';

export const checkProjectRootVersion = versionSchema.parse('0.0.0');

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

// bell install refuses a project whose root name stands in its graph, so the root takes the first name of
// platform_check_root, platform_check_root_1, … that no package of the check holds.
export const findCheckProjectRootName = (check: PlatformCheck): PackageName =>
{
  const takenNames = new Set<string>([check.name, ...listPackageNames(check.dependencies)]);
  let suffix = 0;
  let candidate = CHECK_PROJECT_ROOT_NAME_BASE;

  while (takenNames.has(candidate))
  {
    suffix += 1;
    candidate = `${CHECK_PROJECT_ROOT_NAME_BASE}_${suffix}`;
  }

  return packageNameSchema.parse(candidate);
};

// The throwaway project of one check: the version under check and every dependency version of the check stand in
// unsafeDependencies at their exact versions, since only a root entry there waives the platform check, and no override
// forces a graph that contradicts a declared range.
export const buildCheckProjectFiles = (params: {
  check: PlatformCheck;
  rootName: PackageName;
}): CheckProjectFile[] =>
{
  const unsafeDependencies: Record<PackageName, Range> = {};

  unsafeDependencies[params.check.name] = toExactRange(params.check.version);

  for (const [name, version] of listPackageEntries(params.check.dependencies))
  {
    unsafeDependencies[name] = toExactRange(version);
  }

  const manifest = {
    name: params.rootName,
    version: checkProjectRootVersion,
    description: 'The throwaway project of one platform check.',
    license: 'Apache-2.0',
    private: true,
    rattle: params.check.rattle,
    minimumReleaseAgeHours: 0,
    unsafeDependencies: unsafeDependencies,
  };

  return [
    { relativePath: MANIFEST_FILE_NAME, text: `${JSON.stringify(manifest, null, 2)}\n` },
    { relativePath: MANIFEST_ROOT_DEFAULT, text: '' },
  ];
};
