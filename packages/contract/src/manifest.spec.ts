import { describe, expect, it } from 'vitest';

import type { DependencyListName } from './manifest.ts';

import { MINIMUM_RELEASE_AGE_MAX_HOURS } from './limits.ts';
import {
  findDependencyList,
  getDirectDependencies,
  getEffectiveRange,
  installedManifestSchema,
  manifestSchema,
  overridesSchema,
  publishedManifestSchema,
  removeManifestDependencies,
} from './manifest.ts';
import { packageNameSchema } from './names.ts';
import { rangeSchema } from './versions.ts';

const RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

const MANIFEST = {
  name: 'acme__demo',
  version: '1.0.0',
  description: 'A demo package.',
  license: 'MIT',
};

describe('manifestSchema', () =>
{
  it('reads a project without the key rattle as one that pins no toolchain', () =>
  {
    expect(manifestSchema.parse(MANIFEST).rattle).toBeNull();
  });

  it.each([RATTLE_REVISION, null])('accepts the key rattle as %j', (rattle) =>
  {
    expect(manifestSchema.parse({ ...MANIFEST, rattle: rattle }).rattle).toBe(rattle);
  });

  const refusedRevisions = [RATTLE_REVISION.toUpperCase(), RATTLE_REVISION.slice(0, 7), 'main', ''];

  it.each(refusedRevisions)('refuses the key rattle as %j', (rattle) =>
  {
    expect(manifestSchema.safeParse({ ...MANIFEST, rattle: rattle }).success).toBe(false);
  });

  it('accepts minimumReleaseAgeHours at its bound and refuses one hour above it', () =>
  {
    expect(
      manifestSchema.parse({ ...MANIFEST, minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_MAX_HOURS })
        .minimumReleaseAgeHours,
    ).toBe(MINIMUM_RELEASE_AGE_MAX_HOURS);

    const parsed = manifestSchema.safeParse({
      ...MANIFEST,
      minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_MAX_HOURS + 1,
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.some((issue) => issue.path.includes('minimumReleaseAgeHours'))).toBe(true);
  });

  it('reads a manifest without overrides as one with none', () =>
  {
    expect(manifestSchema.parse(MANIFEST).overrides).toEqual({});
  });

  it('reads overrides as ranges by package name and refuses a path', () =>
  {
    expect(manifestSchema.parse({ ...MANIFEST, overrides: { text_utf8: '^2.0.0' } }).overrides).toEqual({
      text_utf8: '^2.0.0',
    });
    expect(manifestSchema.safeParse({ ...MANIFEST, overrides: { text_utf8: { path: '../text' } } }).success).toBe(
      false,
    );
  });

  it('reads a manifest without unsafeDependencies as one with none', () =>
  {
    expect(manifestSchema.parse(MANIFEST).unsafeDependencies).toEqual({});
  });

  it('reads unsafeDependencies as ranges by package name and refuses a path', () =>
  {
    expect(manifestSchema.parse({ ...MANIFEST, unsafeDependencies: { text_utf8: '^2.0.0' } }).unsafeDependencies)
      .toEqual({ text_utf8: '^2.0.0' });
    expect(
      manifestSchema.safeParse({ ...MANIFEST, unsafeDependencies: { text_utf8: { path: '../text' } } }).success,
    ).toBe(false);
  });

  it('reads a manifest without failedProofDependencies as one with none', () =>
  {
    expect(manifestSchema.parse(MANIFEST).failedProofDependencies).toEqual({});
  });

  it('reads failedProofDependencies as exact versions by package name', () =>
  {
    const manifest = manifestSchema.parse({ ...MANIFEST, failedProofDependencies: { text_utf8: '2.0.0' } });

    expect(manifest.failedProofDependencies).toEqual({ text_utf8: '2.0.0' });
  });

  it.each(['^2.0.0', '*', '=2.0.0', { path: '../text' }])('refuses %j in failedProofDependencies', (entry) =>
  {
    expect(manifestSchema.safeParse({ ...MANIFEST, failedProofDependencies: { text_utf8: entry } }).success)
      .toBe(false);
  });

  it.each([
    ['dependencies', 'unsafeDependencies'],
    ['dependencies', 'failedProofDependencies'],
    ['unsafeDependencies', 'failedProofDependencies'],
  ])('refuses a name in both %s and %s, and names the field of the second', (firstListName, secondListName) =>
  {
    const parsed = manifestSchema.safeParse({
      ...MANIFEST,
      [firstListName]: { text_utf8: '1.0.0', json: '1.0.0' },
      [secondListName]: { text_utf8: '1.0.0' },
    });

    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({
        path: [secondListName, 'text_utf8'],
        message: `stands in ${firstListName} too, but a name stands in one list only`,
      }),
    ]);
  });
});

describe('getDirectDependencies', () =>
{
  it('answers the entries of every list of a manifest in one record', () =>
  {
    const manifest = manifestSchema.parse({
      ...MANIFEST,
      dependencies: { file_path: '^1.0.0', text_case: { path: '../text_case' } },
      unsafeDependencies: { text_utf8: '^2.0.0' },
      failedProofDependencies: { json: '3.1.0' },
    });

    expect(getDirectDependencies(manifest)).toEqual({
      file_path: '^1.0.0',
      text_case: { path: '../text_case' },
      text_utf8: '^2.0.0',
      json: '3.1.0',
    });
  });
});

describe('findDependencyList', () =>
{
  const manifest = manifestSchema.parse({
    ...MANIFEST,
    dependencies: { file_path: '^1.0.0' },
    unsafeDependencies: { text_utf8: '^2.0.0' },
    failedProofDependencies: { json: '3.1.0' },
  });

  it.each<[string, DependencyListName | null]>([
    ['file_path', 'dependencies'],
    ['text_utf8', 'unsafeDependencies'],
    ['json', 'failedProofDependencies'],
    ['text_case', null],
    // Object.prototype holds the name.
    ['constructor', null],
  ])('answers for %s the list %s', (nameText, listName) =>
  {
    expect(findDependencyList(manifest, packageNameSchema.parse(nameText))).toBe(listName);
  });
});

describe('removeManifestDependencies', () =>
{
  it('takes each name out of whichever list holds it and keeps the others', () =>
  {
    const manifest = manifestSchema.parse({
      ...MANIFEST,
      dependencies: { file_path: '^1.0.0', text_case: { path: '../text_case' } },
      unsafeDependencies: { text_utf8: '^2.0.0', json: '^3.0.0' },
      failedProofDependencies: { sha2: '1.0.0', beasync: '0.2.0' },
    });
    const names = ['text_case', 'text_utf8', 'sha2', 'serde'].map((name) => packageNameSchema.parse(name));
    const removed = removeManifestDependencies(manifest, names);

    expect(removed.dependencies).toEqual({ file_path: '^1.0.0' });
    expect(removed.unsafeDependencies).toEqual({ json: '^3.0.0' });
    expect(removed.failedProofDependencies).toEqual({ beasync: '0.2.0' });
  });
});

describe('getEffectiveRange', () =>
{
  const overrides = overridesSchema.parse({ text_utf8: '^2.0.0' });
  const declaredRange = rangeSchema.parse('^1.0.0');

  it('takes the override of a name in place of the declared range', () =>
  {
    const name = packageNameSchema.parse('text_utf8');

    expect(getEffectiveRange({ overrides: overrides, name: name, declaredRange: declaredRange })).toEqual({
      range: '^2.0.0',
      overriddenRange: '^1.0.0',
    });
  });

  it.each([
    ['a name without an override', 'file_path', overrides],
    ['a name whose override equals the declared range', 'text_utf8', overridesSchema.parse({ text_utf8: '^1.0.0' })],
    [
      'the name constructor, which Object.prototype holds, without an override',
      'constructor',
      overridesSchema.parse({}),
    ],
  ])('keeps the declared range of %s', (_, nameText, nameOverrides) =>
  {
    const name = packageNameSchema.parse(nameText);

    expect(getEffectiveRange({ overrides: nameOverrides, name: name, declaredRange: declaredRange })).toEqual({
      range: '^1.0.0',
      overriddenRange: null,
    });
  });
});

describe('publishedManifestSchema', () =>
{
  it.each([RATTLE_REVISION, null])('refuses the key rattle as %j, which only the project form knows', (rattle) =>
  {
    expect(publishedManifestSchema.safeParse({ ...MANIFEST, rattle: rattle }).success).toBe(false);
  });

  it('refuses overrides, which only the manifest of the project carries', () =>
  {
    expect(publishedManifestSchema.safeParse({ ...MANIFEST, overrides: {} }).success).toBe(false);
  });

  it.each(['unsafeDependencies', 'failedProofDependencies'])('refuses %s, which only a project knows', (listName) =>
  {
    expect(publishedManifestSchema.safeParse({ ...MANIFEST, [listName]: {} }).success).toBe(false);
  });
});

describe('installedManifestSchema', () =>
{
  it('drops each key it does not know, inside proof too, and answers the form of a project', () =>
  {
    const manifest = { ...MANIFEST, dependencies: { text_utf8: '^1.0.0' }, proof: { proved: true } };
    const laterManifest = { ...manifest, proof: { ...manifest.proof, later_key: true }, later_key: true };

    expect(installedManifestSchema.parse(laterManifest)).toEqual(manifestSchema.parse(manifest));
  });
});
