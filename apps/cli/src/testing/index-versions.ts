import type { IndexVersion, VersionYank } from '@rattlebell/contract/index-document';
import type { PlatformCheckState } from '@rattlebell/contract/platform-checks';

import { indexVersionSchema } from '@rattlebell/contract/index-document';

const SPEC_RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

// One version of an index document of a spec: each field a case leaves out takes a fixed value, and the schema
// brands the rest.
export const buildSpecIndexVersion = (params: {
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
}): IndexVersion =>
{
  // One check of a single toolchain, so the version reads as its state.
  const platformChecks = params.platform === undefined || params.platform === null
    ? []
    : [{ rattle: SPEC_RATTLE_REVISION, state: params.platform }];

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
