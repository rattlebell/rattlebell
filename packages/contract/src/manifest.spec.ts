import { describe, expect, it } from 'vitest';

import type { DependencyListName, ManifestAddition } from './manifest.ts';

import { SPEC_PIN } from './compilers.fixtures.ts';
import { COMPILER_PIN_FIX } from './compilers.ts';
import { MINIMUM_RELEASE_AGE_MAX_HOURS } from './limits.ts';
import {
  packagePathTexts,
  scriptCommands,
  scriptNameTexts,
  specManifestFields,
  unsupportedManifestForms,
} from './manifest.fixtures.ts';
import {
  findDependencyList,
  findManifestPinError,
  findPublishedRange,
  findUnsupportedManifestError,
  getDirectDependencies,
  getEffectiveRange,
  installedManifestSchema,
  manifestSchema,
  overridesSchema,
  projectManifestSchema,
  publishedManifestSchema,
  removeManifestDependencies,
  setManifestDependencies,
} from './manifest.ts';
import { packageNameSchema } from './names.ts';
import { UPDATE_FIX } from './site.ts';
import { rangeSchema, versionSchema } from './versions.ts';

const RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

describe('the pin of a manifest', () =>
{
  it.each([
    { name: 'projectManifestSchema', schema: projectManifestSchema },
    { name: 'manifestSchema', schema: manifestSchema },
  ])('is null for a project that names none, in $name', (testCase) =>
  {
    expect(testCase.schema.parse(specManifestFields).rattle).toBeNull();
    expect(testCase.schema.parse({ ...specManifestFields, rattle: null }).rattle).toBeNull();
  });

  it('names a release in projectManifestSchema, and a commit in manifestSchema', () =>
  {
    expect(projectManifestSchema.parse({ ...specManifestFields, rattle: SPEC_PIN }).rattle).toBe(SPEC_PIN);
    expect(manifestSchema.parse({ ...specManifestFields, rattle: RATTLE_REVISION }).rattle).toBe(RATTLE_REVISION);
  });

  it.each([SPEC_PIN, RATTLE_REVISION.toUpperCase(), RATTLE_REVISION.slice(0, 7), 'main', ''])(
    'is not %j in manifestSchema',
    (rattle) =>
    {
      expect(manifestSchema.safeParse({ ...specManifestFields, rattle: rattle }).success).toBe(false);
    },
  );
});

describe('findManifestPinError', () =>
{
  it('names the file, the fault of the pin, and what to run, for the bare commit of an older bell', () =>
  {
    const json = { ...specManifestFields, rattle: RATTLE_REVISION };

    expect(findManifestPinError({ json: json, filePath: 'demo/rattlebell.json' })).toEqual({
      code: 'invalid-manifest',
      message:
        `demo/rattlebell.json is not a valid manifest: The compiler pin "${RATTLE_REVISION}" is a commit alone, the form bell read before version 0.9.0.`,
      fix: COMPILER_PIN_FIX,
    });
  });

  it.each([
    { case: 'a pin that parses', json: { ...specManifestFields, rattle: SPEC_PIN } },
    { case: 'no pin', json: specManifestFields },
    { case: 'a pin of null', json: { ...specManifestFields, rattle: null } },
    { case: 'a pin that is no text', json: { ...specManifestFields, rattle: 7 } },
    { case: 'a file that is no object', json: 'text' },
  ])('leaves $case to the schema', (testCase) =>
  {
    expect(findManifestPinError({ json: testCase.json, filePath: 'rattlebell.json' })).toBeNull();
  });
});

describe('findUnsupportedManifestError', () =>
{
  it.each(unsupportedManifestForms)('refuses $keyText by its name while bell does not act on it', (testCase) =>
  {
    const { keyText, fields } = testCase;
    const json = { ...specManifestFields, ...fields };

    expect(projectManifestSchema.safeParse(json).success).toBe(false);
    expect(findUnsupportedManifestError({ json: json, filePath: 'demo/rattlebell.json' })).toEqual({
      code: 'invalid-manifest',
      message: `demo/rattlebell.json holds ${keyText}, which this version of bell does not support yet.`,
      fix:
        `${UPDATE_FIX} If the newest version does not support it either, remove it from demo/rattlebell.json until one does.`,
    });
  });

  it.each([
    { case: 'a manifest without such a form', json: specManifestFields },
    { case: 'a mistyped key', json: { ...specManifestFields, devDependency: {} } },
    { case: 'a range in unsafeDependencies', json: { ...specManifestFields, unsafeDependencies: { json: '1.0.0' } } },
  ])('leaves $case to the schema', (testCase) =>
  {
    expect(findUnsupportedManifestError({ json: testCase.json, filePath: 'rattlebell.json' })).toBeNull();
  });
});

describe('the key readme of a manifest', () =>
{
  describe.each([
    { name: 'projectManifestSchema', schema: projectManifestSchema },
    { name: 'publishedManifestSchema', schema: publishedManifestSchema },
    { name: 'installedManifestSchema', schema: installedManifestSchema },
  ])('in $name', (form) =>
  {
    it('is null for a manifest without it', () =>
    {
      expect(form.schema.parse(specManifestFields).readme).toBeNull();
    });

    it.each(packagePathTexts.accepted)('is a path inside the package, such as %s', (readme) =>
    {
      expect(form.schema.parse({ ...specManifestFields, readme: readme }).readme).toBe(readme);
    });

    it.each(packagePathTexts.refused)('is not %j', (readme) =>
    {
      expect(form.schema.safeParse({ ...specManifestFields, readme: readme }).success).toBe(false);
    });
  });
});

describe('the fields of projectManifestSchema beside the pin', () =>
{
  it('accepts minimumReleaseAgeHours at its bound and refuses one hour above it', () =>
  {
    expect(
      projectManifestSchema.parse({ ...specManifestFields, minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_MAX_HOURS })
        .minimumReleaseAgeHours,
    ).toBe(MINIMUM_RELEASE_AGE_MAX_HOURS);

    const parsed = projectManifestSchema.safeParse({
      ...specManifestFields,
      minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_MAX_HOURS + 1,
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.some((issue) => issue.path.includes('minimumReleaseAgeHours'))).toBe(true);
  });

  it('reads a manifest without overrides as one with none', () =>
  {
    expect(projectManifestSchema.parse(specManifestFields).overrides).toEqual({});
  });

  it('reads overrides as ranges by package name and refuses a path', () =>
  {
    expect(
      projectManifestSchema.parse({ ...specManifestFields, overrides: { text_utf8: '^2.0.0' } }).overrides,
    ).toEqual({ text_utf8: '^2.0.0' });
    expect(
      projectManifestSchema.safeParse({ ...specManifestFields, overrides: { text_utf8: { path: '../text' } } }).success,
    ).toBe(false);
  });

  it('reads a manifest without unsafeDependencies as one with none', () =>
  {
    expect(projectManifestSchema.parse(specManifestFields).unsafeDependencies).toEqual({});
  });

  it('reads unsafeDependencies as ranges by package name and refuses a path', () =>
  {
    expect(
      projectManifestSchema.parse({ ...specManifestFields, unsafeDependencies: { text_utf8: '^2.0.0' } })
        .unsafeDependencies,
    ).toEqual({ text_utf8: '^2.0.0' });
    expect(
      projectManifestSchema.safeParse({ ...specManifestFields, unsafeDependencies: { text_utf8: { path: '../text' } } })
        .success,
    ).toBe(false);
  });

  it('reads a manifest without failedProofDependencies as one with none', () =>
  {
    expect(projectManifestSchema.parse(specManifestFields).failedProofDependencies).toEqual({});
  });

  it('reads failedProofDependencies as exact versions by package name', () =>
  {
    const manifest = projectManifestSchema.parse({
      ...specManifestFields,
      failedProofDependencies: { text_utf8: '2.0.0' },
    });

    expect(manifest.failedProofDependencies).toEqual({ text_utf8: '2.0.0' });
  });

  it.each(['^2.0.0', '*', '=2.0.0', { path: '../text' }])('refuses %j in failedProofDependencies', (entry) =>
  {
    expect(
      projectManifestSchema.safeParse({ ...specManifestFields, failedProofDependencies: { text_utf8: entry } }).success,
    ).toBe(false);
  });

  it.each([
    ['dependencies', 'unsafeDependencies'],
    ['dependencies', 'failedProofDependencies'],
    ['unsafeDependencies', 'failedProofDependencies'],
  ])('refuses a name in both %s and %s, and names the field of the second', (firstListName, secondListName) =>
  {
    const parsed = projectManifestSchema.safeParse({
      ...specManifestFields,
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

describe('the scripts of projectManifestSchema', () =>
{
  it('are none for a manifest without the key', () =>
  {
    expect(projectManifestSchema.parse(specManifestFields).scripts).toEqual({});
  });

  it('are commands by name, in the order of the author', () =>
  {
    const scripts = scriptCommands.acceptedByName;

    expect(Object.entries(projectManifestSchema.parse({ ...specManifestFields, scripts: scripts }).scripts)).toEqual(
      Object.entries(scripts),
    );
  });

  it.each(scriptCommands.refused)('refuse the command %j', (command) =>
  {
    const parsed = projectManifestSchema.safeParse({ ...specManifestFields, scripts: { dev: command } });

    expect(parsed.error?.issues[0]?.path).toEqual(['scripts', 'dev']);
  });

  it('takes one command of every character the expression does not refuse, and refuses each one it does', () =>
  {
    // The Unicode properties commandLineExpression of manifest.ts spells out, as the source of truth.
    const refusedCharacterExpression = /[^\P{Cc}\t]|[\p{Bidi_Control}\u2028\u2029]/u;
    const codePoints: number[] = [];

    // Every code point but the surrogates, which no string holds alone.
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1)
    {
      if (codePoint < 0xd800 || codePoint > 0xdfff)
      {
        codePoints.push(codePoint);
      }
    }

    const characterOf = (codePoint: number): string =>
    {
      return String.fromCodePoint(codePoint);
    };
    const isRefusedCodePoint = (codePoint: number): boolean =>
    {
      return refusedCharacterExpression.test(characterOf(codePoint));
    };
    const buildCommandManifest = (command: string): unknown =>
    {
      return { ...specManifestFields, scripts: { dev: command } };
    };
    const formatCodePoint = (codePoint: number): string =>
    {
      return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
    };

    // split leaves out each refused character, so its pieces hold every other one.
    const acceptedText = codePoints.map(characterOf).join('').split(refusedCharacterExpression).join('');

    expect(projectManifestSchema.safeParse(buildCommandManifest(`echo ${acceptedText}`)).success).toBe(true);
    expect(
      codePoints
        .filter(isRefusedCodePoint)
        .filter((codePoint) =>
        {
          return projectManifestSchema.safeParse(buildCommandManifest(`echo ${characterOf(codePoint)}`)).success;
        })
        .map(formatCodePoint),
    ).toEqual([]);
  });

  it.each(scriptNameTexts.refused)('refuse the name %j and say what a name is', (name) =>
  {
    const parsed = projectManifestSchema.safeParse({ ...specManifestFields, scripts: { [name]: 'true' } });

    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({
        path: ['scripts', name],
        message:
          'not a script name, which has up to 64 characters: letters, digits, -, _, ., and :, with a letter or a digit first',
      }),
    ]);
  });

  it('refuse a list, in the words of every other field', () =>
  {
    const parsed = projectManifestSchema.safeParse({ ...specManifestFields, scripts: ['true'] });

    expect(parsed.error?.issues[0]?.message).toContain('expected record');
  });
});

describe('manifestSchema', () =>
{
  it('refuses a name in two lists, as projectManifestSchema does', () =>
  {
    const parsed = manifestSchema.safeParse({
      ...specManifestFields,
      dependencies: { text_utf8: '1.0.0' },
      unsafeDependencies: { text_utf8: '1.0.0' },
    });

    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({
        path: ['unsafeDependencies', 'text_utf8'],
        message: 'stands in dependencies too, but a name stands in one list only',
      }),
    ]);
  });
});

describe('getDirectDependencies', () =>
{
  it('answers the entries of every list of a manifest in one record', () =>
  {
    const manifest = projectManifestSchema.parse({
      ...specManifestFields,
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

describe('findPublishedRange', () =>
{
  it('answers the range of a dependency, and null for a path without one', () =>
  {
    const { dependencies } = projectManifestSchema.parse({
      ...specManifestFields,
      dependencies: {
        file_path: '^1.0.0',
        text_case: { path: '../text_case', version: '^2.1.0' },
        text_utf8: { path: '../text_utf8' },
      },
    });

    expect(Object.values(dependencies).map(findPublishedRange)).toEqual(['^1.0.0', '^2.1.0', null]);
  });
});

describe('findDependencyList', () =>
{
  const manifest = projectManifestSchema.parse({
    ...specManifestFields,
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
    const manifest = projectManifestSchema.parse({
      ...specManifestFields,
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

describe('setManifestDependencies', () =>
{
  const manifest = projectManifestSchema.parse({
    ...specManifestFields,
    dependencies: { file_path: '^1.0.0', text_case: { path: '../text_case' } },
    unsafeDependencies: { text_utf8: '^2.0.0' },
    failedProofDependencies: { json: '3.1.0' },
  });
  const listsBefore = {
    dependencies: manifest.dependencies,
    unsafeDependencies: manifest.unsafeDependencies,
    failedProofDependencies: manifest.failedProofDependencies,
  };
  const range = rangeSchema.parse('^4.0.0');

  it.each<{ title: string; addition: ManifestAddition; changedLists: object; }>([
    {
      title: 'adds a new name and moves one of another list into dependencies',
      addition: {
        list: 'dependencies',
        entries: [[packageNameSchema.parse('sha2'), range], [packageNameSchema.parse('text_utf8'), range]],
      },
      changedLists: {
        dependencies: {
          file_path: '^1.0.0',
          text_case: { path: '../text_case' },
          sha2: '^4.0.0',
          text_utf8: '^4.0.0',
        },
        unsafeDependencies: {},
      },
    },
    {
      title: 'replaces a path dependency',
      addition: { list: 'dependencies', entries: [[packageNameSchema.parse('text_case'), range]] },
      changedLists: { dependencies: { file_path: '^1.0.0', text_case: '^4.0.0' } },
    },
    {
      title: 'moves a name into unsafeDependencies',
      addition: { list: 'unsafeDependencies', entries: [[packageNameSchema.parse('json'), range]] },
      changedLists: { unsafeDependencies: { text_utf8: '^2.0.0', json: '^4.0.0' }, failedProofDependencies: {} },
    },
    {
      title: 'moves a name into failedProofDependencies with its version',
      addition: {
        list: 'failedProofDependencies',
        entries: [[packageNameSchema.parse('file_path'), versionSchema.parse('1.2.0')]],
      },
      changedLists: {
        dependencies: { text_case: { path: '../text_case' } },
        failedProofDependencies: { json: '3.1.0', file_path: '1.2.0' },
      },
    },
  ])('$title and keeps the rest', ({ addition, changedLists }) =>
  {
    expect(setManifestDependencies(manifest, addition)).toEqual({ ...manifest, ...listsBefore, ...changedLists });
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
  it.each([SPEC_PIN, null])('refuses the key rattle as %j, which only the project form knows', (rattle) =>
  {
    expect(publishedManifestSchema.safeParse({ ...specManifestFields, rattle: rattle }).success).toBe(false);
  });

  it('refuses overrides, which only the manifest of the project carries', () =>
  {
    expect(publishedManifestSchema.safeParse({ ...specManifestFields, overrides: {} }).success).toBe(false);
  });

  it.each(['unsafeDependencies', 'failedProofDependencies', 'scripts'])(
    'refuses %s, which only a project knows',
    (key) =>
    {
      expect(publishedManifestSchema.safeParse({ ...specManifestFields, [key]: {} }).success).toBe(false);
    },
  );
});

describe('installedManifestSchema', () =>
{
  it('drops each key it does not know, inside proof too, and answers the form of a project', () =>
  {
    const manifest = { ...specManifestFields, dependencies: { text_utf8: '^1.0.0' }, proof: { proved: true } };
    const laterManifest = {
      ...manifest,
      proof: { ...manifest.proof, later_key: true },
      later_key: true,
      scripts: { dev: 'true' },
    };

    expect(installedManifestSchema.parse(laterManifest)).toEqual(projectManifestSchema.parse(manifest));
  });
});
