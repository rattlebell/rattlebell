import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { SchemaRuleCase } from './json-schema.fixtures.ts';

import { createSchemaEditor, listRuleVerdicts } from './json-schema.fixtures.ts';
import {
  gitObjectIdTexts,
  gitRefNameTexts,
  gitRepositoryUrlTexts,
  packagePathTexts,
  plannedManifestForms,
  specManifestFields,
} from './manifest.fixtures.ts';
import {
  findUnsupportedManifestError,
  getDirectDependencies,
  projectManifestSchema,
  publishedManifestSchema,
} from './manifest.ts';

// The manifest of a bell that acts on every feature whose form is laid down.
vi.mock('./feature-support.ts', () =>
{
  return {
    featureSupport: { devDependencies: true, gitDependencies: true, trustBudget: true, capabilityLock: true },
  };
});

const GIT_URL = 'https://github.com/acme/strings';

const buildGitManifest = (dependency: unknown): unknown =>
{
  return { ...specManifestFields, unsafeDependencies: { acme__strings: dependency } };
};

const ruleCases: SchemaRuleCase[] = [
  {
    rule: 'the development dependency',
    accepted: ['^2.1.0', { path: '../samples' }, { path: '../samples', version: '^2.1.0' }],
    refused: ['', { git: GIT_URL, tag: 'v2.1.0' }, { path: '' }],
    build: (value) => ({ ...specManifestFields, devDependencies: { acme__samples: value } }),
  },
  {
    rule: 'the entry of unsafeDependencies',
    accepted: [
      '^2.1.0',
      { git: GIT_URL, tag: 'v2.1.0' },
      { git: GIT_URL, branch: 'main' },
      { git: GIT_URL, commit: '0123456789abcdef0123456789abcdef01234567' },
      { git: GIT_URL, tag: 'v2.1.0', folder: 'crates/strings', version: '^2.1.0' },
    ],
    refused: [
      { git: GIT_URL },
      { tag: 'v2.1.0' },
      { git: GIT_URL, tag: 'v2.1.0', branch: 'main' },
      { git: GIT_URL, tag: 'v2.1.0', path: '../strings' },
      { git: GIT_URL, tag: 'v2.1.0', version: '' },
      { path: '../strings' },
    ],
    build: buildGitManifest,
  },
  {
    rule: 'the URL of a git repository',
    accepted: gitRepositoryUrlTexts.accepted,
    refused: gitRepositoryUrlTexts.refused,
    build: (value) => buildGitManifest({ git: value, tag: 'v2.1.0' }),
  },
  {
    rule: 'the tag',
    accepted: gitRefNameTexts.accepted,
    refused: gitRefNameTexts.refused,
    build: (value) => buildGitManifest({ git: GIT_URL, tag: value }),
  },
  {
    rule: 'the branch',
    accepted: gitRefNameTexts.accepted,
    refused: gitRefNameTexts.refused,
    build: (value) => buildGitManifest({ git: GIT_URL, branch: value }),
  },
  {
    rule: 'the commit',
    accepted: gitObjectIdTexts.accepted,
    refused: gitObjectIdTexts.refused,
    build: (value) => buildGitManifest({ git: GIT_URL, commit: value }),
  },
  {
    rule: 'the folder in the repository',
    accepted: packagePathTexts.accepted,
    refused: packagePathTexts.refused,
    build: (value) => buildGitManifest({ git: GIT_URL, tag: 'v2.1.0', folder: value }),
  },
  {
    rule: 'the trust budget',
    accepted: [
      {},
      { 'any-io': [], 'contract-io': ['text_utf8'], 'foreign-code': ['acme__*'], 'unproved': ['acme__strings'] },
    ],
    refused: [{ network: [] }, { 'any-io': 'acme__http' }, { 'any-io': ['*'] }, { 'any-io': null }, []],
    build: (value) => ({ ...specManifestFields, trustBudget: value }),
  },
  {
    rule: 'a git repository in another list',
    accepted: [],
    refused: ['dependencies', 'devDependencies', 'failedProofDependencies', 'overrides'],
    build: (value) =>
    {
      return { ...specManifestFields, [String(value)]: { acme__strings: { git: GIT_URL, tag: 'v2.1.0' } } };
    },
  },
];

const editor = createSchemaEditor(projectManifestSchema);

const listIssues = (manifest: unknown): [path: string, message: string][] =>
{
  const parsed = projectManifestSchema.safeParse(manifest);

  return parsed.error?.issues.map((issue) => [issue.path.join('.'), issue.message]) ?? [];
};

describe('projectManifestSchema of a bell that acts on every planned form', () =>
{
  it.each(listRuleVerdicts(ruleCases))('judges $rule as an editor does: $value, taken $isTaken', async (testCase) =>
  {
    expect(await editor.judgeValue(testCase.document)).toEqual({
      isTakenByBell: testCase.isTaken,
      isTakenByEditor: testCase.isTaken,
    });
  });

  const examples = Object.entries(projectManifestSchema.shape).flatMap(([key, schema]) =>
  {
    return z.array(z.unknown()).parse(schema.meta()?.examples ?? []).map((value) => ({ key: key, value: value }));
  });

  it.each(examples)('takes the example of $key, as an editor does: $value', async ({ key, value }) =>
  {
    expect(await editor.judgeValue({ ...specManifestFields, [key]: value })).toEqual({
      isTakenByBell: true,
      isTakenByEditor: true,
    });
  });

  it('reads a manifest without the keys as one with none', () =>
  {
    expect(projectManifestSchema.parse(specManifestFields)).toMatchObject({
      devDependencies: {},
      unsafeDependencies: {},
      trustBudget: {},
    });
  });

  it.each([
    { case: 'no reference', dependency: { git: GIT_URL } },
    { case: 'two references', dependency: { git: GIT_URL, tag: 'v2.1.0', branch: 'main' } },
  ])('says what a git repository needs for one with $case', ({ dependency }) =>
  {
    expect(listIssues(buildGitManifest(dependency))).toEqual([
      ['unsafeDependencies.acme__strings', expect.stringContaining('with one of "tag", "branch", and "commit"')],
    ]);
  });

  it('names the field of a URL it refuses', () =>
  {
    expect(listIssues(buildGitManifest({ git: 'https://git@github.com/acme/strings', tag: 'v2.1.0' }))).toEqual([
      ['unsafeDependencies.acme__strings.git', expect.stringContaining('over https no user')],
    ]);
  });

  it.each(['dependencies', 'unsafeDependencies', 'failedProofDependencies'])(
    'refuses a name in both devDependencies and %s',
    (listName) =>
    {
      const manifest = {
        ...specManifestFields,
        devDependencies: { text_utf8: '1.0.0' },
        [listName]: { text_utf8: '1.0.0' },
      };

      expect(listIssues(manifest)).toEqual([
        [expect.stringContaining('text_utf8'), expect.stringContaining('but a name stands in one list only')],
      ]);
    },
  );
});

describe('findUnsupportedManifestError of a bell that acts on every planned form', () =>
{
  it.each(plannedManifestForms)('finds none for $keyText', ({ fields }) =>
  {
    const json = { ...specManifestFields, ...fields };

    expect(projectManifestSchema.safeParse(json).success).toBe(true);
    expect(findUnsupportedManifestError({ json: json, filePath: 'rattlebell.json' })).toBeNull();
  });
});

describe('getDirectDependencies of a bell that acts on every planned form', () =>
{
  it('answers a git repository, and no development dependency', () =>
  {
    const manifest = projectManifestSchema.parse({
      ...specManifestFields,
      dependencies: { text_utf8: '^2.1.0' },
      devDependencies: { acme__samples: '^1.0.0' },
      unsafeDependencies: { acme__strings: { git: GIT_URL, branch: 'main' } },
    });

    expect(getDirectDependencies(manifest)).toEqual({
      text_utf8: '^2.1.0',
      acme__strings: { git: GIT_URL, branch: 'main' },
    });
  });
});

describe('publishedManifestSchema of a bell that acts on every planned form', () =>
{
  it.each(plannedManifestForms)('refuses $keyText, which never leaves the project', ({ fields }) =>
  {
    expect(publishedManifestSchema.safeParse({ ...specManifestFields, ...fields }).success).toBe(false);
  });
});
