import type { PackageVersion } from '@rattlebell/contract/package-document';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import { buildSpecPackageVersion, specDeprecation } from '@rattlebell/contract/package-document.fixtures';

// The time of a judgment of a spec.
export const SPEC_NOW = new Date('2026-06-01T00:00:00.000Z');

// What the registry says of a version, in the words a judgment turns on.
export type SpecAnsweredVersion =
  & Pick<SpecPackageVersionParams, 'version' | 'platform' | 'description' | 'publishedAt' | 'advisories'>
  & {
    // The message of its yank.
    yankedFor?: string;
    // The message of its deprecation.
    deprecatedFor?: string;
    // Published one hour before SPEC_NOW, when no publishedAt says otherwise.
    isYoung?: boolean;
    isUnpublished?: boolean;
  };

export const buildSpecAnsweredVersion = (name: string, answered: SpecAnsweredVersion): PackageVersion =>
{
  const { yankedFor, deprecatedFor, isYoung = false, isUnpublished = false, ...fields } = answered;

  return buildSpecPackageVersion({
    publishedAt: isYoung ? '2026-05-31T23:00:00.000Z' : '2026-01-01T00:00:00.000Z',
    ...fields,
    name: name,
    state: isUnpublished ? 'unpublished' : 'published',
    yank: yankedFor === undefined ? null : { message: yankedFor, yankedAt: '2026-02-01T00:00:00.000Z' },
    deprecation: deprecatedFor === undefined ? null : { ...specDeprecation, message: deprecatedFor },
  });
};
