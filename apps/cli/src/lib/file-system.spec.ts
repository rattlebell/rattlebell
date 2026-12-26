import { chmod, mkdir, readdir, readFile, readlink, realpath, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { getSpecError } from '../testing/bell-result.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  createFileWhole,
  createFolder,
  createProjectFolder,
  createProjectOutputFolder,
  deleteFiles,
  deleteFolderTree,
  emptyFolder,
  loadFileBytesIfPresent,
  loadFileTextIfPresent,
  loadRealPath,
  replaceFileWhole,
  saveLinkAtomically,
} from './file-system.ts';

let testFolderPath = '';

beforeEach(async () =>
{
  testFolderPath = await createTemporaryFolder();
});

describe('attemptFileSystemCall', () =>
{
  it('answers the value of a call that succeeds', async () =>
  {
    const filePath = join(testFolderPath, 'present.txt');

    await writeFile(filePath, 'content');

    const outcome = await attemptFileSystemCall({
      action: 'read the file',
      path: filePath,
      call: () => readFile(filePath, 'utf8'),
    });

    expect(outcome).toEqual({ success: true, value: 'content' });
  });

  it('answers file-system-failed naming the path and the errno code of a rejected call', async () =>
  {
    const filePath = join(testFolderPath, 'missing.txt');

    const outcome = await attemptFileSystemCall({
      action: 'read the file',
      path: filePath,
      call: () => readFile(filePath, 'utf8'),
    });

    const error = getSpecError(outcome);

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toContain(filePath);
    expect(error.message).toContain('ENOENT');
    expect(error.fix).toContain(filePath);
  });

  it('rethrows an error without an errno code', async () =>
  {
    const outcome = attemptFileSystemCall({
      action: 'read the file',
      path: testFolderPath,
      call: () => Promise.reject(new Error('a bug')),
    });

    await expect(outcome).rejects.toThrow('a bug');
  });
});

describe('loadRealPath', () =>
{
  it('answers the path a link leads to', async () =>
  {
    const targetPath = join(await realpath(testFolderPath), 'target');
    const linkPath = join(testFolderPath, 'link');

    await mkdir(targetPath);
    await symlink(targetPath, linkPath);

    expect(await loadRealPath(linkPath)).toEqual({ success: true, value: targetPath });
  });

  it('answers file-system-failed naming a path that is missing', async () =>
  {
    const missingPath = join(testFolderPath, 'missing');

    const realPath = await loadRealPath(missingPath);

    expect(realPath).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(realPath.success ? '' : realPath.error.message).toContain(`could not resolve the path ${missingPath}`);
  });
});

describe('createFolder', () =>
{
  it('creates a folder with its missing parents and accepts one that stands', async () =>
  {
    const folderPath = join(testFolderPath, 'parent', 'folder');

    expect(await createFolder({ folderPath: folderPath })).toEqual({ success: true, value: null });
    expect(await readdir(folderPath)).toEqual([]);
    expect(await createFolder({ folderPath: folderPath })).toEqual({ success: true, value: null });
  });

  it.skipIf(process.platform === 'win32')('gives each folder it creates the mode', async () =>
  {
    const parentFolderPath = join(testFolderPath, 'parent');
    const folderPath = join(parentFolderPath, 'folder');

    await createFolder({ folderPath: folderPath, mode: 0o700 });

    expect(await loadPermissionBits(parentFolderPath)).toBe(0o700);
    expect(await loadPermissionBits(folderPath)).toBe(0o700);
  });

  it('answers file-system-failed naming a path where a file stands', async () =>
  {
    const filePath = join(testFolderPath, 'file.txt');

    await writeFile(filePath, 'content');

    const error = getSpecError(await createFolder({ folderPath: filePath }));

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toBe(`rattlebell could not create the folder ${filePath}: the file system answered EEXIST.`);
  });
});

describe('createProjectFolder', () =>
{
  it('creates the folder with its missing steps and accepts one that stands', async () =>
  {
    const params = { projectFolderPath: testFolderPath, folderPath: join(testFolderPath, '.rattlebell', 'crates') };

    expect(await createProjectFolder(params)).toEqual({ success: true, value: null });
    expect(await readdir(params.folderPath)).toEqual([]);
    expect(await createProjectFolder(params)).toEqual({ success: true, value: null });
  });

  it.each([
    { title: 'the first step', linkPath: '.rattlebell' },
    { title: 'the folder itself', linkPath: '.rattlebell/crates' },
    { title: 'the folder itself that leads nowhere', linkPath: '.rattlebell/crates', isTargetMissing: true },
  ])('refuses a link in the place of $title and creates nothing behind it', async (testCase) =>
  {
    const outsideFolderPath = await createTemporaryFolder();
    const targetPath = testCase.isTargetMissing === true ? join(outsideFolderPath, 'missing') : outsideFolderPath;
    const linkPath = join(testFolderPath, testCase.linkPath);

    await mkdir(join(linkPath, '..'), { recursive: true });
    await symlink(targetPath, linkPath);

    const error = getSpecError(
      await createProjectFolder({
        projectFolderPath: testFolderPath,
        folderPath: join(testFolderPath, '.rattlebell', 'crates'),
      }),
    );

    expect(error.code).toBe('project-folder-linked');
    expect(error.message).toContain(`A link stands at ${linkPath}`);
    expect(await readdir(outsideFolderPath)).toEqual([]);
  });

  it('refuses a file in the place of a step', async () =>
  {
    await writeFile(join(testFolderPath, '.rattlebell'), '');

    const error = getSpecError(
      await createProjectFolder({
        projectFolderPath: testFolderPath,
        folderPath: join(testFolderPath, '.rattlebell', 'crates'),
      }),
    );

    expect(error.code).toBe('project-folder-linked');
    expect(error.message).toContain(`A file stands at ${join(testFolderPath, '.rattlebell')}`);
  });
});

describe('createProjectOutputFolder', () =>
{
  it('deletes each link directly in the folder and keeps what it leads to and every other entry', async () =>
  {
    const outsideFolderPath = await createTemporaryFolder();
    const folderPath = join(testFolderPath, '.rattlebell', 'build');

    await mkdir(join(folderPath, 'workspace'), { recursive: true });
    await writeFile(join(folderPath, 'app'), 'program\n');
    await writeFile(join(outsideFolderPath, 'profile'), 'mine\n');
    await symlink(join(outsideFolderPath, 'profile'), join(folderPath, 'build-events.json'));
    await symlink(outsideFolderPath, join(folderPath, 'linked-folder'));
    await symlink(join(outsideFolderPath, 'missing'), join(folderPath, 'trial.sh'));

    const outcome = await createProjectOutputFolder({ projectFolderPath: testFolderPath, folderPath: folderPath });

    expect(outcome).toEqual({ success: true, value: null });
    expect((await readdir(folderPath)).toSorted()).toEqual(['app', 'workspace']);
    expect(await readFile(join(outsideFolderPath, 'profile'), 'utf8')).toBe('mine\n');
  });
});

describe('createFileWhole', () =>
{
  it('writes a new file and answers created, leaving no temporary file', async () =>
  {
    const filePath = join(testFolderPath, 'new.bin');

    const outcome = await createFileWhole({ filePath: filePath, content: new Uint8Array([1, 2, 3]) });

    expect(outcome).toEqual({ success: true, value: 'created' });
    expect([...(await readFile(filePath))]).toEqual([1, 2, 3]);
    expect(await readdir(testFolderPath)).toEqual(['new.bin']);
  });

  it('answers exists for an existing file and keeps its bytes, leaving no temporary file', async () =>
  {
    const filePath = join(testFolderPath, 'present.txt');

    await writeFile(filePath, 'kept');

    const outcome = await createFileWhole({ filePath: filePath, content: 'new' });

    expect(outcome).toEqual({ success: true, value: 'exists' });
    expect(await readFile(filePath, 'utf8')).toBe('kept');
    expect(await readdir(testFolderPath)).toEqual(['present.txt']);
  });
});

describe('replaceFileWhole', () =>
{
  it('replaces an existing file, leaving no temporary file', async () =>
  {
    const filePath = join(testFolderPath, 'present.txt');

    await writeFile(filePath, 'old');

    const outcome = await replaceFileWhole({ filePath: filePath, content: 'new' });

    expect(outcome).toEqual({ success: true, value: null });
    expect(await readFile(filePath, 'utf8')).toBe('new');
    expect(await readdir(testFolderPath)).toEqual(['present.txt']);
  });
});

describe('attemptFileSystemCallTolerating', () =>
{
  it('answers null for a tolerated code and file-system-failed for any other', async () =>
  {
    const missingFolderPath = join(testFolderPath, 'missing');
    const fullFolderPath = join(testFolderPath, 'full');

    await mkdir(fullFolderPath);
    await writeFile(join(fullFolderPath, 'file.txt'), 'content');

    const missing = await attemptFileSystemCallTolerating({
      action: 'delete the folder',
      path: missingFolderPath,
      toleratedSystemCodes: ['ENOENT'],
      call: () => rmdir(missingFolderPath),
    });
    const full = await attemptFileSystemCallTolerating({
      action: 'delete the folder',
      path: fullFolderPath,
      toleratedSystemCodes: ['ENOENT'],
      call: () => rmdir(fullFolderPath),
    });

    expect(missing).toEqual({ success: true, value: null });
    expect(full).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
  });
});

describe('loadFileTextIfPresent', () =>
{
  it('answers the text of a file, null for a missing one, and file-system-failed for any other failure', async () =>
  {
    const filePath = join(testFolderPath, 'present.txt');

    await writeFile(filePath, 'content');

    expect(await loadFileTextIfPresent(filePath)).toEqual({ success: true, value: 'content' });
    expect(await loadFileTextIfPresent(join(testFolderPath, 'missing.txt'))).toEqual({ success: true, value: null });
    expect(await loadFileTextIfPresent(testFolderPath)).toMatchObject({
      success: false,
      error: { code: 'file-system-failed' },
    });
  });
});

describe('loadFileBytesIfPresent', () =>
{
  it('answers the bytes of a file and null for a missing one', async () =>
  {
    const filePath = join(testFolderPath, 'file');

    await writeFile(filePath, 'ab');

    expect(await loadFileBytesIfPresent(filePath)).toEqual({ success: true, value: Buffer.from('ab') });
    expect(await loadFileBytesIfPresent(join(testFolderPath, 'missing'))).toEqual({ success: true, value: null });
  });
});

describe('saveLinkAtomically', () =>
{
  it('creates a link, then replaces it with one to another target and leaves no temporary link', async () =>
  {
    const linkPath = join(testFolderPath, 'link');
    const firstTargetFolderPath = join(testFolderPath, 'first');
    const secondTargetFolderPath = join(testFolderPath, 'second');

    const created = await saveLinkAtomically({
      linkPath: linkPath,
      temporaryLinkPath: join(testFolderPath, '.link.1'),
      targetFolderPath: firstTargetFolderPath,
    });

    expect(created).toEqual({ success: true, value: null });
    expect(await readlink(linkPath)).toBe(firstTargetFolderPath);

    const replaced = await saveLinkAtomically({
      linkPath: linkPath,
      temporaryLinkPath: join(testFolderPath, '.link.2'),
      targetFolderPath: secondTargetFolderPath,
    });

    expect(replaced).toEqual({ success: true, value: null });
    expect(await readlink(linkPath)).toBe(secondTargetFolderPath);
    expect(await readdir(testFolderPath)).toEqual(['link']);
  });
});

describe('deleteFolderTree', () =>
{
  it('removes a tree whose folders are read-only', async () =>
  {
    const treeFolderPath = join(testFolderPath, 'tree');
    const innerFolderPath = join(treeFolderPath, 'inner');

    await mkdir(innerFolderPath, { recursive: true });
    await writeFile(join(innerFolderPath, 'file.txt'), 'content');
    await chmod(join(innerFolderPath, 'file.txt'), 0o444);
    await chmod(innerFolderPath, 0o555);
    await chmod(treeFolderPath, 0o555);

    await deleteFolderTree(treeFolderPath);

    expect(await isPathPresent(treeFolderPath)).toBe(false);
  });

  it('accepts a missing folder', async () =>
  {
    await expect(deleteFolderTree(join(testFolderPath, 'missing'))).resolves.toBeUndefined();
  });
});

describe('emptyFolder', () =>
{
  it('deletes read-only folders, files, and links of the folder and keeps the folder itself', async () =>
  {
    const folderPath = join(testFolderPath, 'folder');
    const innerFolderPath = join(folderPath, 'inner');
    const linkedFolderPath = join(testFolderPath, 'linked');

    await mkdir(innerFolderPath, { recursive: true });
    await mkdir(linkedFolderPath);
    await writeFile(join(linkedFolderPath, 'kept.txt'), 'kept');
    await writeFile(join(innerFolderPath, 'file.txt'), 'content');
    await writeFile(join(folderPath, 'file.txt'), 'content');
    await symlink(linkedFolderPath, join(folderPath, 'link'));
    await chmod(innerFolderPath, 0o555);

    const { ino: inodeBefore } = await stat(folderPath);

    await emptyFolder(folderPath);

    expect(await readdir(folderPath)).toEqual([]);
    expect((await stat(folderPath)).ino).toBe(inodeBefore);
    expect(await readdir(linkedFolderPath)).toEqual(['kept.txt']);
  });

  it('deletes a link in place of the folder and keeps what it leads to', async () =>
  {
    const linkedFolderPath = join(testFolderPath, 'linked');
    const linkPath = join(testFolderPath, 'folder');

    await mkdir(linkedFolderPath);
    await writeFile(join(linkedFolderPath, 'kept.txt'), 'kept');
    await symlink(linkedFolderPath, linkPath);

    await emptyFolder(linkPath);

    expect(await isPathPresent(linkPath)).toBe(false);
    expect(await readdir(linkedFolderPath)).toEqual(['kept.txt']);
  });

  it('accepts a missing folder', async () =>
  {
    await expect(emptyFolder(join(testFolderPath, 'missing'))).resolves.toBeUndefined();
  });
});

describe('deleteFiles', () =>
{
  it('deletes each file past a missing one, and answers file-system-failed for a folder', async () =>
  {
    const filePath = join(testFolderPath, 'present.txt');

    await writeFile(filePath, 'content');

    expect(await deleteFiles([join(testFolderPath, 'missing.txt'), filePath])).toEqual({ success: true, value: null });
    expect(await isPathPresent(filePath)).toBe(false);
    expect(getSpecError(await deleteFiles([testFolderPath])).code).toBe('file-system-failed');
  });
});
