import type { IndexDocument, IndexVersion, VersionYank } from '@rattlebell/contract/index-document';
import type { indexPlatformCheckSchema, PlatformCheckState } from '@rattlebell/contract/platform-checks';
import type { z } from 'zod';

import { indexDocumentSchema, indexVersionSchema } from '@rattlebell/contract/index-document';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import type { VersionRefusalNotAccepted } from '../resolve/version-refusals.ts';

export const SPEC_RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

// A second Rattle, for a version the platform accepted with another one than the project pins.
export const SPEC_OTHER_RATTLE_REVISION = 'fedcba9876543210fedcba9876543210fedcba98';

export type SpecPlatformCheck = z.input<typeof indexPlatformCheckSchema>;

// What the platform says of a version: a state for the one check that reads as it, the checks themselves, or null for
// a version without a check, which a checked document reads as pending.
export type SpecPlatform = PlatformCheckState | SpecPlatformCheck[] | null;

export type SpecIndexVersionParams = {
  name: string;
  version: string;
  integrity: string;
  publishedAt: string;
  state?: IndexVersion['state'];
  dependencies?: Record<string, string>;
  repository?: string | null;
  keywords?: string[];
  yank?: VersionYank | null;
  publisher?: IndexVersion['publisher'];
  // Accepted when left out.
  platform?: SpecPlatform;
};

export type SpecIndexDocumentParams = {
  name: string;
  versions: IndexVersion[];
  isCheckedByPlatform?: boolean;
};

// The check of a version the platform accepted with each of the given combinations of the versions below it.
export const buildSpecAcceptedCheck = (
  acceptedCombinations: Record<string, string>[],
  rattle: string = SPEC_RATTLE_REVISION,
): SpecPlatformCheck =>
{
  return { rattle: rattle, state: 'accepted', acceptedCombinations: acceptedCombinations };
};

// The checks of a version the platform accepted with the other Rattle alone, whatever stands below it.
export const specAcceptedElsewhere: SpecPlatformCheck[] = [buildSpecAcceptedCheck([{}], SPEC_OTHER_RATTLE_REVISION)];

// Why a project that pins SPEC_RATTLE_REVISION does not take such a version.
export const specAcceptedElsewhereRefusal: VersionRefusalNotAccepted = {
  kind: 'not-accepted',
  state: 'accepted-elsewhere',
  acceptedRattle: rattleRevisionSchema.parse(SPEC_OTHER_RATTLE_REVISION),
  judgedRattle: rattleRevisionSchema.parse(SPEC_RATTLE_REVISION),
};

// A state stands for one check of a single toolchain, so the version reads as it. The empty combination contradicts no
// version below, so a case about anything else needs to list none.
const buildPlatformChecks = (platform: SpecPlatform): SpecPlatformCheck[] =>
{
  if (platform === null)
  {
    return [];
  }

  if (Array.isArray(platform))
  {
    return platform;
  }

  if (platform === 'accepted')
  {
    return [buildSpecAcceptedCheck([{}])];
  }

  return [{ rattle: SPEC_RATTLE_REVISION, state: platform }];
};

// One version of an index document of a spec: each field a case leaves out takes a fixed value, and the schema
// brands the rest.
export const buildSpecIndexVersion = (params: SpecIndexVersionParams): IndexVersion =>
{
  return indexVersionSchema.parse({
    version: params.version,
    state: params.state ?? 'published',
    integrity: params.integrity,
    sizeBytes: 100,
    publishedAt: params.publishedAt,
    dependencies: params.dependencies ?? {},
    description: `The package ${params.name}.`,
    license: 'MIT',
    targets: [],
    proof: null,
    platformChecks: buildPlatformChecks(params.platform === undefined ? 'accepted' : params.platform),
    repository: params.repository ?? null,
    keywords: params.keywords ?? [],
    yank: params.yank ?? null,
    publisher: params.publisher ?? null,
    trustedPublisher: null,
  });
};

// The index document of a spec, owned by acme. The registry checks the package unless the case sets
// isCheckedByPlatform to false.
export const buildSpecIndexDocumentFromVersions = (params: SpecIndexDocumentParams): IndexDocument =>
{
  return indexDocumentSchema.parse({
    name: params.name,
    owner: 'acme',
    versions: params.versions,
    isCheckedByPlatform: params.isCheckedByPlatform ?? true,
  });
};
