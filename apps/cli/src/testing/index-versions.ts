import type { IndexDocument, IndexVersion, VersionYank } from '@rattlebell/contract/index-document';
import type { indexPlatformCheckSchema, PlatformCheckState } from '@rattlebell/contract/platform-checks';
import type { z } from 'zod';

import { indexDocumentSchema, indexVersionSchema } from '@rattlebell/contract/index-document';

export const SPEC_RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

export type SpecPlatformCheck = z.input<typeof indexPlatformCheckSchema>;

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
  platform?: PlatformCheckState | null;
  platformChecks?: SpecPlatformCheck[];
};

export type SpecIndexDocumentParams = {
  name: string;
  versions: IndexVersion[];
  isCheckedByPlatform?: boolean;
};

// The check of a version the platform accepted with each of the given combinations of the versions below it.
export const buildSpecAcceptedCheck = (acceptedCombinations: Record<string, string>[]): SpecPlatformCheck =>
{
  return { rattle: SPEC_RATTLE_REVISION, state: 'accepted', acceptedCombinations: acceptedCombinations };
};

// One check of a single toolchain, so the version reads as its state. The empty combination contradicts no version
// below, so a case about anything else needs to list none.
const buildDefaultPlatformChecks = (platform: PlatformCheckState | null): SpecPlatformCheck[] =>
{
  if (platform === null)
  {
    return [];
  }

  if (platform === 'accepted')
  {
    return [buildSpecAcceptedCheck([{}])];
  }

  return [{ rattle: SPEC_RATTLE_REVISION, state: platform }];
};

// One version of an index document of a spec: each field a case leaves out takes a fixed value, and the schema
// brands the rest. A version the case gives no platform state reads as accepted; null leaves it without a check, so a
// checked document reads it as pending. A case that gives platformChecks replaces what its platform state stands for.
export const buildSpecIndexVersion = (params: SpecIndexVersionParams): IndexVersion =>
{
  const platform = params.platform === undefined ? 'accepted' : params.platform;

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
    platformChecks: params.platformChecks ?? buildDefaultPlatformChecks(platform),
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
