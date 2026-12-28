import type * as FileSystem from 'node:fs/promises';

import { link, lstat, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ArchiveFixtureEntry } from '@rattlebell/archive/archive.fixtures';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CompilerStore } from './compiler-store.ts';

import { buildZstdArchive, compilerProofKitFixtureEntries } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specBuildBytes, specLockedRelease, specProofKitBytes } from '../testing/compiler-release.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createCompilerStore, toLockedBuild } from './compiler-store.ts';

// Every call stays real; a spec may refuse a hard link, as a store on another file system does.
vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return { ...actual, link: vi.fn(actual.link) };
});

beforeEach(() =>
{
  vi.mocked(link).mockReset();
});

const lockedBuild = toLockedBuild(specLockedRelease);
const buildFolderName = integrityToHexDigest(specLockedRelease.buildIntegrity);
const releaseFolderName = `${buildFolderName}-${integrityToHexDigest(specLockedRelease.proofKitIntegrity)}`;

const addBuild = async (compilers: CompilerStore): Promise<BellResult<{ folderPath: string; }>> =>
{
  return compilers.addBuild({
    key: lockedBuild,
    archive: Readable.from([specBuildBytes]),
    expectedSizeBytes: specBuildBytes.length,
  });
};

const addProofKit = async (
  compilers: CompilerStore,
  key = specLockedRelease,
  bytes = specProofKitBytes,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  return compilers.addProofKit({ key: key, archive: Readable.from([bytes]), expectedSizeBytes: bytes.length });
};

const listCompilerFolder = async (rootFolderPath: string): Promise<string[]> =>
{
  return (await readdir(join(rootFolderPath, formatCompilerKey(specLockedRelease.compiler)))).toSorted();
};

// Of a file that everybody may start and nobody may write. Windows keeps the write right of a mode alone.
const READ_ONLY_PROGRAM_BITS = process.platform === 'win32' ? 0o444 : 0o555;

// On Windows a link of an archive is a hard link, which reads as a file.
const expectCoreLink = async (folderPath: string): Promise<void> =>
{
  const linkPath = join(folderPath, 'std', 'core.rts');
  const isSymbolicLink = process.platform !== 'win32';

  expect((await lstat(linkPath)).isSymbolicLink()).toBe(isSymbolicLink);
  expect(await readFile(linkPath, 'utf8')).toBe('the object of core');

  if (isSymbolicLink)
  {
    expect(await readlink(linkPath)).toBe('core.rto');
  }
};

const expectWholeRelease = async (folderPath: string): Promise<void> =>
{
  const paths = await readdir(folderPath, { recursive: true });

  expect(paths.map((path) => path.replaceAll(sep, '/')).toSorted()).toEqual([
    'VERSION',
    'prove',
    'prove/linux_logic.hashes',
    'prove/source',
    'prove/source/library',
    'prove/source/library/core',
    'prove/source/library/core/lib.rt',
    'rattle',
    'std',
    'std/core.rto',
    'std/core.rts',
  ]);
  await expectCoreLink(folderPath);
  expect(await readFile(join(folderPath, 'prove', 'linux_logic.hashes'), 'utf8')).toBe('hashes');
};

describe('createCompilerStore', () =>
{
  it('adds a build at the folder of its compiler key and build digest, read-only and with its links', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const folderPath = join(rootFolderPath, formatCompilerKey(specLockedRelease.compiler), buildFolderName);

    expect(await addBuild(compilers)).toEqual({ success: true, value: { folderPath: folderPath } });

    expect(compilers.getFolderPath(lockedBuild)).toBe(folderPath);
    expect(await compilers.has(lockedBuild)).toBe(true);
    expect(await compilers.has(specLockedRelease)).toBe(false);
    await expectCoreLink(folderPath);
    expect(await loadPermissionBits(join(folderPath, 'rattle'))).toBe(READ_ONLY_PROGRAM_BITS);

    // The mode of a folder says nothing on Windows, which takes the write right from files alone.
    if (process.platform !== 'win32')
    {
      expect(await loadPermissionBits(folderPath) & 0o222).toBe(0);
    }
  });

  it('adds a proof kit as a whole release that shares the files of the build and keeps its links and modes', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const folderPath = join(rootFolderPath, formatCompilerKey(specLockedRelease.compiler), releaseFolderName);
    const buildFolderPath = getSpecValue(await addBuild(compilers)).folderPath;

    expect(await addProofKit(compilers)).toEqual({ success: true, value: { folderPath: folderPath } });

    expect(compilers.getFolderPath(specLockedRelease)).toBe(folderPath);
    await expectWholeRelease(folderPath);

    for (const path of ['', 'VERSION', 'rattle', 'std', 'std/core.rto'])
    {
      expect(await loadPermissionBits(join(folderPath, path))).toBe(
        await loadPermissionBits(join(buildFolderPath, path)),
      );
    }

    expect((await stat(join(folderPath, 'rattle'))).ino).toBe((await stat(join(buildFolderPath, 'rattle'))).ino);
    expect(await listCompilerFolder(rootFolderPath)).toEqual([buildFolderName, releaseFolderName]);
  });

  it('copies the files of the build with their modes where the file system refuses a hard link', async () =>
  {
    const compilers = createCompilerStore(await createTemporaryFolder());
    const buildFolderPath = getSpecValue(await addBuild(compilers)).folderPath;
    vi.mocked(link).mockRejectedValue(Object.assign(new Error('refused'), { code: 'EXDEV' }));

    const folderPath = getSpecValue(await addProofKit(compilers)).folderPath;

    await expectWholeRelease(folderPath);
    expect(await loadPermissionBits(join(folderPath, 'rattle'))).toBe(READ_ONLY_PROGRAM_BITS);
    expect((await stat(join(folderPath, 'rattle'))).ino).not.toBe((await stat(join(buildFolderPath, 'rattle'))).ino);
  });

  it('leaves no folder of the release when a file of the build cannot be linked', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    await addBuild(compilers);
    vi.mocked(link).mockRejectedValue(Object.assign(new Error('refused'), { code: 'EIO' }));

    expect(getSpecError(await addProofKit(compilers)).code).toBe('file-system-failed');

    expect(await compilers.has(specLockedRelease)).toBe(false);
    expect(await listCompilerFolder(rootFolderPath)).toEqual([buildFolderName]);
  });

  it('leaves no folder of the release when the build does not stand in the store', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);

    expect(getSpecError(await addProofKit(compilers)).code).toBe('file-system-failed');

    expect(await listCompilerFolder(rootFolderPath)).toEqual([]);
  });

  it('refuses a proof kit of other bytes than its key names, and leaves the build alone', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    await addBuild(compilers);

    const refused = await addProofKit(compilers, specLockedRelease, buildZstdArchive([]));

    expect(getSpecError(refused).code).toBe('integrity-mismatch');
    expect(await listCompilerFolder(rootFolderPath)).toEqual([buildFolderName]);
  });

  it('refuses a proof kit that holds a path of the build, and leaves the build as it stands', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const buildFolderPath = getSpecValue(await addBuild(compilers)).folderPath;
    const compilerEntry: ArchiveFixtureEntry = { path: 'rattle', type: 'File', mode: 0o755, body: 'another compiler' };
    const bytes = buildZstdArchive([...compilerProofKitFixtureEntries, compilerEntry]);
    const key = { ...specLockedRelease, proofKitIntegrity: computeIntegrity(bytes) };

    const refused = await addProofKit(compilers, key, bytes);

    expect(getSpecError(refused).code).toBe('archive-entry-refused');
    expect(await listCompilerFolder(rootFolderPath)).toEqual([buildFolderName]);
    expect(await readFile(join(buildFolderPath, 'rattle'), 'utf8')).toBe('#!/bin/sh\necho rattle\n');
  });

  it('places one whole release for two adds at once', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const placedBuild = { success: true, value: { folderPath: compilers.getFolderPath(lockedBuild) } };
    const placedRelease = { success: true, value: { folderPath: compilers.getFolderPath(specLockedRelease) } };

    expect(await Promise.all([addBuild(compilers), addBuild(compilers)])).toEqual([placedBuild, placedBuild]);
    expect(await Promise.all([addProofKit(compilers), addProofKit(compilers)])).toEqual([placedRelease, placedRelease]);

    await expectWholeRelease(compilers.getFolderPath(specLockedRelease));
    expect(await listCompilerFolder(rootFolderPath)).toEqual([buildFolderName, releaseFolderName]);
  });
});
