import { describe, expect, it } from 'vitest';

import { packageNameSchema } from './names.ts';
import { versionSchema } from './versions.ts';
import {
  buildWebDevicePath,
  buildWebPackagePath,
  buildWebVersionFilePath,
  buildWebVersionFolderPath,
} from './web-paths.ts';

const name = packageNameSchema.parse('acme__file_path');
const version = versionSchema.parse('1.2.3');
const FILE_PATH_PREFIX = '/packages/acme__file_path/versions/1.2.3/file/';

describe('buildWebDevicePath', () =>
{
  it('names the user code in the query of the device page', () =>
  {
    expect(buildWebDevicePath('ABCD-1234')).toBe('/device?code=ABCD-1234');
  });

  it('encodes a user code that holds characters of a query', () =>
  {
    expect(buildWebDevicePath('A B&C')).toBe('/device?code=A+B%26C');
  });
});

describe('buildWebPackagePath', () =>
{
  it('names the package by its crate name', () =>
  {
    expect(buildWebPackagePath(name)).toBe('/packages/acme__file_path');
  });
});

describe('buildWebVersionFolderPath', () =>
{
  it('names the root of the version for the empty folder path', () =>
  {
    expect(buildWebVersionFolderPath({ name: name, version: version, folderPath: '' })).toBe(
      '/packages/acme__file_path/versions/1.2.3/files',
    );
  });

  it('appends each segment of the folder path', () =>
  {
    expect(buildWebVersionFolderPath({ name: name, version: version, folderPath: 'src/net' })).toBe(
      '/packages/acme__file_path/versions/1.2.3/files/src/net',
    );
  });
});

describe('buildWebVersionFilePath', () =>
{
  it.each([
    { case: 'an encoded slash', path: 'src/a%2Fb.rat', encoded: 'src/a%252Fb.rat' },
    { case: 'an encoded percent', path: 'src/a%25b.rat', encoded: 'src/a%2525b.rat' },
    { case: 'a question mark', path: 'src/what?.rat', encoded: 'src/what%3F.rat' },
    { case: 'a hash', path: 'src/#1.rat', encoded: 'src/%231.rat' },
    { case: 'a space', path: 'src/my file.rat', encoded: 'src/my%20file.rat' },
    { case: 'a non-ASCII letter', path: 'src/größe.rat', encoded: 'src/gr%C3%B6%C3%9Fe.rat' },
  ])('encodes each segment on its own for a file name holding $case', (testCase) =>
  {
    expect(buildWebVersionFilePath({ name: name, version: version, path: testCase.path })).toBe(
      `${FILE_PATH_PREFIX}${testCase.encoded}`,
    );
  });
});
