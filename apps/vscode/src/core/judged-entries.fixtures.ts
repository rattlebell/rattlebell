import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { packageNameSchema } from '@rattlebell/contract/names';
import { packageVersionSchema } from '@rattlebell/contract/package-document';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specCompiler,
  specDeprecation,
} from '@rattlebell/contract/package-document.fixtures';

import type { EntryJudgment } from './entry-judgment.ts';
import type { EntryLookupAnswered, EntryPlan } from './lookup-plan.ts';
import type { ManifestListName } from './manifest-text.ts';

import { judgeEntry } from './entry-judgment.ts';
import { planEntry } from './lookup-plan.ts';
import { readManifestText } from './manifest-text.ts';

export const SPEC_NOW = new Date('2026-06-01T00:00:00.000Z');
export const SPEC_HTTP = packageNameSchema.parse('acme__http');

export type SpecAnsweredVersion = {
  version: string;
  platform?: SpecPlatform;
  description?: string;
  // The message of its yank.
  yankedFor?: string;
  // The message of its deprecation.
  deprecatedFor?: string;
  isYoung?: boolean;
  isUnpublished?: boolean;
};

const buildAnsweredVersion = (params: SpecAnsweredVersion): ReturnType<typeof buildSpecPackageVersion> =>
{
  const version = buildSpecPackageVersion({
    name: SPEC_HTTP,
    version: params.version,
    integrity: `sha256-${'A'.repeat(43)}=`,
    publishedAt: params.isYoung === true ? '2026-05-31T23:00:00.000Z' : '2026-01-01T00:00:00.000Z',
    platform: params.platform ?? 'accepted',
    state: params.isUnpublished === true ? 'unpublished' : 'published',
    yank: params.yankedFor === undefined
      ? null
      : { message: params.yankedFor, yankedAt: '2026-02-01T00:00:00.000Z' },
    deprecation: params.deprecatedFor === undefined
      ? null
      : { ...specDeprecation, message: params.deprecatedFor },
  });

  return packageVersionSchema.parse({ ...version, description: params.description ?? 'An HTTP parser.' });
};

// What the registry says of SPEC_HTTP.
export const buildSpecAnswer = (
  versions: SpecAnsweredVersion[],
  compiler: CompilerIdentity | null = specCompiler,
): EntryLookupAnswered =>
{
  return {
    kind: 'answered',
    document: buildSpecPackageDocumentFromVersions({
      name: SPEC_HTTP,
      versions: versions.map(buildAnsweredVersion),
    }),
    compiler: compiler,
  };
};

// The plan of the entry of SPEC_HTTP in the list.
export const planSpecEntry = (manifest: object, list: ManifestListName = 'dependencies'): EntryPlan =>
{
  const reading = readManifestText(JSON.stringify(manifest));
  const entry = reading.entries.find((candidate) => candidate.list === list && candidate.name === SPEC_HTTP);

  if (entry === undefined)
  {
    throw new Error(`The manifest holds no entry of ${SPEC_HTTP} in ${list}.`);
  }

  return planEntry(reading, entry);
};

export const judgeSpecEntry = (params: {
  range: string;
  versions: SpecAnsweredVersion[];
  list?: ManifestListName;
}): EntryJudgment =>
{
  const list = params.list ?? 'dependencies';
  const plan = planSpecEntry({ minimumReleaseAgeHours: 24, [list]: { [SPEC_HTTP]: params.range } }, list);

  return plan.kind === 'settled' ? plan.judgment : judgeEntry(plan, buildSpecAnswer(params.versions), SPEC_NOW);
};
