import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { copyCrateSources } from './crate-sources.ts';

const writeSpecFile = async (folderPath: string, relativePath: string): Promise<void> =>
{
  const path = join(folderPath, relativePath);

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `the text of ${relativePath}`);
};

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

    for (const relativePath of [...admittedPaths, ...refusedPaths])
    {
      await writeSpecFile(packageFolderPath, relativePath);
    }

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
    await writeSpecFile(packageFolderPath, 'src/lib.rt');
    await writeSpecFile(outsideFolderPath, 'secret.rt');
    await writeSpecFile(outsideFolderPath, 'shapes/circle.rt');
    await symlink(join(outsideFolderPath, 'secret.rt'), join(packageFolderPath, 'src', 'linked.rt'));
    await symlink(join(outsideFolderPath, 'shapes'), join(packageFolderPath, 'src', 'shapes'));

    const copied = await copyCrateSources({
      packageFolderPath: packageFolderPath,
      workspaceCrateFolderPath: workspaceCrateFolderPath,
    });

    expect(copied).toEqual({ success: true, value: ['src/lib.rt'] });
    expect(await listRelativeFilePaths(workspaceCrateFolderPath)).toEqual(['src/lib.rt']);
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
