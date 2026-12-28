import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import {
  formatPackageCall,
  parseDependencyArguments,
  parsePackageArgument,
  parsePackageNameArgument,
  parsePackageNameArguments,
  parsePackageVersionArgument,
  selectHeldPackages,
} from './package-arguments.ts';

const USAGE = 'bell add <name>[@<range>]...';

describe('formatPackageCall', () =>
{
  it.each([
    { registryUrl: DEFAULT_REGISTRY_URL, version: null, text: 'bell x --bin serve @acme/http' },
    {
      registryUrl: 'https://registry.example.com',
      version: versionSchema.parse('1.2.0'),
      text: 'bell x --bin serve --registry https://registry.example.com @acme/http@1.2.0',
    },
  ])('answers $text', (testCase) =>
  {
    expect(formatPackageCall({
      context: { registryUrl: testCase.registryUrl, env: {} },
      commandText: 'bell x',
      optionWords: ['--bin', 'serve'],
      name: packageNameSchema.parse('acme__http'),
      version: testCase.version,
    })).toBe(testCase.text);
  });
});

describe('parseDependencyArguments', () =>
{
  it.each([
    { argument: 'file_path', name: 'file_path', range: null },
    { argument: 'file_path@^1.2.0', name: 'file_path', range: '^1.2.0' },
    { argument: '@acme/file_path', name: 'acme__file_path', range: null },
    { argument: '@acme/file_path@^1.2.0', name: 'acme__file_path', range: '^1.2.0' },
    { argument: 'acme__file_path@>=1.0.0 <2.0.0', name: 'acme__file_path', range: '>=1.0.0 <2.0.0' },
    { argument: '@Acme/File_Path', name: 'acme__file_path', range: null },
    { argument: 'File_Path@1.0.0', name: 'file_path', range: '1.0.0' },
  ])('splits $argument at the last @ after the first character', ({ argument, name, range }) =>
  {
    expect(parseDependencyArguments([argument], USAGE)).toEqual({
      success: true,
      value: [{ name: name, range: range }],
    });
  });

  it('keeps the order of the arguments', () =>
  {
    expect(parseDependencyArguments(['zeta', 'alpha@1'], USAGE)).toEqual({
      success: true,
      value: [{ name: 'zeta', range: null }, { name: 'alpha', range: '1' }],
    });
  });

  it.each(['file_path@not a range', 'file_path@'])('refuses the range of %s as invalid-request', (argument) =>
  {
    const parsed = parseDependencyArguments([argument], USAGE);

    expect(parsed).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(parsed.success ? null : parsed.error.message).toContain(`"${argument}"`);
  });

  it('refuses a name that is no package name as invalid-package-name', () =>
  {
    expect(parseDependencyArguments(['file-path@^1.0.0'], USAGE)).toMatchObject({
      success: false,
      error: { code: 'invalid-package-name' },
    });
  });

  it('refuses an empty list as invalid-request with the usage in its fix', () =>
  {
    const parsed = parseDependencyArguments([], USAGE);

    expect(parsed).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(parsed.success ? null : parsed.error.fix).toContain(USAGE);
  });

  it('refuses a package named twice after folding as invalid-request naming it', () =>
  {
    const parsed = parseDependencyArguments(['@acme/file_path@^1.0.0', 'Acme__File_Path'], USAGE);

    expect(parsed).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(parsed.success ? null : parsed.error.message).toContain('@acme/file_path');
  });
});

describe('parsePackageNameArguments', () =>
{
  it('folds each name to its crate name in the order of the arguments', () =>
  {
    expect(parsePackageNameArguments(['@Acme/File_Path', 'json'], 'bell remove <name>...')).toEqual({
      success: true,
      value: ['acme__file_path', 'json'],
    });
  });

  it('refuses an empty list, a name given twice, and a refused name', () =>
  {
    expect(parsePackageNameArguments([], 'bell remove <name>...')).toMatchObject({
      success: false,
      error: { code: 'invalid-request' },
    });
    expect(parsePackageNameArguments(['json', 'JSON'], 'bell remove <name>...')).toMatchObject({
      success: false,
      error: { code: 'invalid-request' },
    });
    expect(parsePackageNameArguments(['std'], 'bell remove <name>...')).toMatchObject({
      success: false,
      error: { code: 'invalid-package-name' },
    });
  });
});

describe('selectHeldPackages', () =>
{
  type SpecHeldPackage = {
    name: PackageName;
    version: string;
  };

  const heldJson: SpecHeldPackage = { name: packageNameSchema.parse('json'), version: '1.0.0' };
  const heldHttp: SpecHeldPackage = { name: packageNameSchema.parse('acme__http'), version: '2.0.0' };
  const heldSerde: SpecHeldPackage = { name: packageNameSchema.parse('serde'), version: '3.0.0' };

  const selectPackages = (names: PackageName[] | null, held: SpecHeldPackage[]): BellResult<SpecHeldPackage[]> =>
  {
    return selectHeldPackages({
      names: names,
      held: held,
      usage: 'bell remove <name>...',
      heldText: 'the dependencies',
      formatMessage: (absentList, heldList) => `No dependency ${absentList}; there are: ${heldList}.`,
    });
  };

  it.each([
    { held: [heldSerde, heldHttp, heldJson] },
    { held: [] },
  ])('answers all of $held.length held packages as they stand when the call names none', (testCase) =>
  {
    expect(selectPackages(null, testCase.held)).toEqual({ success: true, value: testCase.held });
  });

  it('answers the named packages alone, in the order of the names', () =>
  {
    expect(selectPackages([heldJson.name, heldHttp.name], [heldHttp, heldSerde, heldJson])).toEqual({
      success: true,
      value: [heldJson, heldHttp],
    });
  });

  it('names the absent ones alone, and the held ones in the message and the fix', () =>
  {
    expect(selectPackages([heldJson.name, heldHttp.name, heldSerde.name], [heldHttp])).toEqual({
      success: false,
      error: {
        code: 'not-found',
        message: 'No dependency json, serde; there are: @acme/http.',
        fix: 'Run `bell remove <name>...` again with only names of the dependencies: @acme/http.',
      },
    });
  });

  it('says none where nothing is held', () =>
  {
    expect(selectPackages([heldHttp.name], [])).toEqual({
      success: false,
      error: {
        code: 'not-found',
        message: 'No dependency @acme/http; there are: none.',
        fix: 'Run `bell remove <name>...` again with only names of the dependencies: none.',
      },
    });
  });
});

describe('parsePackageNameArgument', () =>
{
  it('folds the one name to its crate name', () =>
  {
    expect(parsePackageNameArgument(['@Acme/File_Path'], 'bell why <name>')).toEqual({
      success: true,
      value: 'acme__file_path',
    });
  });

  it.each([
    [[], 'none'],
    [['json', 'serde'], '2: json serde'],
  ])('refuses %j as invalid-request naming what it got and the usage', (positionals, given) =>
  {
    expect(parsePackageNameArgument(positionals, 'bell why <name>')).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: `The command takes exactly one package name, and got ${given}; the usage is \`bell why <name>\`.`,
        fix: 'Run `bell why <name>` with one package name, written as @acme/file_path or as acme__file_path.',
      },
    });
  });

  it('refuses a name that is no package name as invalid-package-name', () =>
  {
    expect(parsePackageNameArgument(['std'], 'bell why <name>')).toMatchObject({
      success: false,
      error: { code: 'invalid-package-name' },
    });
  });
});

describe('parsePackageArgument', () =>
{
  const PROGRAM_USAGE = 'bell add -g <name>[@<version>]';

  it.each([
    { argument: 'ratwc', name: 'ratwc', version: null },
    { argument: 'ratwc@1.2.0', name: 'ratwc', version: '1.2.0' },
    { argument: '@acme/http', name: 'acme__http', version: null },
    { argument: '@acme/http@1.2.0', name: 'acme__http', version: '1.2.0' },
    { argument: '@Acme/HTTP@1.0.0-rc.1', name: 'acme__http', version: '1.0.0-rc.1' },
  ])('splits $argument into its name and its exact version', ({ argument, name, version }) =>
  {
    expect(parsePackageArgument([argument], PROGRAM_USAGE)).toEqual({
      success: true,
      value: { name: name, version: version },
    });
  });

  it.each(['^1.2.0', '1', 'latest', ''])('refuses "%s" behind the @ and names the exact form', (versionText) =>
  {
    expect(parsePackageArgument([`@acme/http@${versionText}`], PROGRAM_USAGE)).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: `The argument "@acme/http@${versionText}" names "${versionText}", which is not one exact version.`,
        fix:
          'Write an exact version after the last @, such as @acme/http@1.2.0, and no range, or leave out the @ to take the newest version.',
      },
    });
  });

  it('refuses a call without a package, with the usage', () =>
  {
    expect(parsePackageArgument([], PROGRAM_USAGE)).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message:
          `The command takes exactly one package as <name>[@<version>], and got none; the usage is \`${PROGRAM_USAGE}\`.`,
        fix:
          `Run \`${PROGRAM_USAGE}\` with one package, written as @acme/http or, for one exact version, as @acme/http@1.2.0.`,
      },
    });
  });

  it('refuses a name that is no package name as invalid-package-name', () =>
  {
    expect(parsePackageArgument(['rat-wc@1.0.0'], PROGRAM_USAGE)).toMatchObject({
      success: false,
      error: { code: 'invalid-package-name' },
    });
  });
});

describe('parsePackageVersionArgument', () =>
{
  const VERSION_USAGE = 'bell yank <name>@<version> --message <message>';
  const VERSION_FIX =
    'Run `bell yank <name>@<version> --message <message>` with one package version, written as @acme/file_path@1.0.0 or as acme__file_path@1.0.0.';

  it.each(['acme__file_path@1.0.0', '@acme/file_path@1.0.0', '@Acme/File_Path@1.0.0'])(
    'splits %s at the last @ after the first character and folds the name to its crate name',
    (argument) =>
    {
      expect(parsePackageVersionArgument([argument], VERSION_USAGE)).toEqual({
        success: true,
        value: { name: 'acme__file_path', version: '1.0.0' },
      });
    },
  );

  it.each([
    [[], 'none'],
    [['json@1.0.0', 'serde@1.0.0'], '2: json@1.0.0 serde@1.0.0'],
  ])('refuses %j as invalid-request naming what it got and the usage', (positionals, given) =>
  {
    expect(parsePackageVersionArgument(positionals, VERSION_USAGE)).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message:
          `The command takes exactly one package version as <name>@<version>, and got ${given}; the usage is \`${VERSION_USAGE}\`.`,
        fix: VERSION_FIX,
      },
    });
  });

  it.each(['acme__file_path', '@acme/file_path'])(
    'refuses %s, which names no version, as invalid-request',
    (argument) =>
    {
      expect(parsePackageVersionArgument([argument], VERSION_USAGE)).toEqual({
        success: false,
        error: { code: 'invalid-request', message: `The argument "${argument}" names no version.`, fix: VERSION_FIX },
      });
    },
  );

  it.each(['1.0', '^1.0.0', ''])(
    'refuses the version "%s", which is no semantic version, as invalid-request',
    (version) =>
    {
      expect(parsePackageVersionArgument([`json@${version}`], VERSION_USAGE)).toEqual({
        success: false,
        error: {
          code: 'invalid-request',
          message: `The version "${version}" is not a semantic version.`,
          fix: VERSION_FIX,
        },
      });
    },
  );

  it('refuses a name that is no package name as invalid-package-name', () =>
  {
    expect(parsePackageVersionArgument(['file-path@1.0.0'], VERSION_USAGE)).toMatchObject({
      success: false,
      error: { code: 'invalid-package-name' },
    });
  });
});
