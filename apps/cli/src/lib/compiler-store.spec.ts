import type * as FileSystem from 'node:fs/promises';

import { link, lstat, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ArchiveFixtureEntry } from '@rattlebell/archive/archive.fixtures';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CompilerStore, LockedRelease } from './compiler-store.ts';

import {
  buildZstdArchive,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { SPEC_COMPILER_INTEGRITY } from '@rattlebell/contract/listed-toolchains.fixtures';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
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

const BUILD_BYTES = buildZstdArchive(compilerBuildFixtureEntries);
const PROOF_KIT_BYTES = buildZstdArchive(compilerProofKitFixtureEntries);
const RELEASE: LockedRelease = {
  compiler: buildSpecFoundationCompiler(),
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: computeIntegrity(BUILD_BYTES),
  proofKitIntegrity: computeIntegrity(PROOF_KIT_BYTES),
};
const BUILD = toLockedBuild(RELEASE);
const BUILD_FOLDER_NAME = integrityToHexDigest(RELEASE.buildIntegrity);
const RELEASE_FOLDER_NAME = `${BUILD_FOLDER_NAME}-${integrityToHexDigest(RELEASE.proofKitIntegrity)}`;

const addBuild = async (compilers: CompilerStore): Promise<BellResult<{ folderPath: string; }>> =>
{
  return compilers.addBuild({
    key: BUILD,
    archive: Readable.from([BUILD_BYTES]),
    expectedSizeBytes: BUILD_BYTES.length,
  });
};

const addProofKit = async (
  compilers: CompilerStore,
  key = RELEASE,
  bytes = PROOF_KIT_BYTES,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  return compilers.addProofKit({ key: key, archive: Readable.from([bytes]), expectedSizeBytes: bytes.length });
};

const listCompilerFolder = async (rootFolderPath: string): Promise<string[]> =>
{
  return (await readdir(join(rootFolderPath, formatCompilerKey(RELEASE.compiler)))).toSorted();
};

const expectWholeRelease = async (folderPath: string): Promise<void> =>
{
  expect((await readdir(folderPath, { recursive: true })).toSorted()).toEqual([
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
  expect((await lstat(join(folderPath, 'std', 'core.rts'))).isSymbolicLink()).toBe(true);
  expect(await readlink(join(folderPath, 'std', 'core.rts'))).toBe('core.rto');
  expect(await readFile(join(folderPath, 'std', 'core.rts'), 'utf8')).toBe('the object of core');
  expect(await readFile(join(folderPath, 'prove', 'linux_logic.hashes'), 'utf8')).toBe('hashes');
};

describe('createCompilerStore', () =>
{
  it('adds a build at the folder of its compiler key and build digest, read-only and with its links', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const folderPath = join(rootFolderPath, formatCompilerKey(RELEASE.compiler), BUILD_FOLDER_NAME);

    expect(await addBuild(compilers)).toEqual({ success: true, value: { folderPath: folderPath } });

    expect(compilers.getFolderPath(BUILD)).toBe(folderPath);
    expect(await compilers.has(BUILD)).toBe(true);
    expect(await compilers.has(RELEASE)).toBe(false);
    expect(await readlink(join(folderPath, 'std', 'core.rts'))).toBe('core.rto');
    expect(await loadPermissionBits(join(folderPath, 'rattle'))).toBe(0o555);
    expect(await loadPermissionBits(folderPath) & 0o222).toBe(0);
  });

  it('adds a proof kit as a whole release that shares the files of the build and keeps its links and modes', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const folderPath = join(rootFolderPath, formatCompilerKey(RELEASE.compiler), RELEASE_FOLDER_NAME);
    const buildFolderPath = getSpecValue(await addBuild(compilers)).folderPath;

    expect(await addProofKit(compilers)).toEqual({ success: true, value: { folderPath: folderPath } });

    expect(compilers.getFolderPath(RELEASE)).toBe(folderPath);
    await expectWholeRelease(folderPath);

    for (const path of ['', 'VERSION', 'rattle', 'std', 'std/core.rto'])
    {
      expect(await loadPermissionBits(join(folderPath, path))).toBe(
        await loadPermissionBits(join(buildFolderPath, path)),
      );
    }

    expect((await stat(join(folderPath, 'rattle'))).ino).toBe((await stat(join(buildFolderPath, 'rattle'))).ino);
    expect(await listCompilerFolder(rootFolderPath)).toEqual([BUILD_FOLDER_NAME, RELEASE_FOLDER_NAME]);
  });

  it('copies the files of the build with their modes where the file system refuses a hard link', async () =>
  {
    const compilers = createCompilerStore(await createTemporaryFolder());
    const buildFolderPath = getSpecValue(await addBuild(compilers)).folderPath;
    vi.mocked(link).mockRejectedValue(Object.assign(new Error('refused'), { code: 'EXDEV' }));

    const folderPath = getSpecValue(await addProofKit(compilers)).folderPath;

    await expectWholeRelease(folderPath);
    expect(await loadPermissionBits(join(folderPath, 'rattle'))).toBe(0o555);
    expect((await stat(join(folderPath, 'rattle'))).ino).not.toBe((await stat(join(buildFolderPath, 'rattle'))).ino);
  });

  it('leaves no folder of the release when a file of the build cannot be linked', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    await addBuild(compilers);
    vi.mocked(link).mockRejectedValue(Object.assign(new Error('refused'), { code: 'EIO' }));

    expect(getSpecError(await addProofKit(compilers)).code).toBe('file-system-failed');

    expect(await compilers.has(RELEASE)).toBe(false);
    expect(await listCompilerFolder(rootFolderPath)).toEqual([BUILD_FOLDER_NAME]);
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

    const refused = await addProofKit(compilers, RELEASE, buildZstdArchive([]));

    expect(getSpecError(refused).code).toBe('integrity-mismatch');
    expect(await listCompilerFolder(rootFolderPath)).toEqual([BUILD_FOLDER_NAME]);
  });

  it('refuses a proof kit that holds a path of the build, and leaves the build as it stands', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const buildFolderPath = getSpecValue(await addBuild(compilers)).folderPath;
    const compilerEntry: ArchiveFixtureEntry = { path: 'rattle', type: 'File', mode: 0o755, body: 'another compiler' };
    const bytes = buildZstdArchive([...compilerProofKitFixtureEntries, compilerEntry]);

    const refused = await addProofKit(compilers, { ...RELEASE, proofKitIntegrity: computeIntegrity(bytes) }, bytes);

    expect(getSpecError(refused).code).toBe('archive-entry-refused');
    expect(await listCompilerFolder(rootFolderPath)).toEqual([BUILD_FOLDER_NAME]);
    expect(await readFile(join(buildFolderPath, 'rattle'), 'utf8')).toBe('#!/bin/sh\necho rattle\n');
  });

  it('places one whole release for two adds at once', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const compilers = createCompilerStore(rootFolderPath);
    const placedBuild = { success: true, value: { folderPath: compilers.getFolderPath(BUILD) } };
    const placedRelease = { success: true, value: { folderPath: compilers.getFolderPath(RELEASE) } };

    expect(await Promise.all([addBuild(compilers), addBuild(compilers)])).toEqual([placedBuild, placedBuild]);
    expect(await Promise.all([addProofKit(compilers), addProofKit(compilers)])).toEqual([placedRelease, placedRelease]);

    await expectWholeRelease(compilers.getFolderPath(RELEASE));
    expect(await listCompilerFolder(rootFolderPath)).toEqual([BUILD_FOLDER_NAME, RELEASE_FOLDER_NAME]);
  });
});
