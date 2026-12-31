import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';
import type { Integrity } from '@rattlebell/contract/versions';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';

// Differs for each name and version, so a spec sees which archive a lock or a request means.
export const buildSpecIntegrity = (name: string, version: string): Integrity =>
{
  return computeIntegrity(Buffer.from(`${name}@${version}`));
};

const HOUR_MS = 3_600_000;

// Older than every minimum release age of a spec.
export const SPEC_OLD_HOURS_AGO = 1000;

export type SpecAgedVersion = Omit<SpecPackageVersionParams, 'name' | 'integrity' | 'publishedAt'> & {
  // How long before now it was published; SPEC_OLD_HOURS_AGO when left out.
  hoursAgo?: number;
};

// No advisory reaches it and it fits no graph, since no bytes of specUnfittingPackages satisfies its range. A young
// version above it is not the nearest fix, so it waits for its age.
export const buildSpecUnfittingVersion = (version: string): SpecAgedVersion =>
{
  return { version: version, dependencies: { bytes: '^9.0.0' } };
};

// What the registry of a spec with such a version holds beside the packages of the case.
export const specUnfittingPackages: Record<string, SpecAgedVersion[]> = { bytes: [{ version: '1.0.0' }] };

// The package document of a spec about the age of versions, each with the integrity of buildSpecIntegrity.
export const buildSpecAgedPackageDocument = (params: {
  name: string;
  now: Date;
  versions: SpecAgedVersion[];
}): PackageDocument =>
{
  return buildSpecPackageDocumentFromVersions({
    name: params.name,
    versions: params.versions.map(({ hoursAgo = SPEC_OLD_HOURS_AGO, ...version }) =>
    {
      return buildSpecPackageVersion({
        ...version,
        name: params.name,
        integrity: buildSpecIntegrity(params.name, version.version),
        publishedAt: new Date(params.now.getTime() - hoursAgo * HOUR_MS).toISOString(),
      });
    }),
  });
};
