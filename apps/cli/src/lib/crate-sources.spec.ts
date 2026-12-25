import { mkdir, readdir, readFile, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';

import { getSpecError } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { copyCrateSources, findLinkedSourcePath } from './crate-sources.ts';

const listRelativeFilePaths = async (folderPath: string): Promise<string[]> =>
{
  const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(folderPath.length + 1))
    .toSorted();
};

describe('copyCrateSources', () =>
{
  it('copies the sources, specs, lemmas, and proofs the rules read, nested folders included, and nothing else', async () =>
  {
    const packageFolderPath = await createTemporaryFolder();
    const workspaceCrateFolderPath = join(await createTemporaryFolder(), 'geometry');
    const admittedPaths = [
      'lemmas/area.antt',
      'proofs/nested/area.antt',
      'specs/area.antt',
      'src/lib.rt',
      'src/shapes/circle.rt',
      'src/shapes/native.rs',
    ];

    const refusedPaths = ['BUILD.bazel', 'rattlebell.json', 'README.md', 'src/BUILD.bazel', 'specs/notes.md'];

    const files: Record<string, string> = {};

    for (const relativePath of [...admittedPaths, ...refusedPaths])
    {
      files[relativePath] = `the text of ${relativePath}`;
    }

    await writeFolderFiles(packageFolderPath, files);

    const copied = await copyCrateSources({
      packageFolderPath: packageFolderPath,
      workspaceCrateFolderPath: workspaceCrateFolderPath,
    });

    expect(copied).toEqual({ success: true, value: admittedPaths });
    expect(await listRelativeFilePaths(workspaceCrateFolderPath)).toEqual(admittedPaths);
    expect(await readFile(join(workspaceCrateFolderPath, 'src/shapes/circle.rt'), 'utf8')).toBe(
      'the text of src/shapes/circle.rt',
    );
  });

  it('follows no symbolic link, to a file or to a folder', async () =>
  {
    const packageFolderPath = await createTemporaryFolder();
    const outsideFolderPath = await createTemporaryFolder();
    const workspaceCrateFolderPath = join(await createTemporaryFolder(), 'geometry');
    await writeFolderFiles(packageFolderPath, { 'src/lib.rt': 'the text of src/lib.rt' });
    await writeFolderFiles(outsideFolderPath, {
      'secret.rt': 'the text of secret.rt',
      'shapes/circle.rt': 'the text of shapes/circle.rt',
    });
    await symlink(join(outsideFolderPath, 'secret.rt'), join(packageFolderPath, 'src', 'linked.rt'));
    await symlink(join(outsideFolderPath, 'shapes'), join(packageFolderPath, 'src', 'shapes'));

    const copied = await copyCrateSources({
      packageFolderPath: packageFolderPath,
      workspaceCrateFolderPath: workspaceCrateFolderPath,
    });

    expect(copied).toEqual({ success: true, value: ['src/lib.rt'] });
    expect(await listRelativeFilePaths(workspaceCrateFolderPath)).toEqual(['src/lib.rt']);
  });

  it.each([
    { title: 'a source', relativePath: 'src/a=b.rt' },
    { title: 'a folder of a source', relativePath: 'specs/a=b/area.antt' },
  ])('refuses $title whose name holds an equals sign, and does not copy it', async (testCase) =>
  {
    const packageFolderPath = await createTemporaryFolder();
    const workspaceCrateFolderPath = await createTemporaryFolder();
    await writeFolderFiles(packageFolderPath, { [testCase.relativePath]: `the text of ${testCase.relativePath}` });

    const copied = await copyCrateSources({
      packageFolderPath: packageFolderPath,
      workspaceCrateFolderPath: workspaceCrateFolderPath,
    });
    const error = getSpecError(copied);

    expect(error.code).toBe('check-path-unsupported');
    expect(error.message).toContain(
      `"${testCase.relativePath}" of the crate in ${packageFolderPath} is refused: the path holds an equals sign`,
    );
    expect(error.fix).toContain('Rename the file or the folder');
    expect(await listRelativeFilePaths(workspaceCrateFolderPath)).toEqual([]);
  });

  it('copies the sources of a package below a folder with an equals sign, and passes over a file it does not copy', async () =>
  {
    const packageFolderPath = join(await createTemporaryFolder(), 'a=b');
    const workspaceCrateFolderPath = join(await createTemporaryFolder(), 'geometry');
    await writeFolderFiles(packageFolderPath, {
      'src/lib.rt': 'the text of src/lib.rt',
      'src/a=b.md': 'the text of src/a=b.md',
    });

    const copied = await copyCrateSources({
      packageFolderPath: packageFolderPath,
      workspaceCrateFolderPath: workspaceCrateFolderPath,
    });

    expect(copied).toEqual({ success: true, value: ['src/lib.rt'] });
  });

  it('answers file-system-failed when the package folder cannot be listed', async () =>
  {
    const copied = await copyCrateSources({
      packageFolderPath: join(await createTemporaryFolder(), 'missing'),
      workspaceCrateFolderPath: join(await createTemporaryFolder(), 'geometry'),
    });

    expect(copied).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
  });
});

describe('findLinkedSourcePath', () =>
{
  let packageFolderPath: string;

  beforeEach(async () =>
  {
    packageFolderPath = await createTemporaryFolder();
  });

  it('answers null for a regular file and for a missing one', async () =>
  {
    await writeFolderFiles(packageFolderPath, { 'proofs/Lib.antt': 'the text of proofs/Lib.antt' });

    expect(await findLinkedSourcePath(packageFolderPath, 'proofs/Lib.antt')).toEqual({ success: true, value: null });
    expect(await findLinkedSourcePath(packageFolderPath, 'specs/Lib.antt')).toEqual({ success: true, value: null });
  });

  it.each([
    { title: 'a linked file', linkPath: 'proofs/Lib.antt' },
    { title: 'a linked folder above it', linkPath: 'proofs' },
  ])('answers $title, also one that leads nowhere', async (testCase) =>
  {
    const linkPath = join(packageFolderPath, testCase.linkPath);

    await mkdir(dirname(linkPath), { recursive: true });
    await symlink('/nowhere/proofs', linkPath);

    expect(await findLinkedSourcePath(packageFolderPath, 'proofs/Lib.antt')).toEqual({
      success: true,
      value: testCase.linkPath,
    });
  });
});
