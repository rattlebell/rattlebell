import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { lockfileSchema } from '@rattlebell/contract/lockfile';

import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildUnreadableFileError, loadJsonFile, saveJsonFile, sortKeysByCodeUnit } from './json-file.ts';

describe('loadJsonFile', () =>
{
  it('answers the value the schema parsed', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'file.json');

    await writeFile(filePath, '{ "formatVersion": 1, "packages": {} }');

    expect(await loadJsonFile({ filePath: filePath, schema: lockfileSchema })).toEqual({
      kind: 'parsed',
      value: { formatVersion: 1, packages: {} },
    });
  });

  it('answers absent for a missing file and for a path through a file', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'plain'), '');

    expect(await loadJsonFile({ filePath: join(folderPath, 'file.json'), schema: lockfileSchema })).toEqual({
      kind: 'absent',
    });
    expect(await loadJsonFile({ filePath: join(folderPath, 'plain', 'file.json'), schema: lockfileSchema })).toEqual(
      { kind: 'absent' },
    );
  });

  it('answers unreadable with the system code for a folder at the path', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'file.json');

    await mkdir(filePath);

    expect(await loadJsonFile({ filePath: filePath, schema: lockfileSchema })).toEqual({
      kind: 'unreadable',
      systemCode: 'EISDIR',
    });
  });

  it('answers not-json with the syntax error for a file that is not JSON', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'file.json');

    await writeFile(filePath, '{ "formatVersion": 1,');

    const outcome = await loadJsonFile({ filePath: filePath, schema: lockfileSchema });

    expect(outcome.kind === 'not-json' && outcome.syntaxError).toMatch(/JSON/u);
  });

  it('answers invalid with the JSON it refused and each issue by its key, an unknown key among them', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'file.json');

    await writeFile(filePath, '{ "formatVersion": 2, "packages": {}, "extra": true }');

    const outcome = await loadJsonFile({ filePath: filePath, schema: lockfileSchema });

    const issueList = outcome.kind === 'invalid' && outcome.issueList;

    expect(issueList).toContain('formatVersion: ');
    expect(issueList).toContain('extra: unknown key');
    expect(outcome.kind === 'invalid' && outcome.json).toEqual({ formatVersion: 2, packages: {}, extra: true });
  });

  it('names the root for a document that is no object', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'file.json');

    await writeFile(filePath, '[]');

    const outcome = await loadJsonFile({ filePath: filePath, schema: lockfileSchema });

    expect(outcome.kind === 'invalid' && outcome.issueList).toMatch(/^\(root\): /u);
  });
});

describe('buildUnreadableFileError', () =>
{
  it('names the file, the system code, and the remedy', () =>
  {
    const error = buildUnreadableFileError({
      filePath: '/store/file.json',
      systemCode: 'EACCES',
      fileText: 'its list',
      remedyText: 'Delete /store/file.json',
    });

    expect(error).toEqual({
      code: 'file-system-failed',
      message: 'rattlebell could not read its list /store/file.json: the file system answered EACCES.',
      fix: 'Delete /store/file.json, then run the same command again.',
    });
  });
});

describe('sortKeysByCodeUnit', () =>
{
  it('orders the keys by code unit, not by locale, and keeps the values', () =>
  {
    const sorted = sortKeysByCodeUnit({ beta: 2, alpha_two: 3, Zeta: 4, alpha: 1 });

    expect(Object.entries(sorted)).toEqual([['Zeta', 4], ['alpha', 1], ['alpha_two', 3], ['beta', 2]]);
  });
});

describe('saveJsonFile', () =>
{
  it('writes JSON indented by two spaces with a final newline and leaves no other file', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'file.json');

    await writeFile(filePath, 'old');

    expect(await saveJsonFile({ filePath: filePath, value: { a: [1], b: null } })).toEqual({
      success: true,
      value: null,
    });
    expect(await readFile(filePath, 'utf8')).toBe(`{
  "a": [
    1
  ],
  "b": null
}
`);
    expect(await readdir(folderPath)).toEqual(['file.json']);
  });

  it.skipIf(process.platform === 'win32')('writes the given mode, also over a file of mode 0644', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const newFilePath = join(folderPath, 'new.json');
    const replacedFilePath = join(folderPath, 'replaced.json');

    await writeFile(replacedFilePath, 'old');
    await chmod(replacedFilePath, 0o644);

    await saveJsonFile({ filePath: newFilePath, value: {}, fileMode: 0o600 });
    await saveJsonFile({ filePath: replacedFilePath, value: {}, fileMode: 0o600 });

    expect(await loadPermissionBits(newFilePath)).toBe(0o600);
    expect(await loadPermissionBits(replacedFilePath)).toBe(0o600);
  });

  it('answers file-system-failed with the path and the system code when the folder is missing', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'missing', 'file.json');

    const outcome = await saveJsonFile({ filePath: filePath, value: {} });

    expect(outcome).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message: `rattlebell could not write ${filePath}: the file system answered ENOENT.`,
      },
    });
    expect(await readdir(folderPath)).toEqual([]);
  });
});
