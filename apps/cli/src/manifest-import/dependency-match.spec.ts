import type { BellErrorCode, BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { packageDocumentSchema } from '@rattlebell/contract/package-document';
import { buildSpecVersionAdvisory, buildSpecVersionEntry } from '@rattlebell/contract/package-document.fixtures';
import { rangeSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type { DependencyMatch, RegistryDependency, UndecidedReason } from './dependency-match.ts';

import { buildSpecAgedPackageDocument } from '../testing/package-documents.ts';
import { findLookupError, listLookupNames, matchDependency } from './dependency-match.ts';
import { buildForeignDependency } from './foreign/package.fixtures.ts';

type DocumentAnswer = BellResult<PackageDocument>;

const NOW = new Date('2026-06-01T00:00:00.000Z');

const buildDependency = (fields: Partial<RegistryDependency> = {}): RegistryDependency =>
{
  return {
    ...buildForeignDependency(),
    source: { kind: 'github', owner: 'Acme-Labs', origin: 'github.com/Acme-Labs/bits' },
    ...fields,
  };
};

const buildAnswer = (params: { name: string; owner: string; versions: object[]; }): DocumentAnswer =>
{
  return { success: true, value: packageDocumentSchema.parse(params) };
};

const buildFailedAnswer = (code: BellErrorCode): DocumentAnswer =>
{
  return { success: false, error: { code: code, message: 'No document.', fix: 'Try again.' } };
};

const absentAnswer = buildFailedAnswer('not-found');
const unreachableAnswer = buildFailedAnswer('registry-unreachable');
const flatAnswer = buildAnswer({ name: 'bits', owner: 'stranger', versions: [buildSpecVersionEntry('1.2.0')] });
const scopedAnswer = buildAnswer({
  name: 'acme_labs__bits',
  owner: 'acme_labs',
  versions: [
    buildSpecVersionEntry('1.2.0'),
    buildSpecVersionEntry('1.3.0', { yank: { message: 'broken', yankedAt: '2026-01-02T00:00:00.000Z' } }),
    buildSpecVersionEntry('2.0.0-rc.1'),
  ],
});

const buildAgedAnswer = (versions: SpecAgedVersion[]): DocumentAnswer =>
{
  return { success: true, value: buildSpecAgedPackageDocument({ name: 'bits', now: NOW, versions: versions }) };
};

const unversionedDependency = buildDependency({
  requirement: null,
  range: null,
  source: { kind: 'github', owner: 'acme', origin: 'github.com/acme/bits' },
});

const buildUndecided = (reason: UndecidedReason): DependencyMatch =>
{
  return { kind: 'undecided', reason: reason };
};

describe('listLookupNames', () =>
{
  it('names the crate and the crate in the scope of its owner', () =>
  {
    expect(listLookupNames(buildDependency())).toEqual(['bits', 'acme_labs__bits']);
  });

  it('leaves out a name no package can have', () =>
  {
    const digitOwner = { kind: 'github' as const, owner: '2fa', origin: 'github.com/2fa/bits' };

    expect(listLookupNames(buildDependency({ source: digitOwner }))).toEqual(['bits']);
    expect(listLookupNames(buildDependency({ crateName: 'acme__bits' }))).toEqual(['acme__bits']);
    expect(listLookupNames(buildDependency({ crateName: 'my-bits' }))).toEqual([]);
  });

  it('names nothing for a dependency without a GitHub owner', () =>
  {
    expect(listLookupNames(buildDependency({ source: { kind: 'unnamed' } }))).toEqual([]);
  });
});

describe('findLookupError', () =>
{
  it('answers the error of a request the registry did not answer alone', () =>
  {
    expect(findLookupError(flatAnswer)).toBeNull();
    expect(findLookupError(absentAnswer)).toBeNull();
    expect(findLookupError(unreachableAnswer)).toMatchObject({ code: 'registry-unreachable' });
  });
});

describe('matchDependency', () =>
{
  it('takes the package of the named owner and never the one of a stranger', () =>
  {
    const match = matchDependency({ dependency: buildDependency(), answers: [flatAnswer, scopedAnswer], now: NOW });

    expect(match).toEqual({ kind: 'matched', name: 'acme_labs__bits', range: '^1.0.0' });
  });

  it('takes the caret range of the newest version an install takes now where the files name none', () =>
  {
    const answer = buildAgedAnswer([
      { version: '1.3.0' },
      { version: '1.4.0' },
      { version: '1.5.0', platform: 'refused' },
      { version: '1.6.0-rc.1' },
      { version: '2.0.0', hoursAgo: 0 },
    ]);

    expect(matchDependency({ dependency: unversionedDependency, answers: [answer], now: NOW })).toEqual({
      kind: 'matched',
      name: 'bits',
      range: '^1.4.0',
    });
  });

  it('builds the range on a young version that closes an advisory', () =>
  {
    const answer = buildAgedAnswer([
      { version: '1.4.0', advisories: [buildSpecVersionAdvisory()] },
      { version: '1.4.1', hoursAgo: 3 },
      { version: '1.5.0', hoursAgo: 2 },
    ]);

    expect(matchDependency({ dependency: unversionedDependency, answers: [answer], now: NOW })).toEqual({
      kind: 'matched',
      name: 'bits',
      range: '^1.4.1',
    });
  });

  it.each<{ reason: UndecidedReason; dependency?: Partial<RegistryDependency>; answers: DocumentAnswer[]; }>([
    { reason: 'no-package', answers: [absentAnswer, absentAnswer] },
    { reason: 'other-owner', answers: [flatAnswer, absentAnswer] },
    { reason: 'several-packages', answers: [scopedAnswer, scopedAnswer] },
    { reason: 'registry-not-reached', answers: [unreachableAnswer, scopedAnswer] },
    {
      reason: 'no-version-in-range',
      dependency: { range: rangeSchema.parse('^1.3.0') },
      answers: [scopedAnswer],
    },
    {
      reason: 'no-version-ready',
      dependency: unversionedDependency,
      answers: [buildAgedAnswer([{ version: '1.0.0', platform: 'refused' }, { version: '2.0.0', hoursAgo: 0 }])],
    },
    { reason: 'range-not-read', dependency: { range: null }, answers: [scopedAnswer] },
    { reason: 'no-owner-named', dependency: { source: { kind: 'unnamed' } }, answers: [] },
    { reason: 'no-owner-named', dependency: { source: { kind: 'other', origin: 'x.test/a.tgz' } }, answers: [] },
    { reason: 'no-package-name', dependency: { crateName: 'my-bits' }, answers: [] },
    { reason: 'same-folder', dependency: { source: { kind: 'same-folder' } }, answers: [] },
  ])('leaves a dependency undecided as $reason', ({ reason, dependency, answers }) =>
  {
    const match = matchDependency({ dependency: buildDependency(dependency), answers: answers, now: NOW });

    expect(match).toEqual(buildUndecided(reason));
  });
});
