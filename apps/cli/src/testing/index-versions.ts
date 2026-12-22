import type { IndexDocument, IndexVersion, VersionYank } from '@rattlebell/contract/index-document';
import type { PlatformCheckState } from '@rattlebell/contract/platform-checks';

import { indexDocumentSchema, indexVersionSchema } from '@rattlebell/contract/index-document';

const SPEC_RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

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
};

export type SpecIndexDocumentParams = {
  name: string;
  versions: IndexVersion[];
  isCheckedByPlatform?: boolean;
};

// One version of an index document of a spec: each field a case leaves out takes a fixed value, and the schema
// brands the rest. A version the case gives no platform state reads as accepted; null leaves it without a check, so a
// checked document reads it as pending.
export const buildSpecIndexVersion = (params: SpecIndexVersionParams): IndexVersion =>
{
  const platform = params.platform === undefined ? 'accepted' : params.platform;
  // One check of a single toolchain, so the version reads as its state.
  const platformChecks = platform === null ? [] : [{ rattle: SPEC_RATTLE_REVISION, state: platform }];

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
    platformChecks: platformChecks,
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
