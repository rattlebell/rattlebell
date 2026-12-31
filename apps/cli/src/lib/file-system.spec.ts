import type * as FileSystem from 'node:fs/promises';

import {
  chmod,
  chown,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rmdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { toSystemFileMode } from '@rattlebell/archive/archive.fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  closeFolderIfCanBePrivate,
  createFileWhole,
  createFolder,
  createProjectFolder,
  deleteEntry,
  deleteFolder,
  deleteFolderTree,
  deleteLeftoverFile,
  findInNearestFolder,
  listFolderEntries,
  loadEntryStats,
  loadLinkTarget,
  loadRealPath,
  replaceFileKeepingAttributes,
  replaceFileWhole,
  saveLink,
  trimWindowsLinkTarget,
  visitFolderEntries,
} from './file-system.ts';

// Every call stays real; a spec may make the system refuse one.
vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return {
    ...actual,
    chmod: vi.fn(actual.chmod),
    chown: vi.fn(actual.chown),
    link: vi.fn(actual.link),
    writeFile: vi.fn(actual.writeFile),
  };
});

const buildSystemError = (code: string): Error =>
{
  return Object.assign(new Error('refused'), { code: code });
};

let testFolderPath = '';

beforeEach(async () =>
{
  vi.mocked(link).mockReset();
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
    // An agent follows the fix, and the author of a package may have named the file.
    expect(error.fix).toContain('for the path the message names');
    expect(error.fix).not.toContain(filePath);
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

describe('findInNearestFolder', () =>
{
  it('answers the value of the nearest folder that gives one, the start folder first', async () =>
  {
    const outerFolderPath = join(testFolderPath, 'outer');
    const innerFolderPath = join(outerFolderPath, 'middle', 'inner');
    const valuesByFolderPath = new Map([[testFolderPath, 'far'], [outerFolderPath, 'near']]);

    const loadInFolder = (folderPath: string): Promise<string | null> =>
    {
      return Promise.resolve(valuesByFolderPath.get(folderPath) ?? null);
    };

    expect(await findInNearestFolder(innerFolderPath, loadInFolder)).toEqual({
      folderPath: outerFolderPath,
      value: 'near',
    });
    expect(await findInNearestFolder(testFolderPath, loadInFolder)).toEqual({
      folderPath: testFolderPath,
      value: 'far',
    });
  });

  it('asks each folder up to the root of the disk once and answers null where none gives a value', async () =>
  {
    const askedFolderPaths: string[] = [];

    const found = await findInNearestFolder('/one/two', (folderPath) =>
    {
      askedFolderPaths.push(folderPath);

      return Promise.resolve(null);
    });

    expect(found).toBeNull();
    // On Windows the root is that of the current drive.
    expect(askedFolderPaths).toEqual([resolve('/one/two'), resolve('/one'), resolve('/')]);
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

describe.skipIf(process.platform === 'win32')('closeFolderIfCanBePrivate', () =>
{
  it('creates a missing folder closed to other users', async () =>
  {
    const folderPath = join(testFolderPath, 'store');

    expect(await closeFolderIfCanBePrivate({ folderPath: folderPath, canBePrivate: true })).toEqual({
      success: true,
      value: null,
    });
    expect(await loadPermissionBits(folderPath)).toBe(0o700);
  });

  it('closes a folder that stands open, and changes no mode of a closed one', async () =>
  {
    const folderPath = join(testFolderPath, 'store');
    await mkdir(folderPath);
    await chmod(folderPath, 0o755);

    getSpecValue(await closeFolderIfCanBePrivate({ folderPath: folderPath, canBePrivate: true }));

    expect(await loadPermissionBits(folderPath)).toBe(0o700);

    vi.mocked(chmod).mockClear();
    getSpecValue(await closeFolderIfCanBePrivate({ folderPath: folderPath, canBePrivate: true }));

    expect(chmod).not.toHaveBeenCalled();
  });

  it('takes no step for content that is public: it creates no folder and changes no mode', async () =>
  {
    const folderPath = join(testFolderPath, 'store');
    const missingFolderPath = join(testFolderPath, 'missing');
    await mkdir(folderPath);
    await chmod(folderPath, 0o755);
    vi.mocked(chmod).mockClear();

    expect(await closeFolderIfCanBePrivate({ folderPath: folderPath, canBePrivate: false })).toEqual({
      success: true,
      value: null,
    });
    expect(await closeFolderIfCanBePrivate({ folderPath: missingFolderPath, canBePrivate: false })).toEqual({
      success: true,
      value: null,
    });

    expect(chmod).not.toHaveBeenCalled();
    expect(await loadPermissionBits(folderPath)).toBe(0o755);
    expect(await isPathPresent(missingFolderPath)).toBe(false);
  });

  it('answers file-system-failed for the folder of another user, with a way out in its fix', async () =>
  {
    const folderPath = join(testFolderPath, 'store');
    await mkdir(folderPath);
    await chmod(folderPath, 0o755);
    vi.mocked(chmod).mockRejectedValueOnce(buildSystemError('EPERM'));

    const error = getSpecError(await closeFolderIfCanBePrivate({ folderPath: folderPath, canBePrivate: true }));

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toBe(
      `rattlebell could not close to other users the folder ${folderPath}: the file system answered EPERM.`,
    );
    expect(error.fix).toContain('RATTLEBELL_HOME');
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

  it('answers file-system-failed for a path below a file', async () =>
  {
    const parentFilePath = join(testFolderPath, 'file.txt');

    await writeFile(parentFilePath, 'content');

    const outcome = await createFileWhole({ filePath: join(parentFilePath, 'new.txt'), content: 'new' });

    expect(getSpecError(outcome).code).toBe('file-system-failed');
  });

  it('leaves nothing where the file system refuses the hard link', async () =>
  {
    vi.mocked(link).mockRejectedValueOnce(buildSystemError('EIO'));

    const outcome = await createFileWhole({ filePath: join(testFolderPath, 'new.txt'), content: 'new' });

    expect(getSpecError(outcome).message).toContain('EIO');
    expect(await readdir(testFolderPath)).toEqual([]);
  });

  it.each(['EPERM', 'ENOTSUP'])('copies the bytes and answers created where a link answers %s', async (code) =>
  {
    vi.mocked(link).mockRejectedValue(buildSystemError(code));

    const filePath = join(testFolderPath, 'new.bin');

    const outcome = await createFileWhole({ filePath: filePath, content: new Uint8Array([1, 2, 3]) });

    expect(outcome).toEqual({ success: true, value: 'created' });
    expect([...(await readFile(filePath))]).toEqual([1, 2, 3]);
    expect(await readdir(testFolderPath)).toEqual(['new.bin']);
  });

  it.each(['EPERM', 'ENOTSUP'])(
    'answers exists for a file that stands and keeps its bytes where a link answers %s',
    async (code) =>
    {
      vi.mocked(link).mockRejectedValue(buildSystemError(code));

      const filePath = join(testFolderPath, 'present.txt');

      await writeFile(filePath, 'kept');

      const outcome = await createFileWhole({ filePath: filePath, content: 'new' });

      expect(outcome).toEqual({ success: true, value: 'exists' });
      expect(await readFile(filePath, 'utf8')).toBe('kept');
      expect(await readdir(testFolderPath)).toEqual(['present.txt']);
    },
  );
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

  it('names the file it could not write for a path below a file', async () =>
  {
    const parentFilePath = join(testFolderPath, 'file.txt');
    const filePath = join(parentFilePath, 'new.txt');

    await writeFile(parentFilePath, 'content');

    const error = getSpecError(await replaceFileWhole({ filePath: filePath, content: 'new' }));

    expect(error.code).toBe('file-system-failed');
    // ENOTDIR, or ENOENT on Windows.
    expect(error.message).toContain(`rattlebell could not write ${filePath}: the file system answered EN`);
  });

  it('keeps a folder in the place of the file, leaving no temporary file', async () =>
  {
    const folderPath = join(testFolderPath, 'folder');

    await mkdir(folderPath);

    const outcome = await replaceFileWhole({ filePath: folderPath, content: 'new' });

    expect(getSpecError(outcome).code).toBe('file-system-failed');
    expect(await readdir(testFolderPath)).toEqual(['folder']);
    expect(await readdir(folderPath)).toEqual([]);
  });
});

describe('replaceFileKeepingAttributes', () =>
{
  let filePath = '';

  beforeEach(async () =>
  {
    filePath = join(testFolderPath, 'present.txt');
    await writeFile(filePath, 'old');
  });

  afterEach(() =>
  {
    vi.mocked(chmod).mockReset();
  });

  // As on a mount that gives every file one fixed owner and mode, where only that owner may call chmod.
  it('replaces a file whose mode is right already where the system refuses every chmod', async () =>
  {
    const stats = await lstat(filePath);
    vi.mocked(chmod).mockRejectedValue(buildSystemError('EPERM'));

    const outcome = await replaceFileKeepingAttributes({ filePath: filePath, content: 'new', stats: stats });

    expect(outcome).toEqual({ success: true, value: null });
    expect(await readFile(filePath, 'utf8')).toBe('new');
    expect(await readdir(testFolderPath)).toEqual(['present.txt']);
  });

  it('writes the file in place where the system refuses its mode, and keeps nothing of a longer text', async () =>
  {
    await writeFile(filePath, 'the old and longer text');
    const stats = await lstat(filePath);
    vi.mocked(chmod).mockRejectedValue(buildSystemError('EPERM'));

    const outcome = await replaceFileKeepingAttributes({
      filePath: filePath,
      content: 'new',
      stats: { mode: stats.mode ^ 0o111, uid: stats.uid, gid: stats.gid, nlink: 1 },
    });

    expect(outcome).toEqual({ success: true, value: null });
    expect(await readFile(filePath, 'utf8')).toBe('new');
    expect((await lstat(filePath)).ino).toBe(stats.ino);
    expect(await readdir(testFolderPath)).toEqual(['present.txt']);
  });

  it('sets the mode again after a change of the owner, which takes the setuid and setgid bits', async () =>
  {
    const stats = await lstat(filePath);
    vi.mocked(chown).mockResolvedValueOnce();
    vi.mocked(chmod).mockClear();

    const outcome = await replaceFileKeepingAttributes({
      filePath: filePath,
      content: 'new',
      stats: { mode: stats.mode, uid: stats.uid + 1, gid: stats.gid, nlink: 1 },
    });

    expect(outcome).toEqual({ success: true, value: null });
    expect(chmod).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('present.txt'), stats.mode);
  });

  it('gives the new file the mode, also a right the umask takes from a new file', async () =>
  {
    await chmod(filePath, 0o777);
    const stats = await lstat(filePath);

    const outcome = await replaceFileKeepingAttributes({ filePath: filePath, content: 'new', stats: stats });

    expect(outcome).toEqual({ success: true, value: null });
    expect(await readFile(filePath, 'utf8')).toBe('new');
    expect(await loadPermissionBits(filePath)).toBe(toSystemFileMode(0o777));
    expect((await lstat(filePath)).ino).not.toBe(stats.ino);
    expect(await readdir(testFolderPath)).toEqual(['present.txt']);
  });

  it.each(['EPERM', 'EINVAL'])('writes the file in place where the system refuses its owner with %s', async (code) =>
  {
    const stats = await lstat(filePath);
    vi.mocked(chown).mockRejectedValueOnce(buildSystemError(code));

    const outcome = await replaceFileKeepingAttributes({
      filePath: filePath,
      content: 'new',
      stats: { mode: stats.mode, uid: stats.uid + 1, gid: stats.gid, nlink: 1 },
    });

    expect(outcome).toEqual({ success: true, value: null });
    expect(await readFile(filePath, 'utf8')).toBe('new');
    expect((await lstat(filePath)).ino).toBe(stats.ino);
    expect(await readdir(testFolderPath)).toEqual(['present.txt']);
  });

  it('keeps the text after any other error of the owner', async () =>
  {
    const stats = await lstat(filePath);
    vi.mocked(chown).mockRejectedValueOnce(buildSystemError('EIO'));

    const outcome = await replaceFileKeepingAttributes({
      filePath: filePath,
      content: 'new',
      stats: { mode: stats.mode, uid: stats.uid + 1, gid: stats.gid, nlink: 1 },
    });

    expect(getSpecError(outcome).message).toContain('EIO');
    expect(await readFile(filePath, 'utf8')).toBe('old');
    expect(await readdir(testFolderPath)).toEqual(['present.txt']);
  });

  it('keeps the text of a file with a second hard link on a full disk', async () =>
  {
    await link(filePath, join(testFolderPath, 'linked.txt'));
    const stats = await lstat(filePath);
    vi.mocked(writeFile).mockRejectedValueOnce(buildSystemError('ENOSPC'));

    const outcome = await replaceFileKeepingAttributes({ filePath: filePath, content: 'new', stats: stats });

    expect(getSpecError(outcome).message).toContain('ENOSPC');
    expect(await readFile(filePath, 'utf8')).toBe('old');
    expect(await readdir(testFolderPath)).toEqual(['linked.txt', 'present.txt']);
  });

  it('gives back the room of the temporary file before it writes in place', async () =>
  {
    const actual = await vi.importActual<typeof FileSystem>('node:fs/promises');
    let pathsDuringWrite: string[] = [];

    await link(filePath, join(testFolderPath, 'linked.txt'));
    const stats = await lstat(filePath);
    vi.mocked(writeFile)
      .mockImplementationOnce(actual.writeFile)
      .mockImplementationOnce(async (...writeArguments) =>
      {
        pathsDuringWrite = await readdir(testFolderPath, { recursive: true });

        await actual.writeFile(...writeArguments);
      });

    const outcome = await replaceFileKeepingAttributes({ filePath: filePath, content: 'new', stats: stats });

    expect(outcome).toEqual({ success: true, value: null });
    expect(await readFile(filePath, 'utf8')).toBe('new');
    expect(pathsDuringWrite.filter((path) => path.endsWith('present.txt'))).toEqual(['present.txt']);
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

describe('visitFolderEntries', () =>
{
  it('visits each entry of the folder alone, a link as itself', async () =>
  {
    const innerFolderPath = join(testFolderPath, 'inner');
    const visits: string[] = [];

    await mkdir(innerFolderPath);
    await writeFile(join(innerFolderPath, 'deeper.txt'), 'content');
    await writeFile(join(testFolderPath, 'file.txt'), 'content');
    await symlink(innerFolderPath, join(testFolderPath, 'link'));

    const outcome = await visitFolderEntries(testFolderPath, (entry) =>
    {
      expect(entry.path).toBe(join(testFolderPath, entry.name));
      visits.push(
        `${entry.name} file=${entry.stats.isFile()} folder=${entry.stats.isDirectory()} link=${entry.stats.isSymbolicLink()}`,
      );

      return Promise.resolve({ success: true, value: null });
    });

    expect(outcome).toEqual({ success: true, value: null });
    expect(visits.toSorted()).toEqual([
      'file.txt file=true folder=false link=false',
      'inner file=false folder=true link=false',
      'link file=false folder=false link=true',
    ]);
  });

  it('answers the first failure of a visit and visits no entry after it', async () =>
  {
    const error = { code: 'build-failed', message: 'The visit failed.', fix: 'Mend the visit.' } as const;
    const visitedNames: string[] = [];

    await writeFile(join(testFolderPath, 'a.txt'), 'content');
    await writeFile(join(testFolderPath, 'b.txt'), 'content');

    const outcome = await visitFolderEntries(testFolderPath, (entry) =>
    {
      visitedNames.push(entry.name);

      return Promise.resolve({ success: false, error: error });
    });

    expect(outcome).toEqual({ success: false, error: error });
    expect(visitedNames).toHaveLength(1);
  });

  it('answers file-system-failed for a missing folder and for an entry that goes before its visit', async () =>
  {
    const missingFolderPath = join(testFolderPath, 'missing');
    const folderPath = join(testFolderPath, 'folder');

    await mkdir(folderPath);
    await writeFile(join(folderPath, 'a.txt'), 'content');
    await writeFile(join(folderPath, 'b.txt'), 'content');

    const missing = await visitFolderEntries(
      missingFolderPath,
      () => Promise.resolve({ success: true, value: null }),
    );
    const emptied = await visitFolderEntries(folderPath, async () =>
    {
      await deleteFolderTree(folderPath);

      return { success: true, value: null };
    });

    expect(getSpecError(missing).message).toContain(`could not list the folder ${missingFolderPath}`);
    expect(getSpecError(emptied).message).toContain(`could not read the type of ${folderPath}`);
  });
});

describe('saveLink', () =>
{
  it('creates a link, then replaces it with one to another target and leaves no temporary link', async () =>
  {
    const linkPath = join(testFolderPath, 'link');
    const firstTargetFolderPath = join(testFolderPath, 'first');
    const secondTargetFolderPath = join(testFolderPath, 'second');

    expect(await saveLink({ linkPath: linkPath, targetPath: firstTargetFolderPath })).toEqual({
      success: true,
      value: 'saved',
    });
    expect(getSpecValue(await loadLinkTarget(linkPath))).toBe(firstTargetFolderPath);

    expect(await saveLink({ linkPath: linkPath, targetPath: secondTargetFolderPath })).toEqual({
      success: true,
      value: 'saved',
    });
    expect(getSpecValue(await loadLinkTarget(linkPath))).toBe(secondTargetFolderPath);
    expect(await readdir(testFolderPath)).toEqual(['link']);
  });

  it('leaves a link that holds the target already untouched', async () =>
  {
    const linkPath = join(testFolderPath, 'link');
    const targetPath = join(testFolderPath, 'target');

    await saveLink({ linkPath: linkPath, targetPath: targetPath });

    const inodeBefore = (await lstat(linkPath)).ino;

    expect(await saveLink({ linkPath: linkPath, targetPath: targetPath })).toEqual({
      success: true,
      value: 'unchanged',
    });
    expect((await lstat(linkPath)).ino).toBe(inodeBefore);
  });

  it('replaces a file', async () =>
  {
    const linkPath = join(testFolderPath, 'link');
    const targetPath = join(testFolderPath, 'target');

    await writeFile(linkPath, 'content');

    expect(await saveLink({ linkPath: linkPath, targetPath: targetPath })).toEqual({ success: true, value: 'saved' });
    expect(getSpecValue(await loadLinkTarget(linkPath))).toBe(targetPath);
  });

  it('leaves a folder at the place of the link as it is, and no temporary link', async () =>
  {
    const folderPath = join(testFolderPath, 'folder');

    await mkdir(folderPath);

    const saved = await saveLink({ linkPath: folderPath, targetPath: join(testFolderPath, 'target') });

    expect(getSpecError(saved).code).toBe('file-system-failed');
    expect(await readdir(testFolderPath)).toEqual(['folder']);
    expect(await readdir(folderPath)).toEqual([]);
  });

  it.each([
    { title: 'one target', targetNames: Array.from({ length: 8 }, () => 'target') },
    { title: 'different targets', targetNames: Array.from({ length: 8 }, (_, i) => `target-${i}`) },
  ])('succeeds in each of several calls at once with $title and leaves one link', async ({ targetNames }) =>
  {
    const linkPath = join(testFolderPath, 'link');
    const targetPaths = targetNames.map((targetName) => join(testFolderPath, targetName));

    const outcomes = await Promise.all(
      targetPaths.map((targetPath) => saveLink({ linkPath: linkPath, targetPath: targetPath })),
    );

    expect(outcomes.filter((outcome) => !outcome.success)).toEqual([]);
    expect(targetPaths).toContain(getSpecValue(await loadLinkTarget(linkPath)));
    expect(await readdir(testFolderPath)).toEqual(['link']);
  });
});

describe('trimWindowsLinkTarget', () =>
{
  it.each([
    { target: 'C:\\work\\app\\', trimmed: 'C:\\work\\app' },
    { target: 'C:\\work\\app', trimmed: 'C:\\work\\app' },
    { target: 'C:\\', trimmed: 'C:\\' },
    { target: '\\\\server\\share\\', trimmed: '\\\\server\\share\\' },
    { target: '\\\\server\\share\\app\\', trimmed: '\\\\server\\share\\app' },
  ])('answers $trimmed for $target', ({ target, trimmed }) =>
  {
    expect(trimWindowsLinkTarget(target)).toBe(trimmed);
  });
});

describe('loadLinkTarget', () =>
{
  it('answers the text of a link, also of a relative one and of one that reaches nothing', async () =>
  {
    const linkPath = join(testFolderPath, 'link');
    const targetPath = join('..', 'nowhere');

    await symlink(targetPath, linkPath);

    expect(await loadLinkTarget(linkPath)).toEqual({ success: true, value: targetPath });
  });

  // A name may end so everywhere but on Windows.
  it.skipIf(process.platform === 'win32')('keeps a backslash at the end of a target', async () =>
  {
    const linkPath = join(testFolderPath, 'link');

    await symlink('folder\\', linkPath);

    expect(await loadLinkTarget(linkPath)).toEqual({ success: true, value: 'folder\\' });
  });

  it('answers null for a missing entry, a file, and a folder', async () =>
  {
    const filePath = join(testFolderPath, 'file.txt');

    await writeFile(filePath, 'content');

    expect(await loadLinkTarget(join(testFolderPath, 'missing'))).toEqual({ success: true, value: null });
    expect(await loadLinkTarget(filePath)).toEqual({ success: true, value: null });
    expect(await loadLinkTarget(testFolderPath)).toEqual({ success: true, value: null });
  });
});

describe('listFolderEntries', () =>
{
  it('lists each entry with its own type, and nothing for a missing folder', async () =>
  {
    await mkdir(join(testFolderPath, 'folder'));
    await symlink('folder', join(testFolderPath, 'link'));

    const entries = getSpecValue(await listFolderEntries(testFolderPath));

    expect(entries.map((entry) => `${entry.name} link=${entry.isSymbolicLink()}`).toSorted()).toEqual([
      'folder link=false',
      'link link=true',
    ]);
    expect(await listFolderEntries(join(testFolderPath, 'missing'))).toEqual({ success: true, value: [] });
  });

  it('answers file-system-failed for a file in the place of the folder', async () =>
  {
    const filePath = join(testFolderPath, 'file.txt');

    await writeFile(filePath, 'content');

    expect(getSpecError(await listFolderEntries(filePath)).message).toBe(
      `rattlebell could not list the folder ${filePath}: the file system answered ENOTDIR.`,
    );
  });
});

describe('loadEntryStats', () =>
{
  it('answers the stats of a link itself, and null for a missing entry', async () =>
  {
    const linkPath = join(testFolderPath, 'link');

    await symlink('nowhere', linkPath);

    expect(getSpecValue(await loadEntryStats(linkPath))?.isSymbolicLink()).toBe(true);
    expect(await loadEntryStats(join(testFolderPath, 'missing'))).toEqual({ success: true, value: null });
  });
});

describe('deleteEntry', () =>
{
  it('deletes a link and keeps what it leads to, and counts a missing entry as deleted', async () =>
  {
    const filePath = join(testFolderPath, 'file.txt');
    const linkPath = join(testFolderPath, 'link');

    await writeFile(filePath, 'content');
    await symlink(filePath, linkPath);

    expect(await deleteEntry({ action: 'delete the link', path: linkPath })).toEqual({ success: true, value: null });
    expect(await readdir(testFolderPath)).toEqual(['file.txt']);
    expect(await deleteEntry({ action: 'delete the link', path: linkPath })).toEqual({ success: true, value: null });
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

  it('deletes a link in place of the folder and keeps what it leads to', async () =>
  {
    const linkedFolderPath = join(testFolderPath, 'linked');
    const linkPath = join(testFolderPath, 'folder');

    await mkdir(linkedFolderPath);
    await writeFile(join(linkedFolderPath, 'kept.txt'), 'kept');
    await symlink(linkedFolderPath, linkPath);

    await deleteFolderTree(linkPath);

    expect(await isPathPresent(linkPath)).toBe(false);
    expect(await readdir(linkedFolderPath)).toEqual(['kept.txt']);
  });

  it('accepts a missing folder', async () =>
  {
    await expect(deleteFolderTree(join(testFolderPath, 'missing'))).resolves.toBeUndefined();
  });
});

describe('deleteFolder', () =>
{
  it('removes a tree whose folders are read-only, and counts a missing one as deleted', async () =>
  {
    const folderPath = join(testFolderPath, 'folder');

    await mkdir(join(folderPath, 'inner'), { recursive: true });
    await chmod(folderPath, 0o555);

    expect(await deleteFolder(folderPath)).toEqual({ success: true, value: null });
    expect(await isPathPresent(folderPath)).toBe(false);
    expect(await deleteFolder(folderPath)).toEqual({ success: true, value: null });
  });
});

describe('a path below a file', () =>
{
  // Windows answers ENOENT for such a path, so there it counts as a missing entry.
  it.skipIf(process.platform === 'win32').each([
    { title: 'loadLinkTarget', action: 'read the link', call: loadLinkTarget },
    { title: 'loadEntryStats', action: 'read the type of', call: loadEntryStats },
    {
      title: 'deleteEntry',
      action: 'delete the record',
      call: (path: string) => deleteEntry({ action: 'delete the record', path: path }),
    },
    { title: 'deleteFolder', action: 'delete the folder', call: deleteFolder },
  ])('makes $title answer file-system-failed', async ({ action, call }) =>
  {
    const filePath = join(testFolderPath, 'file.txt');
    const path = join(filePath, 'entry');

    await writeFile(filePath, 'content');

    const error = getSpecError<unknown>(await call(path));

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toBe(`rattlebell could not ${action} ${path}: the file system answered ENOTDIR.`);
  });
});

describe('deleteLeftoverFile', () =>
{
  it('deletes the file, and passes over a missing one', async () =>
  {
    const filePath = join(testFolderPath, 'file.txt');

    await writeFile(filePath, 'content');
    await deleteLeftoverFile(filePath);

    expect(await isPathPresent(filePath)).toBe(false);
    await expect(deleteLeftoverFile(filePath)).resolves.toBeUndefined();
  });

  it('passes over a folder in its place, which stays', async () =>
  {
    const folderPath = join(testFolderPath, 'folder');

    await mkdir(folderPath);

    await expect(deleteLeftoverFile(folderPath)).resolves.toBeUndefined();
    expect(await isPathPresent(folderPath)).toBe(true);
  });
});
