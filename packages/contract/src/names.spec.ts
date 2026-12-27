import { describe, expect, it } from 'vitest';

import {
  findFreeCrateName,
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
  getPackageScope,
  getRootProgramName,
  getUnpublishedPackageScope,
  githubLoginToScope,
  libraryCrateNameSchema,
  listPackageEntries,
  listPackageNames,
  listSortedPackageEntries,
  listSortedPackageNames,
  packageNameSchema,
  parsePackageDisplayName,
  parsePackageName,
  programNameSchema,
  removePackageScope,
  scriptNameSchema,
  toPackageNamePrefix,
} from './names.ts';
import { versionSchema } from './versions.ts';

const parseOrThrow = (text: string): ReturnType<typeof formatPackageDisplayName> =>
{
  const parsed = parsePackageDisplayName(text);

  if (!parsed.success)
  {
    throw new Error(`not a package name: ${text}`);
  }

  return formatPackageDisplayName(parsed.value);
};

describe('parsePackageName', () =>
{
  it.each(['serde', 'file_path', 'a1', 'acme__file_path', 'my_org__x', 'acme__2fa', 'acme__std', 'file__path'])(
    'accepts %s',
    (text) =>
    {
      expect(parsePackageName(text)).toEqual({ success: true, value: text });
    },
  );

  it.each([
    ['Serde', 'upper-case'],
    ['', 'not letters and digits'],
    ['file-path', 'not letters and digits'],
    ['_x', 'not letters and digits'],
    ['x_', 'not letters and digits'],
    ['a__', 'not letters and digits'],
    ['__a', 'not letters and digits'],
    ['acme___x', 'not letters and digits'],
    ['a__b__c', 'not letters and digits'],
    ['2org__x', 'not letters and digits'],
    ['2fa', 'starts with a digit'],
    ['std', 'library crate'],
    ['crate', 'keyword'],
    ['a'.repeat(65), 'longer than'],
    [`${'a'.repeat(40)}__x`, 'longer than'],
  ])('refuses %s', (text, reason) =>
  {
    const parsed = parsePackageName(text);

    expect(parsed.success).toBe(false);
    expect(parsed.success ? '' : parsed.error.message).toContain(reason);
    expect(parsed.success ? '' : parsed.error.code).toBe('invalid-package-name');
  });
});

describe('the display name of a package', () =>
{
  it.each([
    ['@acme/file_path', '@acme/file_path'],
    ['acme__file_path', '@acme/file_path'],
    ['@my_org/x', '@my_org/x'],
    ['file_path', 'file_path'],
  ])('reads %s and shows %s', (text, shown) =>
  {
    expect(parseOrThrow(text)).toBe(shown);
  });

  it.each(['@acme', '@acme/x/y', '@/x', '@acme/', '@a__b/c', '@Acme/x'])('refuses %s', (text) =>
  {
    expect(parsePackageDisplayName(text).success).toBe(false);
  });
});

const packageNamePrefixCases: [string, string][] = [
  ['serde', 'serde'],
  ['Serde', 'serde'],
  ['@acme/file', 'acme__file'],
  ['@Acme/File_Path', 'acme__file_path'],
  ['@acme/', 'acme__'],
  ['@acme', 'acme'],
  ['my-org', 'my_org'],
  ['@my-org/x', 'my_org__x'],
  ['  serde ', 'serde'],
  ['', ''],
];

describe('toPackageNamePrefix', () =>
{
  it.each(packageNamePrefixCases)('maps %j to %j', (query, prefix) =>
  {
    expect(toPackageNamePrefix(query)).toBe(prefix);
  });

  it.each(packageNamePrefixCases)('maps the prefix of %j onto itself', (query) =>
  {
    const prefix = toPackageNamePrefix(query);

    expect(toPackageNamePrefix(prefix)).toBe(prefix);
  });
});

describe('formatPackageDisplayNames', () =>
{
  it('writes the display names in their order, joined by commas', () =>
  {
    const names = ['my_org__file_path', 'serde'].map((text) => packageNameSchema.parse(text));

    expect(formatPackageDisplayNames(names)).toBe('@my_org/file_path, serde');
  });
});

describe('formatPackageVersionDisplayName', () =>
{
  it.each([
    ['file_path', 'file_path 1.2.0'],
    ['my_org__file_path', '@my_org/file_path 1.2.0'],
  ])('writes %s at a version as %s', (text, displayName) =>
  {
    const name = parsePackageName(text);
    const version = versionSchema.parse('1.2.0');

    expect(name.success && formatPackageVersionDisplayName(name.value, version)).toBe(displayName);
  });
});

describe('getPackageScope', () =>
{
  it('names the scope of a scoped package and none of a flat one', () =>
  {
    const scoped = parsePackageName('my_org__file_path');
    const flat = parsePackageName('file_path');

    expect(scoped.success && getPackageScope(scoped.value)).toBe('my_org');
    expect(flat.success && getPackageScope(flat.value)).toBeNull();
  });
});

describe('removePackageScope', () =>
{
  it.each([
    ['my_org__file_path', 'file_path'],
    ['file_path', 'file_path'],
    ['my_org__', ''],
    ['', ''],
  ])('maps %j to %j', (text, local) =>
  {
    expect(removePackageScope(text)).toBe(local);
  });
});

describe('listPackageNames and listPackageEntries', () =>
{
  const record = {
    [packageNameSchema.parse('file_path')]: 1,
    [packageNameSchema.parse('acme__glob')]: 2,
  };

  it('list the names and the entries of a record keyed by package name, in the order of the record', () =>
  {
    expect(listPackageNames(record)).toEqual(['file_path', 'acme__glob']);
    expect(listPackageEntries(record)).toEqual([['file_path', 1], ['acme__glob', 2]]);
  });

  it('list nothing of an empty record', () =>
  {
    expect(listPackageNames({})).toEqual([]);
    expect(listPackageEntries({})).toEqual([]);
  });
});

describe('listSortedPackageNames and listSortedPackageEntries', () =>
{
  it('order by code unit, whatever the order of the record: an underscore after a digit and before a letter', () =>
  {
    const record = {
      [packageNameSchema.parse('mapper')]: 1,
      [packageNameSchema.parse('map_set')]: 2,
      [packageNameSchema.parse('map2')]: 3,
    };

    expect(listSortedPackageNames(record)).toEqual(['map2', 'map_set', 'mapper']);
    expect(listSortedPackageEntries(record)).toEqual([['map2', 3], ['map_set', 2], ['mapper', 1]]);
  });
});

describe('findOwnEntry', () =>
{
  const record = { [packageNameSchema.parse('file_path')]: 1 };

  it('finds the value of an own key, by its text alone too', () =>
  {
    expect(findOwnEntry(record, packageNameSchema.parse('file_path'))).toBe(1);
    expect(findOwnEntry(record, 'file_path')).toBe(1);
  });

  it.each(['glob', 'constructor', '__proto__'])(
    'finds nothing for %s, which the record does not hold itself',
    (name) =>
    {
      expect(findOwnEntry(record, name)).toBeNull();
    },
  );
});

describe('findFreeCrateName', () =>
{
  it.each([
    ['the base while it is free', ['verdict_1'], 'verdict'],
    ['the first suffix once the base is taken', ['verdict'], 'verdict_1'],
    ['the first gap', ['verdict', 'verdict_1', 'verdict_3'], 'verdict_2'],
  ])('answers %s', (_title, takenNames, name) =>
  {
    expect(findFreeCrateName('verdict', new Set(takenNames))).toBe(name);
  });
});

describe('getUnpublishedPackageScope', () =>
{
  it.each([
    { name: 'acme__http', repositoryOwnerLogin: 'my-org', scope: 'acme' },
    { name: 'acme__http', repositoryOwnerLogin: '0xabc', scope: 'acme' },
    { name: 'ratgrep', repositoryOwnerLogin: 'my-org', scope: 'my_org' },
    { name: 'ratgrep', repositoryOwnerLogin: '0xabc', scope: null },
  ])('is $scope for $name in a repository of $repositoryOwnerLogin', (testCase) =>
  {
    const name = packageNameSchema.parse(testCase.name);

    expect(getUnpublishedPackageScope(name, testCase.repositoryOwnerLogin)).toBe(testCase.scope);
  });
});

describe('githubLoginToScope', () =>
{
  it.each([
    ['my-org', 'my_org'],
    ['myorg', 'myorg'],
    ['MyOrg', 'myorg'],
    ['a-b-c', 'a_b_c'],
  ])('maps %s to %s', (githubLogin, scope) =>
  {
    expect(githubLoginToScope(githubLogin)).toBe(scope);
  });

  it.each(['0xabc', '', 'a'.repeat(40)])('has no scope for %s', (githubLogin) =>
  {
    expect(githubLoginToScope(githubLogin)).toBeNull();
  });
});

describe('programNameSchema', () =>
{
  it.each(['serve', '2048', 'std', 'file_path', 'a'.repeat(64)])('accepts %s', (text) =>
  {
    expect(programNameSchema.safeParse(text).success).toBe(true);
  });

  it.each(['', 'Serve', 'acme__serve', '_serve', 'serve_', 'my-tool', '.', '../serve', 'bins/serve', 'a'.repeat(65)])(
    'refuses %j',
    (text) =>
    {
      expect(programNameSchema.safeParse(text).success).toBe(false);
    },
  );
});

describe('scriptNameSchema', () =>
{
  it.each(['dev', 'docs:build', 'Build-All', 'test_unit', 'v1.2', '2048', 'constructor', 'a'.repeat(64)])(
    'accepts %s',
    (text) =>
    {
      expect(scriptNameSchema.safeParse(text).success).toBe(true);
    },
  );

  it.each(['', '-dev', '--release', '_dev', '.dev', ':dev', 'a b', 'dev\n', '@acme/http', 'dév', 'a'.repeat(65)])(
    'refuses %j',
    (text) =>
    {
      expect(scriptNameSchema.safeParse(text).success).toBe(false);
    },
  );
});

describe('getRootProgramName', () =>
{
  it.each([
    { name: 'ratgrep', programName: 'ratgrep' },
    { name: 'acme__http', programName: 'http' },
    { name: `acme__${'a'.repeat(64)}`, programName: 'a'.repeat(64) },
  ])('is the name of $name within its scope', (testCase) =>
  {
    expect(getRootProgramName(packageNameSchema.parse(testCase.name))).toBe(testCase.programName);
  });
});

describe('libraryCrateNameSchema', () =>
{
  it.each(['core', 'std', 'bump', 'proc_macro', 'v2'])('accepts %s', (text) =>
  {
    expect(libraryCrateNameSchema.safeParse(text).success).toBe(true);
  });

  it.each(['', 'Core', '2d', 'acme__core', 'core_', '_core', 'core-io'])('refuses %j', (text) =>
  {
    expect(libraryCrateNameSchema.safeParse(text).success).toBe(false);
  });
});
