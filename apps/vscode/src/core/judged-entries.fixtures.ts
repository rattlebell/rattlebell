import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { SpecAnsweredVersion } from '@rattlebell/resolver/range-judgment.fixtures';

import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecPackageDocumentFromVersions, specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { buildSpecAnsweredVersion, SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';

import type { EntryJudgment } from './entry-judgment.ts';
import type { EntryLookupAnswered, EntryPlan } from './lookup-plan.ts';
import type { ManifestListName } from './manifest-text.ts';

import { judgeEntry } from './entry-judgment.ts';
import { planEntry } from './lookup-plan.ts';
import { readManifestText } from './manifest-text.ts';

export type { SpecAnsweredVersion } from '@rattlebell/resolver/range-judgment.fixtures';
export { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';

export const SPEC_HTTP = packageNameSchema.parse('acme__http');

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
      versions: versions.map((version) =>
      {
        return buildSpecAnsweredVersion(SPEC_HTTP, { description: 'An HTTP parser.', ...version });
      }),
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

  return plan.kind === 'settled'
    ? plan.judgment
    : judgeEntry({ plan: plan, lookup: buildSpecAnswer(params.versions), now: SPEC_NOW });
};
