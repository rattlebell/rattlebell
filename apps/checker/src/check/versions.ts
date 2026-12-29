import type { CheckIdentity, CheckRun, DependencyCombination } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import type { SourcedPackage } from '../package-source.ts';
import type { RegistryObjectLoad } from '../platform-check-storage.ts';

import { isSameCompiler } from '@rattlebell/contract/compilers';
import { findOwnEntry, listPackageEntries } from '@rattlebell/contract/names';
import { isVersionSatisfying } from '@rattlebell/contract/versions';

export type CheckedVersion = Pick<PackageVersion, 'version' | 'integrity' | 'sizeBytes'> & {
  name: PackageName;
  // Loads the tarball of this version, from the package it was found in.
  loadTarball: () => Promise<RegistryObjectLoad>;
};

const isRunOfCheck = (checkRun: CheckRun, identity: CheckIdentity): boolean =>
{
  return checkRun.name === identity.name
    && checkRun.version === identity.version
    && isSameCompiler(checkRun.compiler, identity.compiler);
};

// Every package of a check with its exact version, or why the run is not one to prove.
export const buildCheckCombination = (
  identity: CheckIdentity,
  checkRun: CheckRun,
): Result<DependencyCombination, string> =>
{
  if (!isRunOfCheck(checkRun, identity))
  {
    return { success: false, error: 'the registry answered a check of another version or compiler' };
  }

  if (checkRun.progress !== 'running')
  {
    return { success: false, error: `the check is ${checkRun.progress}, not running` };
  }

  return { success: true, value: { ...checkRun.dependencies, [identity.name]: identity.version } };
};

const findRangeFault = (
  entry: { name: PackageName; version: PackageVersion; },
  combination: DependencyCombination,
): string | null =>
{
  for (const [dependencyName, range] of listPackageEntries(entry.version.dependencies))
  {
    const version = findOwnEntry(combination, dependencyName);

    if (version !== null && !isVersionSatisfying(version, range))
    {
      return `${entry.name} ${entry.version.version} asks for ${dependencyName} ${range}, and the check names ${version}`;
    }
  }

  return null;
};

const findPublishedVersion = (document: PackageDocument, version: Version): PackageVersion | null =>
{
  return document.versions.find((entry) => entry.version === version && entry.state === 'published') ?? null;
};

// The versions a check proves together, as the registry lists them now, or why it cannot prove them. A dependency the
// check does not name and a package nothing depends on are for buildProofProject to find, which reads the manifest of
// each package.
export const listCheckedVersions = (params: {
  combination: DependencyCombination;
  // One for each package of the combination.
  packages: SourcedPackage[];
}): Result<CheckedVersion[], string> =>
{
  const packagesByName = new Map(params.packages.map((entry) => [entry.document.name, entry]));
  const versions: CheckedVersion[] = [];

  for (const [name, version] of listPackageEntries(params.combination))
  {
    const sourced = packagesByName.get(name) ?? null;
    const listed = sourced === null ? null : findPublishedVersion(sourced.document, version);

    if (sourced === null || listed === null)
    {
      return { success: false, error: `the registry lists no published version ${version} of ${name}` };
    }

    const rangeFault = findRangeFault({ name: name, version: listed }, params.combination);

    if (rangeFault !== null)
    {
      return { success: false, error: rangeFault };
    }

    versions.push({
      name: name,
      version: version,
      integrity: listed.integrity,
      sizeBytes: listed.sizeBytes,
      loadTarball: () => sourced.loadTarball(version),
    });
  }

  return { success: true, value: versions };
};
