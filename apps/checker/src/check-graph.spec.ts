import type { PackageDocument } from '@rattlebell/contract/package-document';

import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildCheckCombination, buildCheckGraph } from './check-graph.ts';
import {
  buildSpecPackageDocument,
  checkIdentity,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';

const combination = buildCheckCombination(checkIdentity, { [textName]: textVersion });

const buildParserDocument = (textRange: string): PackageDocument =>
{
  return buildSpecPackageDocument({
    name: parserName,
    version: parserVersion,
    dependencies: { [textName]: textRange },
    integrity: buildSpecIntegrity('a'),
    sizeBytes: 100,
  });
};

const textPackage = {
  name: textName,
  version: textVersion,
  dependencies: {},
  integrity: buildSpecIntegrity('t'),
  sizeBytes: 200,
};

describe('buildCheckCombination', () =>
{
  it('keeps the version under check, whatever the dependencies name', () =>
  {
    expect(buildCheckCombination(checkIdentity, { [parserName]: versionSchema.parse('1.3.0') })).toEqual({
      [parserName]: parserVersion,
    });
  });
});

describe('buildCheckGraph', () =>
{
  it('answers the listed integrity and size of each version', () =>
  {
    const graph = buildCheckGraph({
      combination: combination,
      documents: [buildParserDocument('^2.0.0'), buildSpecPackageDocument(textPackage)],
    });

    expect(graph).toEqual({
      kind: 'complete',
      versions: [
        { name: textName, version: textVersion, integrity: buildSpecIntegrity('t'), sizeBytes: 200 },
        { name: parserName, version: parserVersion, integrity: buildSpecIntegrity('a'), sizeBytes: 100 },
      ],
    });
  });

  it.each([
    { title: 'the registry does not list', documents: [] },
    { title: 'was unpublished', documents: [buildSpecPackageDocument(textPackage, 'unpublished')] },
  ])('is broken for a version that $title', (testCase) =>
  {
    const graph = buildCheckGraph({
      combination: combination,
      documents: [buildParserDocument('^2.0.0'), ...testCase.documents],
    });

    expect(graph).toEqual({
      kind: 'broken',
      reason: 'the registry lists no published version 2.0.1 of core_text',
    });
  });

  it('is broken for a version outside the range a package of the check declares', () =>
  {
    const graph = buildCheckGraph({
      combination: combination,
      documents: [buildParserDocument('^3.0.0'), buildSpecPackageDocument(textPackage)],
    });

    expect(graph).toEqual({
      kind: 'broken',
      reason: 'acme__parser 1.4.0 asks for core_text ^3.0.0, and the check names 2.0.1',
    });
  });

  it('leaves a dependency the check does not name to the reading of the packages', () =>
  {
    const graph = buildCheckGraph({
      combination: buildCheckCombination(checkIdentity, {}),
      documents: [buildParserDocument('^2.0.0')],
    });

    expect(graph.kind).toBe('complete');
  });
});
