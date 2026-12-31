import type { BellError } from '@rattlebell/contract/errors';
import type { SpecAnsweredVersion } from '@rattlebell/resolver/range-judgment.fixtures';

import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specCompiler,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';
import { specAcceptedElsewhereRefusal } from '@rattlebell/resolver/version-refusals.fixtures';
import { describe, expect, it } from 'vitest';

import type { EntryJudgment, EntryJudgmentJudged } from './entry-judgment.ts';
import type { LookupFailure } from './lookup-plan.ts';
import type { ManifestListName } from './manifest-text.ts';

import { judgeEntry } from './entry-judgment.ts';
import { buildSpecAnswer, judgeSpecEntry, planSpecEntry } from './judged-entries.fixtures.ts';

const expectJudged = (judgment: EntryJudgment): EntryJudgmentJudged =>
{
  if (judgment.kind !== 'judged')
  {
    throw new Error(`The entry is ${judgment.kind}.`);
  }

  return judgment;
};

type MarkCase = {
  title: string;
  range: string;
  list?: ManifestListName;
  versions: SpecAnsweredVersion[];
  marks: string[];
  newRange: string | null;
};

describe('judgeEntry', () =>
{
  it.each<MarkCase>([
    {
      title: 'the newest version is taken',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '1.2.0' }],
      marks: [],
      newRange: null,
    },
    {
      title: 'a newer version is outside the range',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0' }],
      marks: ['newer'],
      newRange: '^2.0.0',
    },
    {
      title: 'the newer version has no caret range',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '9007199254740991.0.0' }],
      marks: ['newer'],
      newRange: '9007199254740991.0.0',
    },
    {
      title: 'the newer version is a prerelease',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0-rc.1' }],
      marks: [],
      newRange: null,
    },
    {
      title: 'the newer version is refused',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0', platform: 'refused' }],
      marks: [],
      newRange: null,
    },
    {
      title: 'the newer version is deprecated',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0', deprecatedFor: 'Old.' }],
      marks: [],
      newRange: null,
    },
    {
      title: 'the newest version is deprecated above a newer one that is not',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0' }, { version: '3.0.0', deprecatedFor: 'Old.' }],
      marks: ['newer'],
      newRange: '^2.0.0',
    },
    {
      title: 'the taken version and the newest one are deprecated around one that is not',
      range: '^1.0.0',
      versions: [
        { version: '1.0.0', deprecatedFor: 'Old.' },
        { version: '2.0.0' },
        { version: '3.0.0', deprecatedFor: 'Old.' },
      ],
      marks: ['deprecated', 'newer'],
      newRange: '^2.0.0',
    },
    {
      title: 'no version satisfies the range and the newest one is deprecated above one that is not',
      range: '^9.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0' }, { version: '3.0.0', deprecatedFor: 'Old.' }],
      marks: ['takes-nothing'],
      newRange: '^2.0.0',
    },
    {
      title: 'the caret range of the newer version would take a deprecated one',
      range: '^1.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0' }, { version: '2.1.0', deprecatedFor: 'Old.' }],
      marks: ['newer'],
      newRange: null,
    },
    {
      title: 'the range takes the best version that is not deprecated',
      range: '^2.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0' }, { version: '3.0.0', deprecatedFor: 'Old.' }],
      marks: [],
      newRange: null,
    },
    {
      title: 'the taken version is deprecated and only an older one is not',
      range: '^2.0.0',
      versions: [{ version: '2.0.0' }, { version: '2.1.0', deprecatedFor: 'Old.' }],
      marks: ['deprecated'],
      newRange: null,
    },
    {
      title: 'the newer version is young and closes the advisory of a deprecated one',
      range: '^1.0.0',
      versions: [
        { version: '1.0.0' },
        { version: '2.0.0', deprecatedFor: 'Old.', advisories: [buildSpecVersionAdvisory()] },
        { version: '2.0.1', isYoung: true },
      ],
      marks: ['newer'],
      newRange: '^2.0.1',
    },
    {
      title: 'a deprecated version closes the advisory before a young one',
      range: '^1.0.0',
      versions: [
        { version: '1.0.0' },
        { version: '2.0.0', advisories: [buildSpecVersionAdvisory()] },
        { version: '2.0.1', deprecatedFor: 'Old.' },
        { version: '2.0.2', isYoung: true },
      ],
      marks: ['newer'],
      newRange: null,
    },
    {
      title: 'an accepted version stands between a failed proof and a deprecated version',
      range: '1.0.0',
      list: 'failedProofDependencies',
      versions: [
        { version: '1.0.0', platform: 'refused' },
        { version: '1.1.0' },
        { version: '1.2.0', deprecatedFor: 'Old.' },
      ],
      marks: ['newer'],
      newRange: '1.1.0',
    },
    {
      title: 'the taken version is deprecated beside a newer one',
      range: '^1.0.0',
      versions: [{ version: '1.0.0', deprecatedFor: 'Old.' }, { version: '2.0.0' }],
      marks: ['deprecated', 'newer'],
      newRange: '^2.0.0',
    },
    {
      title: 'no version satisfies the range',
      range: '^9.0.0',
      versions: [{ version: '1.2.0' }],
      marks: ['takes-nothing'],
      newRange: '^1.2.0',
    },
    {
      title: 'no version satisfies the range and the best one is deprecated',
      range: '^9.0.0',
      versions: [{ version: '1.2.0', deprecatedFor: 'Old.' }],
      marks: ['takes-nothing'],
      newRange: null,
    },
    { title: 'the package has no version', range: '*', versions: [], marks: ['takes-nothing'], newRange: null },
    {
      title: 'every version of the range is yanked',
      range: '^1.0.0',
      versions: [{ version: '1.0.0', yankedFor: 'Broken.' }],
      marks: ['takes-nothing'],
      newRange: null,
    },
    {
      title: 'the platform holds the range back',
      range: '^2.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0', platform: 'pending' }],
      marks: ['takes-nothing'],
      newRange: '^1.0.0',
    },
    {
      title: 'the version of the range only has to come of age',
      range: '^2.0.0',
      versions: [{ version: '1.0.0' }, { version: '2.0.0', isYoung: true }],
      marks: [],
      newRange: null,
    },
    {
      title: 'the range takes an unchecked version above the accepted best one',
      range: '^3.0.0',
      list: 'unsafeDependencies',
      versions: [{ version: '2.0.0' }, { version: '3.0.0', platform: 'not-checked' }],
      marks: [],
      newRange: null,
    },
    {
      title: 'an accepted version stands above a failed proof',
      range: '1.0.0',
      list: 'failedProofDependencies',
      versions: [{ version: '1.0.0', platform: 'refused' }, { version: '1.1.0' }],
      marks: ['newer'],
      newRange: '1.1.0',
    },
    {
      title: 'an override is behind',
      range: '^1.0.0',
      list: 'overrides',
      versions: [{ version: '1.0.0' }, { version: '2.0.0' }],
      marks: ['newer'],
      newRange: '^2.0.0',
    },
  ])('marks $marks and offers $newRange where $title', ({ range, list, versions, marks, newRange }) =>
  {
    const judgment = expectJudged(judgeSpecEntry({ range: range, versions: versions, list: list ?? 'dependencies' }));

    expect(judgment.marks.map((mark) => mark.kind)).toEqual(marks);
    expect(judgment.newRange).toBe(newRange);
  });

  it.each(['2.1.0', '3.0.0'])('names 2.0.0 as the newer version below a deprecated %s', (deprecatedVersion) =>
  {
    const versions: SpecAnsweredVersion[] = [
      { version: '1.0.0' },
      { version: '2.0.0' },
      { version: deprecatedVersion, deprecatedFor: 'Old.' },
    ];

    expect(expectJudged(judgeSpecEntry({ range: '^1.0.0', versions: versions })).marks).toEqual([
      { kind: 'newer', version: '2.0.0' },
    ]);
  });

  it('describes the version the range takes with the compiler of its check', () =>
  {
    expect(judgeSpecEntry({ range: '^1.0.0', versions: [{ version: '1.0.0' }, { version: '2.0.0' }] })).toMatchObject({
      described: { version: { version: '1.0.0' }, platformCheck: { kind: 'proved', compiler: specCompiler } },
      newest: { version: '2.0.0', refusal: null },
    });
  });

  it('names the compiler of the check that counts for a file without a pin', () =>
  {
    const plan = planSpecEntry({ dependencies: { acme__http: '*' } });

    if (plan.kind !== 'lookup')
    {
      throw new Error('The entry needs no lookup.');
    }

    const answer = buildSpecAnswer([{ version: '1.0.0', platform: specAcceptedElsewhere }], null);

    expect(judgeEntry({ plan: plan, answer: answer, now: SPEC_NOW })).toMatchObject({
      described: { platformCheck: { kind: 'proved', compiler: specOtherCompiler } },
    });
  });

  it('describes the newest published version, yanked or not, where the range takes none', () =>
  {
    const versions: SpecAnsweredVersion[] = [
      { version: '1.0.0', platform: specAcceptedElsewhere },
      { version: '1.1.0', platform: specAcceptedElsewhere, yankedFor: 'Broken.' },
      { version: '1.2.0', isUnpublished: true },
    ];

    expect(judgeSpecEntry({ range: '^9.0.0', versions: versions })).toMatchObject({
      described: {
        version: { version: '1.1.0' },
        platformCheck: { kind: 'refused', refusal: specAcceptedElsewhereRefusal },
      },
      newest: { version: '1.0.0', refusal: specAcceptedElsewhereRefusal },
    });
  });

  it('describes nothing of a package without a published version', () =>
  {
    expect(judgeSpecEntry({ range: '*', versions: [{ version: '1.0.0', isUnpublished: true }] })).toMatchObject({
      described: null,
      newest: null,
    });
  });

  it('says why bell would not take the newest version yet', () =>
  {
    const versions = [{ version: '1.0.0' }, { version: '1.1.0', isYoung: true }];

    expect(judgeSpecEntry({ range: '^1.0.0', versions: versions })).toMatchObject({
      rangeJudgment: { version: { version: '1.0.0' } },
      newest: { version: '1.1.0', refusal: { kind: 'too-young' } },
    });
  });

  const registryError: BellError = { code: 'not-found', message: 'No such package.', fix: 'Check the name.' };

  it.each<LookupFailure>([
    { kind: 'lookups-off' },
    { kind: 'no-registry' },
    { kind: 'registry-failed', error: registryError },
    { kind: 'compiler-not-listed', pin: SPEC_PIN },
  ])('passes on the failure $kind', (failure) =>
  {
    const plan = planSpecEntry({ dependencies: { acme__http: '*' } });

    if (plan.kind !== 'lookup')
    {
      throw new Error('The entry needs no lookup.');
    }

    expect(judgeEntry({ plan: plan, answer: failure, now: SPEC_NOW })).toEqual({ kind: 'unjudged', reason: failure });
  });
});
