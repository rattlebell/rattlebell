import { describe, expect, it } from 'vitest';

import type { DependencyListName } from './manifest.ts';

import { COMPILER_PIN_FIX } from './compilers.ts';
import { MINIMUM_RELEASE_AGE_MAX_HOURS } from './limits.ts';
import {
  findDependencyList,
  findManifestPinError,
  getDirectDependencies,
  getEffectiveRange,
  installedManifestSchema,
  manifestSchema,
  overridesSchema,
  projectManifestSchema,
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

const COMPILER_PIN = 'rattle-foundation@0.1.0-preview.3';

describe('the pin of a manifest', () =>
{
  it.each([
    { name: 'projectManifestSchema', schema: projectManifestSchema },
    { name: 'manifestSchema', schema: manifestSchema },
  ])('is null for a project that names none, in $name', (testCase) =>
  {
    expect(testCase.schema.parse(MANIFEST).rattle).toBeNull();
    expect(testCase.schema.parse({ ...MANIFEST, rattle: null }).rattle).toBeNull();
  });

  it('names a release in projectManifestSchema, and a commit in manifestSchema', () =>
  {
    expect(projectManifestSchema.parse({ ...MANIFEST, rattle: COMPILER_PIN }).rattle).toBe(COMPILER_PIN);
    expect(manifestSchema.parse({ ...MANIFEST, rattle: RATTLE_REVISION }).rattle).toBe(RATTLE_REVISION);
  });

  it.each([RATTLE_REVISION, `anthropic@${RATTLE_REVISION}`, '0.1.0-preview.3', ''])(
    'is not %j in projectManifestSchema',
    (rattle) =>
    {
      expect(projectManifestSchema.safeParse({ ...MANIFEST, rattle: rattle }).success).toBe(false);
    },
  );

  it.each([COMPILER_PIN, RATTLE_REVISION.toUpperCase(), RATTLE_REVISION.slice(0, 7), 'main', ''])(
    'is not %j in manifestSchema',
    (rattle) =>
    {
      expect(manifestSchema.safeParse({ ...MANIFEST, rattle: rattle }).success).toBe(false);
    },
  );
});

describe('findManifestPinError', () =>
{
  it('names the file, the fault of the pin, and what to run, for the bare commit of an older bell', () =>
  {
    const json = { ...MANIFEST, rattle: RATTLE_REVISION };

    expect(findManifestPinError({ json: json, filePath: 'demo/rattlebell.json' })).toEqual({
      code: 'invalid-manifest',
      message:
        `demo/rattlebell.json is not a valid manifest: The compiler pin "${RATTLE_REVISION}" is a commit alone, the form bell read before version 0.9.0.`,
      fix: COMPILER_PIN_FIX,
    });
  });

  it.each([
    { case: 'a pin that parses', json: { ...MANIFEST, rattle: COMPILER_PIN } },
    { case: 'no pin', json: MANIFEST },
    { case: 'a pin of null', json: { ...MANIFEST, rattle: null } },
    { case: 'a pin that is no text', json: { ...MANIFEST, rattle: 7 } },
    { case: 'a file that is no object', json: 'text' },
  ])('leaves $case to the schema', (testCase) =>
  {
    expect(findManifestPinError({ json: testCase.json, filePath: 'rattlebell.json' })).toBeNull();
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
      expect(form.schema.parse(MANIFEST).readme).toBeNull();
    });

    it('is a path inside the package', () =>
    {
      expect(form.schema.parse({ ...MANIFEST, readme: 'docs/OVERVIEW.md' }).readme).toBe('docs/OVERVIEW.md');
    });

    it.each(['../OVERVIEW.md', 'docs/../../OVERVIEW.md', '/OVERVIEW.md', 'docs\\OVERVIEW.md', ''])(
      'is not %j',
      (readme) =>
      {
        expect(form.schema.safeParse({ ...MANIFEST, readme: readme }).success).toBe(false);
      },
    );
  });
});

describe('the fields of projectManifestSchema beside the pin', () =>
{
  it('accepts minimumReleaseAgeHours at its bound and refuses one hour above it', () =>
  {
    expect(
      projectManifestSchema.parse({ ...MANIFEST, minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_MAX_HOURS })
        .minimumReleaseAgeHours,
    ).toBe(MINIMUM_RELEASE_AGE_MAX_HOURS);

    const parsed = projectManifestSchema.safeParse({
      ...MANIFEST,
      minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_MAX_HOURS + 1,
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.some((issue) => issue.path.includes('minimumReleaseAgeHours'))).toBe(true);
  });

  it('reads a manifest without overrides as one with none', () =>
  {
    expect(projectManifestSchema.parse(MANIFEST).overrides).toEqual({});
  });

  it('reads overrides as ranges by package name and refuses a path', () =>
  {
    expect(projectManifestSchema.parse({ ...MANIFEST, overrides: { text_utf8: '^2.0.0' } }).overrides).toEqual({
      text_utf8: '^2.0.0',
    });
    expect(projectManifestSchema.safeParse({ ...MANIFEST, overrides: { text_utf8: { path: '../text' } } }).success)
      .toBe(false);
  });

  it('reads a manifest without unsafeDependencies as one with none', () =>
  {
    expect(projectManifestSchema.parse(MANIFEST).unsafeDependencies).toEqual({});
  });

  it('reads unsafeDependencies as ranges by package name and refuses a path', () =>
  {
    expect(
      projectManifestSchema.parse({ ...MANIFEST, unsafeDependencies: { text_utf8: '^2.0.0' } }).unsafeDependencies,
    ).toEqual({ text_utf8: '^2.0.0' });
    expect(
      projectManifestSchema.safeParse({ ...MANIFEST, unsafeDependencies: { text_utf8: { path: '../text' } } }).success,
    ).toBe(false);
  });

  it('reads a manifest without failedProofDependencies as one with none', () =>
  {
    expect(projectManifestSchema.parse(MANIFEST).failedProofDependencies).toEqual({});
  });

  it('reads failedProofDependencies as exact versions by package name', () =>
  {
    const manifest = projectManifestSchema.parse({ ...MANIFEST, failedProofDependencies: { text_utf8: '2.0.0' } });

    expect(manifest.failedProofDependencies).toEqual({ text_utf8: '2.0.0' });
  });

  it.each(['^2.0.0', '*', '=2.0.0', { path: '../text' }])('refuses %j in failedProofDependencies', (entry) =>
  {
    expect(projectManifestSchema.safeParse({ ...MANIFEST, failedProofDependencies: { text_utf8: entry } }).success)
      .toBe(false);
  });

  it.each([
    ['dependencies', 'unsafeDependencies'],
    ['dependencies', 'failedProofDependencies'],
    ['unsafeDependencies', 'failedProofDependencies'],
  ])('refuses a name in both %s and %s, and names the field of the second', (firstListName, secondListName) =>
  {
    const parsed = projectManifestSchema.safeParse({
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

describe('the scripts of projectManifestSchema', () =>
{
  it('are none for a manifest without the key', () =>
  {
    expect(projectManifestSchema.parse(MANIFEST).scripts).toEqual({});
  });

  it('are commands by name, in the order of the author', () =>
  {
    const scripts = {
      'serve': 'bell run --bin serve -- --port 8000',
      'docs:build': 'printf "%s\t%s" a b',
      'constructor': 'true',
      'check': 'bell check && bell publish',
      'greet': 'echo "Grüße 👋"',
    };

    expect(Object.entries(projectManifestSchema.parse({ ...MANIFEST, scripts: scripts }).scripts)).toEqual(
      Object.entries(scripts),
    );
  });

  it.each([
    '',
    ' ',
    '\t',
    'echo a\necho b',
    'echo a\r',
    'echo \0',
    'echo a\u2028echo b',
    'echo a\u2029echo b',
    'echo a # \u202Eb',
    'echo a # \u2066b\u2069',
    7,
    null,
    ['echo', 'a'],
  ])('refuse the command %j', (command) =>
  {
    const parsed = projectManifestSchema.safeParse({ ...MANIFEST, scripts: { dev: command } });

    expect(parsed.error?.issues[0]?.path).toEqual(['scripts', 'dev']);
  });

  it.each(['-dev', 'a b', ''])('refuse the name %j and say what a name is', (name) =>
  {
    const parsed = projectManifestSchema.safeParse({ ...MANIFEST, scripts: { [name]: 'true' } });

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
    const parsed = projectManifestSchema.safeParse({ ...MANIFEST, scripts: ['true'] });

    expect(parsed.error?.issues[0]?.message).toContain('expected record');
  });
});

describe('manifestSchema', () =>
{
  it('refuses a name in two lists, as projectManifestSchema does', () =>
  {
    const parsed = manifestSchema.safeParse({
      ...MANIFEST,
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
  const manifest = projectManifestSchema.parse({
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
    const manifest = projectManifestSchema.parse({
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
  it.each([COMPILER_PIN, null])('refuses the key rattle as %j, which only the project form knows', (rattle) =>
  {
    expect(publishedManifestSchema.safeParse({ ...MANIFEST, rattle: rattle }).success).toBe(false);
  });

  it('refuses overrides, which only the manifest of the project carries', () =>
  {
    expect(publishedManifestSchema.safeParse({ ...MANIFEST, overrides: {} }).success).toBe(false);
  });

  it.each(['unsafeDependencies', 'failedProofDependencies', 'scripts'])(
    'refuses %s, which only a project knows',
    (key) =>
    {
      expect(publishedManifestSchema.safeParse({ ...MANIFEST, [key]: {} }).success).toBe(false);
    },
  );
});

describe('installedManifestSchema', () =>
{
  it('drops each key it does not know, inside proof too, and answers the form of a project', () =>
  {
    const manifest = { ...MANIFEST, dependencies: { text_utf8: '^1.0.0' }, proof: { proved: true } };
    const laterManifest = {
      ...manifest,
      proof: { ...manifest.proof, later_key: true },
      later_key: true,
      scripts: { dev: 'true' },
    };

    expect(installedManifestSchema.parse(laterManifest)).toEqual(projectManifestSchema.parse(manifest));
  });
});
