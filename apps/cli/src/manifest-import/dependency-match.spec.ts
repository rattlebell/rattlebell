import { packageDocumentSchema } from '@rattlebell/contract/package-document';
import { buildSpecVersionEntry } from '@rattlebell/contract/package-document.fixtures';
import { rangeSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { DependencyMatch, DocumentLookup, UndecidedReason } from './dependency-match.ts';
import type { ForeignDependency } from './foreign/package.ts';

import { listLookupNames, matchDependency } from './dependency-match.ts';

const caretRange = rangeSchema.parse('^1.0.0');

const buildDependency = (fields: Partial<ForeignDependency> = {}): ForeignDependency =>
{
  return {
    crateName: 'bits',
    requirement: '1.0.0',
    range: caretRange,
    source: { kind: 'github', owner: 'Acme-Labs', origin: 'github.com/Acme-Labs/bits' },
    ...fields,
  };
};

const buildLookup = (params: { name: string; owner: string; versions: object[]; }): DocumentLookup =>
{
  return { kind: 'found', document: packageDocumentSchema.parse(params) };
};

const flatLookup = buildLookup({ name: 'bits', owner: 'stranger', versions: [buildSpecVersionEntry('1.2.0')] });
const scopedLookup = buildLookup({
  name: 'acme_labs__bits',
  owner: 'acme_labs',
  versions: [
    buildSpecVersionEntry('1.2.0'),
    buildSpecVersionEntry('1.3.0', { yank: { message: 'broken', yankedAt: '2026-01-02T00:00:00.000Z' } }),
    buildSpecVersionEntry('2.0.0-rc.1'),
  ],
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

describe('matchDependency', () =>
{
  it('takes the package of the named owner and never the one of a stranger', () =>
  {
    expect(matchDependency(buildDependency(), [flatLookup, scopedLookup])).toEqual({
      kind: 'matched',
      name: 'acme_labs__bits',
      range: '^1.0.0',
    });
  });

  it('takes the caret range of the newest version a resolution takes where the files name none', () =>
  {
    const dependency = buildDependency({ requirement: null, range: null });

    expect(matchDependency(dependency, [flatLookup, scopedLookup])).toMatchObject({ range: '^1.2.0' });
  });

  it.each<{ reason: UndecidedReason; dependency?: Partial<ForeignDependency>; lookups: DocumentLookup[]; }>([
    { reason: 'no-package', lookups: [{ kind: 'absent' }, { kind: 'absent' }] },
    { reason: 'other-owner', lookups: [flatLookup, { kind: 'absent' }] },
    { reason: 'several-packages', lookups: [scopedLookup, scopedLookup] },
    { reason: 'registry-not-reached', lookups: [{ kind: 'unanswered' }, scopedLookup] },
    {
      reason: 'no-version-in-range',
      dependency: { range: rangeSchema.parse('^1.3.0') },
      lookups: [scopedLookup],
    },
    { reason: 'range-not-read', dependency: { range: null }, lookups: [scopedLookup] },
    { reason: 'no-owner-named', dependency: { source: { kind: 'unnamed' } }, lookups: [] },
    { reason: 'no-owner-named', dependency: { source: { kind: 'other', origin: 'x.test/a.tgz' } }, lookups: [] },
    { reason: 'no-package-name', dependency: { crateName: 'my-bits' }, lookups: [] },
    { reason: 'same-folder', dependency: { source: { kind: 'same-folder' } }, lookups: [] },
  ])('leaves a dependency undecided as $reason', ({ reason, dependency, lookups }) =>
  {
    expect(matchDependency(buildDependency(dependency), lookups)).toEqual(buildUndecided(reason));
  });

  it('leaves a dependency by path to the disk', () =>
  {
    const source = { kind: 'path' as const, folder: { file: 'Rattle.json', path: '../bits' } };

    expect(matchDependency(buildDependency({ source: source }), [])).toBeNull();
  });
});
