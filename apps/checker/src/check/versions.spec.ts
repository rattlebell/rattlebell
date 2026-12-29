import type { CheckRun, DependencyCombination } from '@rattlebell/contract/checks';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import type { SourcedPackage } from '../package-source.ts';

import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import {
  buildSpecPackageDocument,
  checkIdentity,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from '../checked-packages.fixtures.ts';
import { buildCheckCombination, listCheckedVersions } from './versions.ts';

const queuedAt = '2026-12-20T10:00:00.000Z';

const runningCheck: CheckRun = {
  ...checkIdentity,
  progress: 'running',
  queuedAt: queuedAt,
  startedAt: '2026-12-21T09:00:00.000Z',
  dependencies: { [textName]: textVersion },
};

const combination: DependencyCombination = { [textName]: textVersion, [parserName]: parserVersion };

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

const buildSourcedPackage = (document: PackageDocument): SourcedPackage =>
{
  return {
    document: document,
    loadTarball: (version) => Promise.resolve({ success: false, error: `the load of ${document.name} ${version}` }),
  };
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
  it('names the version under check beside the versions below it', () =>
  {
    expect(buildCheckCombination(checkIdentity, runningCheck)).toEqual({ success: true, value: combination });
  });

  it('keeps the version under check, whatever the dependencies name', () =>
  {
    const checkRun = { ...runningCheck, dependencies: { [parserName]: versionSchema.parse('1.3.0') } };

    expect(buildCheckCombination(checkIdentity, checkRun)).toEqual({
      success: true,
      value: { [parserName]: parserVersion },
    });
  });

  it.each<{ title: string; checkRun: CheckRun; reason: string; }>([
    {
      title: 'another version',
      checkRun: { ...runningCheck, version: versionSchema.parse('1.5.0') },
      reason: 'the registry answered a check of another version or compiler',
    },
    {
      title: 'another compiler',
      checkRun: { ...runningCheck, compiler: buildSpecFoundationCompiler('0.1.0-preview.4', 'd'.repeat(40)) },
      reason: 'the registry answered a check of another version or compiler',
    },
    {
      title: 'a check that does not run',
      checkRun: { ...checkIdentity, progress: 'queued', queuedAt: queuedAt },
      reason: 'the check is queued, not running',
    },
  ])('fails for the run of $title', (testCase) =>
  {
    expect(buildCheckCombination(checkIdentity, testCase.checkRun)).toEqual({
      success: false,
      error: testCase.reason,
    });
  });
});

describe('listCheckedVersions', () =>
{
  it('answers the listed integrity and size of each version, and the load of its own tarball', async () =>
  {
    const versions = listCheckedVersions({
      combination: combination,
      packages: [buildParserDocument('^2.0.0'), buildSpecPackageDocument(textPackage)].map(buildSourcedPackage),
    });
    const loadTarball: unknown = expect.any(Function);

    expect(versions).toEqual({
      success: true,
      value: [
        {
          name: textName,
          version: textVersion,
          integrity: buildSpecIntegrity('t'),
          sizeBytes: 200,
          loadTarball: loadTarball,
        },
        {
          name: parserName,
          version: parserVersion,
          integrity: buildSpecIntegrity('a'),
          sizeBytes: 100,
          loadTarball: loadTarball,
        },
      ],
    });

    const loads = versions.success ? await Promise.all(versions.value.map((version) => version.loadTarball())) : [];

    expect(loads).toEqual([
      { success: false, error: 'the load of core_text 2.0.1' },
      { success: false, error: 'the load of acme__parser 1.4.0' },
    ]);
  });

  it.each([
    { title: 'the registry does not list', documents: [] },
    { title: 'was unpublished', documents: [buildSpecPackageDocument(textPackage, 'unpublished')] },
  ])('fails for a version that $title', (testCase) =>
  {
    const versions = listCheckedVersions({
      combination: combination,
      packages: [buildParserDocument('^2.0.0'), ...testCase.documents].map(buildSourcedPackage),
    });

    expect(versions).toEqual({
      success: false,
      error: 'the registry lists no published version 2.0.1 of core_text',
    });
  });

  it('fails for a version outside the range a package of the check declares', () =>
  {
    const versions = listCheckedVersions({
      combination: combination,
      packages: [buildParserDocument('^3.0.0'), buildSpecPackageDocument(textPackage)].map(buildSourcedPackage),
    });

    expect(versions).toEqual({
      success: false,
      error: 'acme__parser 1.4.0 asks for core_text ^3.0.0, and the check names 2.0.1',
    });
  });

  it('leaves a dependency the check does not name to the reading of the packages', () =>
  {
    const versions = listCheckedVersions({
      combination: { [parserName]: parserVersion },
      packages: [buildSourcedPackage(buildParserDocument('^2.0.0'))],
    });

    expect(versions.success).toBe(true);
  });
});
