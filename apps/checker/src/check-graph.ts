import type { CheckIdentity, DependencyCombination } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import { findPackageEntry, listPackageEntries } from '@rattlebell/contract/names';
import { isVersionSatisfying } from '@rattlebell/contract/versions';

export type CheckedVersion = Pick<PackageVersion, 'version' | 'integrity' | 'sizeBytes'> & {
  name: PackageName;
};

type CheckGraphComplete = {
  kind: 'complete';
  // The version under check and every version below it.
  versions: CheckedVersion[];
};

type CheckGraphBroken = {
  kind: 'broken';
  reason: string;
};

export type CheckGraph = CheckGraphComplete | CheckGraphBroken;

// Every version of a check with its exact version.
export const buildCheckCombination = (
  identity: Pick<CheckIdentity, 'name' | 'version'>,
  dependencies: DependencyCombination,
): DependencyCombination =>
{
  return { ...dependencies, [identity.name]: identity.version };
};

const findRangeFault = (
  entry: { name: PackageName; version: PackageVersion; },
  combination: DependencyCombination,
): string | null =>
{
  for (const [dependencyName, range] of listPackageEntries(entry.version.dependencies))
  {
    const version = findPackageEntry(combination, dependencyName);

    if (version !== null && !isVersionSatisfying(version, range))
    {
      return `${entry.name} ${entry.version.version} asks for ${dependencyName} ${range}, and the check names ${version}`;
    }
  }

  return null;
};

const findPublishedVersion = (document: PackageDocument | undefined, version: Version): PackageVersion | null =>
{
  return document?.versions.find((entry) => entry.version === version && entry.state === 'published') ?? null;
};

// The versions a check proves together, as the registry lists them now. A dependency the check does not name and a
// package nothing depends on are for buildProofProject to find, which reads the manifest of each package.
export const buildCheckGraph = (params: {
  combination: DependencyCombination;
  // One for each package of the combination.
  documents: PackageDocument[];
}): CheckGraph =>
{
  const documentsByName = new Map(params.documents.map((document) => [document.name, document]));
  const versions: CheckedVersion[] = [];

  for (const [name, version] of listPackageEntries(params.combination))
  {
    const listed = findPublishedVersion(documentsByName.get(name), version);

    if (listed === null)
    {
      return { kind: 'broken', reason: `the registry lists no published version ${version} of ${name}` };
    }

    const rangeFault = findRangeFault({ name: name, version: listed }, params.combination);

    if (rangeFault !== null)
    {
      return { kind: 'broken', reason: rangeFault };
    }

    versions.push({ name: name, version: version, integrity: listed.integrity, sizeBytes: listed.sizeBytes });
  }

  return { kind: 'complete', versions: versions };
};
