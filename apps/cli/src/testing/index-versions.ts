import type { IndexVersion, VersionYank } from '@rattlebell/contract/index-document';

import { indexVersionSchema } from '@rattlebell/contract/index-document';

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
  platformChecks?: IndexVersion['platformChecks'];
}): IndexVersion =>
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
    platformChecks: params.platformChecks ?? [],
    repository: params.repository ?? null,
    keywords: params.keywords ?? [],
    yank: params.yank ?? null,
    publisher: params.publisher ?? null,
    trustedPublisher: null,
  });
};
