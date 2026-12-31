import type { PathLike } from 'node:fs';
import type * as FileSystem from 'node:fs/promises';

import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as UnpackModule from '@rattlebell/archive/unpack';
import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import { buildFixtureEntryBlocks, buildRawGzipTarball } from '@rattlebell/archive/archive.fixtures';
import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { unpackArchive } from '@rattlebell/archive/unpack';
import { capabilityReadingSchema } from '@rattlebell/contract/capabilities';
import { packageNameSchema } from '@rattlebell/contract/names';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import type { KnownProof } from '../resolve/known-proof.ts';
import type { CapabilityReadingKey, ProjectWorkFolder, StoredEntry } from './store.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { findWritableEntryPaths, loadPermissionBits } from '../testing/permission-bits.ts';
import { buildSpecCrateAnswer, specAcceptedAnswer } from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createPackageStore, fromPackageFolderPath, fromVersionFolderName, STORE_FOLDER_NAME } from './store.ts';

vi.mock('@rattlebell/archive/unpack');

// Every call stays real; a spec may give rename the rules of another file system, or make rm fail.
vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return { ...actual, rename: vi.fn(actual.rename), rm: vi.fn(actual.rm) };
});

const actualFileSystem = await vi.importActual<typeof FileSystem>('node:fs/promises');
const actualUnpackModule = await vi.importActual<typeof UnpackModule>('@rattlebell/archive/unpack');

type TestArchive = {
  integrity: string;
  files: Record<string, string>;
  refusedEntryPath: string | null;
};

const goodIntegrity = integritySchema.parse(`sha256-${'A'.repeat(43)}=`);
const otherIntegrity = integritySchema.parse(`sha256-${'B'.repeat(43)}=`);
// 43 A are 256 zero bits, and 43 B the six bits 000001 over and over.
const goodHexDigest = '0'.repeat(64);
const otherHexDigest = `${'041'.repeat(21)}0`;
const filePathName = packageNameSchema.parse('file_path');
const jsonName = packageNameSchema.parse('json');
const firstVersion = versionSchema.parse('1.0.0');

const buildTestArchive = (archive: TestArchive): Readable =>
{
  return Readable.from([Buffer.from(JSON.stringify(archive), 'utf8')]);
};

// Spools the archive and writes every file first, and only then answers a failure, as the real unpack leaves both to its
// caller, so each failure case proves the store removes partly written content.
const fakeUnpackArchive = async (params: {
  stream: Readable;
  archiveFilePath: string;
  targetFolderPath: string;
  expectedIntegrity: Integrity;
}): Promise<BellResult<null>> =>
{
  const archiveText = await text(params.stream);
  await writeFile(params.archiveFilePath, archiveText);
  // The fake reads only archives this spec wrote with buildTestArchive.
  const archive = JSON.parse(archiveText) as TestArchive;

  await writeFolderFiles(params.targetFolderPath, archive.files);

  if (archive.refusedEntryPath !== null)
  {
    return {
      success: false,
      error: {
        code: 'archive-entry-refused',
        message: `The archive holds the refused entry ${archive.refusedEntryPath}.`,
        fix: 'Publish the package again without that entry.',
      },
    };
  }

  if (archive.integrity !== params.expectedIntegrity)
  {
    return {
      success: false,
      error: {
        code: 'integrity-mismatch',
        message: `The archive has the integrity ${archive.integrity}.`,
        fix: 'Download the archive again.',
      },
    };
  }

  return { success: true, value: null };
};

const goodArchive: TestArchive = {
  integrity: goodIntegrity,
  files: { 'rattle.toml': 'name = "file_path"', 'src/lib.rt': 'pub fn join() {}' },
  refusedEntryPath: null,
};

// APFS refuses to rename a folder its owner cannot write, also within one parent folder; Linux asks for that
// right only when the parent changes. The mode bits decide, so the rule holds for root too.
const renameAsApfs = async (oldPath: PathLike, newPath: PathLike): Promise<void> =>
{
  const stats = await lstat(oldPath);

  if (stats.isDirectory() && (stats.mode & 0o200) === 0)
  {
    throw Object.assign(new Error('EACCES: permission denied, rename'), { code: 'EACCES' });
  }

  return actualFileSystem.rename(oldPath, newPath);
};

const rmRefusal = Object.assign(new Error('EACCES: permission denied, rm'), { code: 'EACCES' });

let testFolderPath = '';

beforeEach(async () =>
{
  testFolderPath = await createTemporaryFolder();
  vi.mocked(unpackArchive).mockReset();
  vi.mocked(unpackArchive).mockImplementation(fakeUnpackArchive);
  vi.mocked(rename).mockReset();
  vi.mocked(rm).mockReset();
});

const loadTreeEntryPaths = async (folderPath: string): Promise<string[]> =>
{
  const names = await readdir(folderPath, { recursive: true });

  return names.map((name) => join(folderPath, name));
};

const findUnpackLeftovers = async (folderPath: string): Promise<string[]> =>
{
  const names = await readdir(folderPath);

  return names.filter((name) => name.startsWith('.unpack-'));
};

describe('createPackageStore', () =>
{
  it('gives distinct folders to two versions, two names, two versions differing only in case, and two integrities', () =>
  {
    const store = createPackageStore(testFolderPath);
    const folderPaths = [
      store.getPackageFolderPath({ name: filePathName, version: firstVersion, integrity: goodIntegrity }),
      store.getPackageFolderPath({
        name: filePathName,
        version: versionSchema.parse('2.0.0'),
        integrity: goodIntegrity,
      }),
      store.getPackageFolderPath({ name: jsonName, version: firstVersion, integrity: goodIntegrity }),
      store.getPackageFolderPath({
        name: filePathName,
        version: versionSchema.parse('1.0.0-Alpha'),
        integrity: goodIntegrity,
      }),
      store.getPackageFolderPath({
        name: filePathName,
        version: versionSchema.parse('1.0.0-alpha'),
        integrity: goodIntegrity,
      }),
      store.getPackageFolderPath({ name: filePathName, version: firstVersion, integrity: otherIntegrity }),
    ];

    expect(new Set(folderPaths.map((folderPath) => folderPath.toLowerCase())).size).toBe(folderPaths.length);
    expect(folderPaths[0]).toBe(join(testFolderPath, 'file_path', `1.0.0+${goodHexDigest}`));
    expect(folderPaths[3]).toBe(join(testFolderPath, 'file_path', `1.0.0-!alpha+${goodHexDigest}`));
    expect(folderPaths[5]).toBe(join(testFolderPath, 'file_path', `1.0.0+${otherHexDigest}`));
  });

  it('keeps the archive of another integrity of a version apart, and takes neither for the other', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await store.add({
      name: filePathName,
      version: firstVersion,
      archive: buildTestArchive({ ...goodArchive, files: { 'origin.txt': 'registry' } }),
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });

    expect(await store.has({ name: filePathName, version: firstVersion, integrity: goodIntegrity })).toBe(true);
    expect(await store.has({ name: filePathName, version: firstVersion, integrity: otherIntegrity })).toBe(false);

    const outcome = await store.add({
      name: filePathName,
      version: firstVersion,
      archive: buildTestArchive({
        integrity: otherIntegrity,
        files: { 'origin.txt': 'stage' },
        refusedEntryPath: null,
      }),
      expectedIntegrity: otherIntegrity,
      canBePrivate: false,
    });

    const goodFolderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });
    const otherFolderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: otherIntegrity,
    });

    expect(outcome).toEqual({ success: true, value: { folderPath: otherFolderPath } });
    expect(vi.mocked(unpackArchive)).toHaveBeenCalledTimes(2);
    expect(await readFile(join(goodFolderPath, 'origin.txt'), 'utf8')).toBe('registry');
    expect(await readFile(join(otherFolderPath, 'origin.txt'), 'utf8')).toBe('stage');
  });

  it('adds two versions differing only in case as two folders', async () =>
  {
    const store = createPackageStore(testFolderPath);
    const upperVersion = versionSchema.parse('1.0.0-Alpha');
    const lowerVersion = versionSchema.parse('1.0.0-alpha');

    await store.add({
      name: filePathName,
      version: upperVersion,
      archive: buildTestArchive({ ...goodArchive, files: { 'case.txt': 'upper' } }),
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });
    await store.add({
      name: filePathName,
      version: lowerVersion,
      archive: buildTestArchive({ ...goodArchive, files: { 'case.txt': 'lower' } }),
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });

    const upperFolderPath = store.getPackageFolderPath({
      name: filePathName,
      version: upperVersion,
      integrity: goodIntegrity,
    });
    const lowerFolderPath = store.getPackageFolderPath({
      name: filePathName,
      version: lowerVersion,
      integrity: goodIntegrity,
    });

    expect(await readFile(join(upperFolderPath, 'case.txt'), 'utf8')).toBe('upper');
    expect(await readFile(join(lowerFolderPath, 'case.txt'), 'utf8')).toBe('lower');
  });

  it('adds a version whose files are then present and read-only, folders included', async () =>
  {
    const store = createPackageStore(testFolderPath);

    const outcome = await store.add({
      name: filePathName,
      version: firstVersion,
      archive: buildTestArchive(goodArchive),
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });

    const folderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await store.has({ name: filePathName, version: firstVersion, integrity: goodIntegrity })).toBe(true);
    expect(await readFile(join(folderPath, 'src', 'lib.rt'), 'utf8')).toBe('pub fn join() {}');

    const entryPaths = [folderPath, ...await loadTreeEntryPaths(folderPath)];

    expect(entryPaths).toHaveLength(4);
    expect(await findWritableEntryPaths(entryPaths)).toEqual([]);
    expect(await findUnpackLeftovers(join(testFolderPath, 'file_path'))).toEqual([]);
  });

  it('renames the unpack folder while it is writable, as APFS demands, and then takes its write rights', async () =>
  {
    vi.mocked(rename).mockImplementation(renameAsApfs);
    const store = createPackageStore(testFolderPath);

    const outcome = await store.add({
      name: filePathName,
      version: firstVersion,
      archive: buildTestArchive(goodArchive),
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });

    const folderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(vi.mocked(rename)).toHaveBeenCalledTimes(1);

    const entryPaths = [folderPath, ...await loadTreeEntryPaths(folderPath)];

    expect(entryPaths).toHaveLength(4);
    expect(await findWritableEntryPaths(entryPaths)).toEqual([]);
    expect(await findUnpackLeftovers(join(testFolderPath, 'file_path'))).toEqual([]);
  });

  it.each<{ failure: string; archive: TestArchive; code: string; }>([
    {
      failure: 'an integrity mismatch',
      archive: { ...goodArchive, integrity: otherIntegrity },
      code: 'integrity-mismatch',
    },
    {
      failure: 'a refused entry',
      archive: { ...goodArchive, refusedEntryPath: '../escape.txt' },
      code: 'archive-entry-refused',
    },
  ])('leaves no folder after $failure', async (example) =>
  {
    const store = createPackageStore(testFolderPath);

    const outcome = await store.add({
      name: filePathName,
      version: firstVersion,
      archive: buildTestArchive(example.archive),
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });

    expect(getSpecError(outcome).code).toBe(example.code);
    expect(await store.has({ name: filePathName, version: firstVersion, integrity: goodIntegrity })).toBe(false);
    expect(await readdir(join(testFolderPath, 'file_path'))).toEqual([]);
  });

  it('refuses a package with an equals sign in a path through the real unpack, and leaves no folder', async () =>
  {
    vi.mocked(unpackArchive).mockImplementation(actualUnpackModule.unpackArchive);
    const store = createPackageStore(testFolderPath);
    const bytes = buildRawGzipTarball({
      blocks: buildFixtureEntryBlocks({ path: 'specs/a=b.antt', type: 'File', mode: 0o644, body: 'theorem' }),
    });
    const integrity = computeIntegrity(bytes);

    const outcome = await store.add({
      name: filePathName,
      version: firstVersion,
      archive: Readable.from([bytes]),
      expectedIntegrity: integrity,
      canBePrivate: false,
    });
    const error = getSpecError(outcome);

    expect(error.code).toBe('archive-entry-refused');
    expect(error.message).toContain('"specs/a=b.antt" is refused: the path holds an equals sign');
    expect(await store.has({ name: filePathName, version: firstVersion, integrity: integrity })).toBe(false);
    expect(await readdir(join(testFolderPath, 'file_path'))).toEqual([]);
  });

  it('answers a present version unchanged without unpacking and destroys the archive', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await store.add({
      name: filePathName,
      version: firstVersion,
      archive: buildTestArchive(goodArchive),
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });

    const secondArchive = buildTestArchive({ ...goodArchive, files: { 'other.txt': 'other' } });
    const outcome = await store.add({
      name: filePathName,
      version: firstVersion,
      archive: secondArchive,
      expectedIntegrity: goodIntegrity,
      canBePrivate: false,
    });

    const folderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(vi.mocked(unpackArchive)).toHaveBeenCalledTimes(1);
    expect(secondArchive.destroyed).toBe(true);
    expect((await readdir(folderPath)).toSorted()).toEqual(['rattle.toml', 'src']);
  });

  it('answers the one folder to two concurrent adds of one version', async () =>
  {
    const store = createPackageStore(testFolderPath);
    const folderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });

    const outcomes = await Promise.all([
      store.add({
        name: filePathName,
        version: firstVersion,
        archive: buildTestArchive(goodArchive),
        expectedIntegrity: goodIntegrity,
        canBePrivate: false,
      }),
      store.add({
        name: filePathName,
        version: firstVersion,
        archive: buildTestArchive(goodArchive),
        expectedIntegrity: goodIntegrity,
        canBePrivate: false,
      }),
    ]);

    expect(outcomes).toEqual([
      { success: true, value: { folderPath: folderPath } },
      { success: true, value: { folderPath: folderPath } },
    ]);
    expect(vi.mocked(unpackArchive)).toHaveBeenCalledTimes(2);
    expect(await readdir(join(testFolderPath, 'file_path'))).toEqual([`1.0.0+${goodHexDigest}`]);
  });
});

const recordNamePattern = expect.stringMatching(/^[0-9a-f]{64}$/u) as unknown;

const createProjectFolder = async (folderName: string): Promise<string> =>
{
  const folderPath = join(testFolderPath, folderName);

  await mkdir(folderPath);

  return folderPath;
};

const addGoodVersion = async (store: ReturnType<typeof createPackageStore>, version: string): Promise<void> =>
{
  const outcome = await store.add({
    name: filePathName,
    version: versionSchema.parse(version),
    archive: buildTestArchive(goodArchive),
    expectedIntegrity: goodIntegrity,
    canBePrivate: false,
  });

  expect(outcome.success).toBe(true);
};

describe.skipIf(process.platform === 'win32')('the folder of the store', () =>
{
  beforeEach(async () =>
  {
    await actualFileSystem.chmod(testFolderPath, 0o755);
  });

  it('stays open for a public package, and closes itself for one that may be private', async () =>
  {
    const store = createPackageStore(testFolderPath);
    await addGoodVersion(store, '1.0.0');

    expect(await loadPermissionBits(testFolderPath)).toBe(0o755);

    getSpecValue(
      await store.add({
        name: jsonName,
        version: firstVersion,
        archive: buildTestArchive(goodArchive),
        expectedIntegrity: goodIntegrity,
        canBePrivate: true,
      }),
    );

    expect(await loadPermissionBits(testFolderPath)).toBe(0o700);
  });

  it('takes no package that may be private where it cannot close itself, and frees its stream', async () =>
  {
    const filePath = join(testFolderPath, 'file');
    const archive = buildTestArchive(goodArchive);
    await writeFile(filePath, '');

    const added = await createPackageStore(filePath).add({
      name: jsonName,
      version: firstVersion,
      archive: archive,
      expectedIntegrity: goodIntegrity,
      canBePrivate: true,
    });

    expect(getSpecError(added).code).toBe('file-system-failed');
    expect(archive.destroyed).toBe(true);
    expect(unpackArchive).not.toHaveBeenCalled();
  });
});

describe('restorePackage', () =>
{
  const key = { name: filePathName, version: firstVersion, integrity: goodIntegrity };

  const setUpRepair = async () =>
  {
    const store = createPackageStore(testFolderPath);
    const checked = createPackageStore(join(testFolderPath, '.temporary'));
    await addGoodVersion(checked, key.version);
    const target = store.getPackageFolderPath(key);
    const source = checked.getPackageFolderPath(key);
    await writeFolderFiles(target, { 'old.md': 'changed content' });
    await actualFileSystem.chmod(target, 0o555);

    return { store: store, target: target, source: source };
  };

  it('moves whole folders even where a rename needs a writable folder', async () =>
  {
    const { store, target, source } = await setUpRepair();
    vi.mocked(rename).mockImplementation(renameAsApfs);

    getSpecValue(await store.restorePackage({ key: key, checkedFolderPath: source, canBePrivate: false }));

    expect(await readFile(join(target, 'src/lib.rt'), 'utf8')).toBe('pub fn join() {}');
    expect((await lstat(target)).mode & 0o222).toBe(0);
    expect(await readdir(dirname(target))).toEqual([basename(target)]);
  });

  it.each(['first', 'second'])('preserves the prior tree and mode if the %s move fails', async (step) =>
  {
    const { store, target, source } = await setUpRepair();
    const mode = (await lstat(target)).mode;
    vi.mocked(rename).mockImplementation(async (from, to) =>
    {
      if (from === (step === 'first' ? target : source))
      {
        throw Object.assign(new Error('rename failed'), { code: 'EACCES' });
      }

      await renameAsApfs(from, to);
    });

    const restored = await store.restorePackage({ key: key, checkedFolderPath: source, canBePrivate: false });

    expect(getSpecError(restored).code).toBe('file-system-failed');
    expect(await readFile(join(target, 'old.md'), 'utf8')).toBe('changed content');
    expect((await lstat(target)).mode).toBe(mode);
    expect(await readdir(dirname(target))).toEqual([basename(target)]);
  });

  it.skipIf(process.platform === 'win32')('closes the store for a package that may be private', async () =>
  {
    const { store, target, source } = await setUpRepair();
    await actualFileSystem.chmod(testFolderPath, 0o755);

    getSpecValue(await store.restorePackage({ key: key, checkedFolderPath: source, canBePrivate: true }));

    expect(await loadPermissionBits(testFolderPath)).toBe(0o700);
    expect(await readFile(join(target, 'src/lib.rt'), 'utf8')).toBe('pub fn join() {}');
  });

  it('leaves a link at the version folder and what it reaches alone', async () =>
  {
    const { store, target, source } = await setUpRepair();
    const outside = await createTemporaryFolder();
    await writeFile(join(outside, 'saved'), 'original');
    await actualFileSystem.chmod(target, 0o755);
    await rm(target, { recursive: true });
    await symlink(outside, target, 'junction');

    const restored = await store.restorePackage({ key: key, checkedFolderPath: source, canBePrivate: false });

    expect(getSpecError(restored).code).toBe('file-system-failed');
    expect((await lstat(target)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(outside, 'saved'), 'utf8')).toBe('original');
  });
});

describe('the record of linked projects', () =>
{
  it('loads a saved project as present with its realpath, once for two spellings of one folder', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const otherSpellingPath = join(testFolderPath, 'spelling');

    await symlink(projectFolderPath, otherSpellingPath);

    expect(await store.saveLinkedProject(projectFolderPath)).toEqual({ success: true, value: null });
    expect(await store.saveLinkedProject(otherSpellingPath)).toEqual({ success: true, value: null });
    expect(await store.loadLinkedProjects()).toEqual({
      success: true,
      value: [{ kind: 'present', recordName: recordNamePattern, projectFolderPath: await realpath(projectFolderPath) }],
    });
    expect(await readdir(join(testFolderPath, 'store', '.projects'))).toHaveLength(1);
  });

  it('leaves the record of a project saved again untouched', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const projectsFolderPath = join(testFolderPath, 'store', '.projects');

    expect(await store.saveLinkedProject(projectFolderPath)).toEqual({ success: true, value: null });

    const [recordName] = await readdir(projectsFolderPath);
    const recordPath = join(projectsFolderPath, recordName ?? '');
    const inodeBefore = (await lstat(recordPath)).ino;

    expect(await store.saveLinkedProject(projectFolderPath)).toEqual({ success: true, value: null });
    expect((await lstat(recordPath)).ino).toBe(inodeBefore);
    expect(await readdir(projectsFolderPath)).toEqual([recordName]);
  });

  it('loads a project whose folder is gone as gone with the path its record names', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const realProjectFolderPath = await realpath(projectFolderPath);

    await store.saveLinkedProject(projectFolderPath);
    await rm(projectFolderPath, { recursive: true });

    expect(await store.loadLinkedProjects()).toEqual({
      success: true,
      value: [{ kind: 'gone', recordName: recordNamePattern, projectFolderPath: realProjectFolderPath }],
    });
  });

  it('skips a dot name and an entry that is no link', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const projectsFolderPath = join(testFolderPath, 'store', '.projects');

    await store.saveLinkedProject(projectFolderPath);
    await symlink(projectFolderPath, join(projectsFolderPath, `.${'a'.repeat(64)}.temporary`));
    await writeFile(join(projectsFolderPath, 'b'.repeat(64)), 'no link');

    const projects = await store.loadLinkedProjects();

    expect(projects.success ? projects.value.map((project) => project.kind) : projects).toEqual(['present']);
  });

  it('answers an empty list for a store that recorded no project', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));

    expect(await store.loadLinkedProjects()).toEqual({ success: true, value: [] });
  });

  it('deletes the record of a gone project, and counts one already gone as deleted', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');

    await store.saveLinkedProject(projectFolderPath);
    await rm(projectFolderPath, { recursive: true });

    const projects = await store.loadLinkedProjects();
    const goneProject = projects.success ? projects.value[0] : null;

    if (goneProject?.kind !== 'gone')
    {
      throw new Error('the spec expected one gone project');
    }

    expect(await store.deleteLinkedProject(goneProject)).toEqual({ success: true, value: null });
    expect(await store.deleteLinkedProject(goneProject)).toEqual({ success: true, value: null });
    expect(await readdir(join(testFolderPath, 'store', '.projects'))).toEqual([]);
  });
});

describe('the work folders of a project', () =>
{
  const buildFolder: ProjectWorkFolder = { name: 'build', holderText: 'bell build' };
  const proveFolder: ProjectWorkFolder = { name: 'prove', holderText: 'bell prove' };
  const buildDependencyFolder = (packageName: string): ProjectWorkFolder =>
  {
    return {
      name: `dependency-build/${packageNameSchema.parse(packageName)}`,
      holderText: `bell run --package ${packageName}`,
    };
  };

  // A run that ends at once, so the folder it answers is free again.
  const createWorkFolder = async (projectFolderPath: string, workFolder: ProjectWorkFolder): Promise<string> =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const workFolderPath = await store.runInProjectWorkFolder({
      projectFolderPath: projectFolderPath,
      workFolder: workFolder,
      commandText: 'bell build',
      run: (folderPath) => Promise.resolve({ success: true, value: folderPath }),
    });

    return getSpecValue(workFolderPath);
  };

  it('keeps one folder per project and command in the store, for two spellings of one project the same', async () =>
  {
    const projectFolderPath = await createProjectFolder('project');
    const otherSpellingPath = join(testFolderPath, 'spelling');

    await symlink(projectFolderPath, otherSpellingPath);

    const buildFolderPath = await createWorkFolder(projectFolderPath, buildFolder);

    await writeFile(join(buildFolderPath, 'record'), 'of the first run');

    expect(buildFolderPath.startsWith(join(await realpath(testFolderPath), 'store', '.work'))).toBe(true);
    expect(await createWorkFolder(otherSpellingPath, buildFolder)).toBe(buildFolderPath);
    expect(await readdir(buildFolderPath)).toEqual(['record']);
    expect(await createWorkFolder(projectFolderPath, proveFolder)).not.toBe(buildFolderPath);
    expect(await createWorkFolder(await createProjectFolder('other'), buildFolder)).not.toBe(buildFolderPath);
    expect(await readdir(projectFolderPath)).toEqual([]);
  });

  it('hands the run a path without links where one leads to the store', async () =>
  {
    const diskFolderPath = join(testFolderPath, 'disk');

    await mkdir(diskFolderPath);
    await symlink(diskFolderPath, join(testFolderPath, 'store'));

    const workFolderPath = await createWorkFolder(await createProjectFolder('project'), buildFolder);

    expect(workFolderPath.startsWith(join(await realpath(diskFolderPath), '.work'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('opens them to the user alone', async () =>
  {
    await createWorkFolder(await createProjectFolder('project'), buildFolder);

    expect(await loadPermissionBits(join(testFolderPath, 'store', '.work'))).toBe(0o700);
  });

  it('refuses a second run in the work folder, and names the process, the claim, and the refused command', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const secondRun = vi.fn(() => Promise.resolve({ success: true as const, value: null }));

    const outcome = await store.runInProjectWorkFolder({
      projectFolderPath: projectFolderPath,
      workFolder: buildFolder,
      commandText: 'bell build',
      run: async (workFolderPath) =>
      {
        const names = await readdir(dirname(workFolderPath));
        const claimFileName = names.find((name) => name !== 'build') ?? '';
        const error = getSpecError(
          await store.runInProjectWorkFolder({
            projectFolderPath: projectFolderPath,
            workFolder: buildFolder,
            commandText: 'bell run --release',
            run: secondRun,
          }),
        );

        expect(error).toEqual({
          code: 'project-busy',
          message: `Another \`bell build\` works on this project, the process ${process.pid}.`,
          fix:
            `Wait until it has ended, then run \`bell run --release\` again. If no such run exists any more, delete ${
              join(dirname(workFolderPath), claimFileName)
            }, then run it again.`,
        });
        expect(await readdir(dirname(workFolderPath))).toEqual(names);

        return { success: true, value: null };
      },
    });

    expect(outcome).toEqual({ success: true, value: null });
    expect(secondRun).not.toHaveBeenCalled();
  });

  it('names no process for a run in another container', async () =>
  {
    const workFolderPath = await createWorkFolder(await createProjectFolder('project'), proveFolder);

    await writeFile(join(dirname(workFolderPath), `prove.claim-${'f'.repeat(12)}-1234-1-aaaaaa`), '');

    const store = createPackageStore(join(testFolderPath, 'store'));
    const outcome = await store.runInProjectWorkFolder({
      projectFolderPath: join(testFolderPath, 'project'),
      workFolder: proveFolder,
      commandText: 'bell prove',
      run: () => Promise.resolve({ success: true, value: null }),
    });

    expect(getSpecError(outcome).message).toBe(
      'Another `bell prove` works on this project, on another host or in another container.',
    );
  });

  it('keeps a folder below another one, claims it apart from the one beside it, and names its holder', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const runInDependencyFolder = <T>(
      packageName: string,
      run: (workFolderPath: string) => Promise<BellResult<T>>,
    ): Promise<BellResult<T>> =>
    {
      return store.runInProjectWorkFolder({
        projectFolderPath: projectFolderPath,
        workFolder: buildDependencyFolder(packageName),
        commandText: 'bell run serve',
        run: run,
      });
    };

    const workFolderPath = getSpecValue(
      await runInDependencyFolder('http', async (folderPath) =>
      {
        const refused = await runInDependencyFolder('http', () => Promise.resolve({ success: true, value: null }));
        const beside = await runInDependencyFolder('http_2', () => Promise.resolve({ success: true, value: null }));

        expect(getSpecError(refused).message).toBe(
          `Another \`bell run --package http\` works on this project, the process ${process.pid}.`,
        );
        expect(beside).toEqual({ success: true, value: null });

        return { success: true, value: folderPath };
      }),
    );
    const workFoldersPath = join(await realpath(testFolderPath), 'store', '.work');
    const [recordName] = await readdir(workFoldersPath);

    expect(workFolderPath).toBe(join(workFoldersPath, recordName ?? '', 'dependency-build', 'http'));
    expect(await readdir(dirname(workFolderPath))).toEqual(['http', 'http_2']);
  });

  it('runs two commands of one project side by side', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');

    const outcome = await store.runInProjectWorkFolder({
      projectFolderPath: projectFolderPath,
      workFolder: buildFolder,
      commandText: 'bell build',
      run: () =>
      {
        return store.runInProjectWorkFolder({
          projectFolderPath: projectFolderPath,
          workFolder: proveFolder,
          commandText: 'bell prove',
          run: () => Promise.resolve({ success: true, value: 'proved beside the build' }),
        });
      },
    });

    expect(outcome).toEqual({ success: true, value: 'proved beside the build' });
  });

  it('frees the folder after an error and after a throw', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const failure = { code: 'build-failed', message: 'The run failed.', fix: 'Mend the run.' } as const;

    expect(
      await store.runInProjectWorkFolder({
        projectFolderPath: projectFolderPath,
        workFolder: buildFolder,
        commandText: 'bell build',
        run: () => Promise.resolve({ success: false, error: failure }),
      }),
    ).toEqual({ success: false, error: failure });
    await expect(
      store.runInProjectWorkFolder({
        projectFolderPath: projectFolderPath,
        workFolder: buildFolder,
        commandText: 'bell build',
        run: () => Promise.reject(new Error('a bug')),
      }),
    ).rejects.toThrow('a bug');

    const workFolderPath = await createWorkFolder(projectFolderPath, buildFolder);

    expect(await readdir(dirname(workFolderPath))).toEqual(['build']);
  });

  it('records the project, and goes with the record once the project is gone', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const keptWorkFolderPath = await createWorkFolder(await createProjectFolder('kept'), buildFolder);

    await writeFile(join(await createWorkFolder(projectFolderPath, proveFolder), 'record'), 'of a run');
    await writeFile(
      join(await createWorkFolder(projectFolderPath, buildDependencyFolder('http')), 'record'),
      'of a run',
    );
    await rm(projectFolderPath, { recursive: true });

    const goneProject = getSpecValue(await store.loadLinkedProjects()).find((project) => project.kind === 'gone');

    if (goneProject === undefined)
    {
      throw new Error('the spec expected a gone project');
    }

    expect(await store.deleteLinkedProject(goneProject)).toEqual({ success: true, value: null });
    expect(await readdir(join(testFolderPath, 'store', '.work'))).toEqual([basename(dirname(keptWorkFolderPath))]);
    expect(getSpecValue(await store.loadLinkedProjects())).toMatchObject([{ kind: 'present' }]);
  });
});

describe('the known proof of a project', () =>
{
  const checkedProof: KnownProof = {
    proofInputDigest: goodIntegrity,
    provedBy: 'bell check',
    packages: [buildSpecCrateAnswer('app', specAcceptedAnswer)],
  };

  const getKnownProofFilePath = async (): Promise<string> =>
  {
    const [recordName] = await readdir(join(testFolderPath, 'store', '.work'));

    return join(testFolderPath, 'store', '.work', recordName ?? '', 'known-proof.json');
  };

  it('loads the one saved last, for two spellings of one project the same', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');
    const otherSpellingPath = join(testFolderPath, 'spelling');
    const laterProof: KnownProof = { ...checkedProof, proofInputDigest: otherIntegrity, provedBy: 'bell prove' };

    await symlink(projectFolderPath, otherSpellingPath);

    expect(await store.saveKnownProof(projectFolderPath, checkedProof)).toEqual({ success: true, value: null });
    expect(await store.loadKnownProof(otherSpellingPath)).toEqual(checkedProof);
    expect(await store.saveKnownProof(otherSpellingPath, laterProof)).toEqual({ success: true, value: null });
    expect(await store.loadKnownProof(projectFolderPath)).toEqual(laterProof);
    expect(await readdir(dirname(await getKnownProofFilePath()))).toEqual(['known-proof.json']);
  });

  it.skipIf(process.platform === 'win32')('stands in a folder of the user alone', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));

    getSpecValue(await store.saveKnownProof(await createProjectFolder('project'), checkedProof));

    expect(await loadPermissionBits(join(testFolderPath, 'store', '.work'))).toBe(0o700);
  });

  it.each([
    { title: 'no JSON', content: '{ "provedBy": ' },
    { title: 'JSON of another form', content: '{ "provedBy": "bell build" }' },
  ])('reads a file that holds $title as none, and the next save replaces it', async (testCase) =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');

    getSpecValue(await store.saveKnownProof(projectFolderPath, checkedProof));
    await writeFile(await getKnownProofFilePath(), testCase.content);

    expect(await store.loadKnownProof(projectFolderPath)).toBeNull();

    getSpecValue(await store.saveKnownProof(projectFolderPath, checkedProof));

    expect(await store.loadKnownProof(projectFolderPath)).toEqual(checkedProof);
  });

  it('reads an unreadable file as none, and answers an error where it cannot replace it', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');

    getSpecValue(await store.saveKnownProof(projectFolderPath, checkedProof));

    const filePath = await getKnownProofFilePath();
    await rm(filePath);
    await mkdir(filePath);

    expect(await store.loadKnownProof(projectFolderPath)).toBeNull();
    expect(getSpecError(await store.saveKnownProof(projectFolderPath, checkedProof)).code).toBe('file-system-failed');
  });

  it('knows none of a project never recorded or not there, and creates nothing for the question', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));

    expect(await store.loadKnownProof(await createProjectFolder('project'))).toBeNull();
    expect(await store.loadKnownProof(join(testFolderPath, 'missing'))).toBeNull();
    expect(await readdir(testFolderPath)).toEqual(['project']);
  });

  it('records the project, and goes with the record once the project is gone', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const projectFolderPath = await createProjectFolder('project');

    getSpecValue(await store.saveKnownProof(projectFolderPath, checkedProof));
    await rm(projectFolderPath, { recursive: true });

    const [goneProject] = getSpecValue(await store.loadLinkedProjects());

    if (goneProject?.kind !== 'gone')
    {
      throw new Error('the spec expected one gone project');
    }

    expect(await store.deleteLinkedProject(goneProject)).toEqual({ success: true, value: null });
    expect(await readdir(join(testFolderPath, 'store', '.work'))).toEqual([]);
  });
});

describe('the listing of stored entries', () =>
{
  it('lists versions and remains and skips everything else', async () =>
  {
    const store = createPackageStore(testFolderPath);
    const remainsFolderName = '.prune-0f8fad5b-d9cb-469f-a165-70867728950e';

    await store.saveLinkedProject(await createProjectFolder('project'));
    await mkdir(join(testFolderPath, 'file_path', `1.0.0-!alpha+${goodHexDigest}`), { recursive: true });
    await mkdir(join(testFolderPath, 'file_path', `1.0.0-Alpha+${goodHexDigest}`));
    await mkdir(join(testFolderPath, 'file_path', '1.0.0+0000'));
    await mkdir(join(testFolderPath, 'file_path', '.unpack-a1b2c3'));
    await mkdir(join(testFolderPath, 'file_path', remainsFolderName));
    await writeFile(join(testFolderPath, 'file_path', '2.0.0'), 'a file');
    await mkdir(join(testFolderPath, 'json', '2.0.0'), { recursive: true });
    await writeFile(join(testFolderPath, '.DS_Store'), 'finder');
    await mkdir(join(testFolderPath, 'Not-A-Name', '1.0.0'), { recursive: true });

    const entries = await store.loadStoredEntries();
    const realTestFolderPath = await realpath(testFolderPath);

    // The listing follows the order of readdir, which no file system fixes.
    const sortedEntries = entries.success
      ? entries.value.toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
      : entries;

    expect(sortedEntries).toEqual([
      { kind: 'remains', name: filePathName, folderName: remainsFolderName },
      {
        kind: 'version',
        name: filePathName,
        version: '1.0.0-Alpha',
        integrity: goodIntegrity,
        realFolderPath: join(realTestFolderPath, 'file_path', `1.0.0-!alpha+${goodHexDigest}`),
      },
      // A folder of the layout before the integrity named the folder.
      {
        kind: 'version',
        name: jsonName,
        version: '2.0.0',
        integrity: null,
        realFolderPath: join(realTestFolderPath, 'json', '2.0.0'),
      },
    ]);
  });

  it('answers an empty list for a store that was never created', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'missing'));

    expect(await store.loadStoredEntries()).toEqual({ success: true, value: [] });
  });
});

describe('measureStoredEntry', () =>
{
  it('counts the bytes of the files of a version', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await addGoodVersion(store, '1.0.0');

    const bytes = await store.measureStoredEntry({
      kind: 'version',
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
      realFolderPath: '',
    });
    const expectedBytes = Object.values(goodArchive.files).reduce((total, content) => total + content.length, 0);

    expect(bytes).toEqual({ success: true, value: expectedBytes });
  });
});

describe('the capability readings of a version', () =>
{
  const key: CapabilityReadingKey = {
    name: filePathName,
    version: versionSchema.parse('1.0.0-Alpha'),
    integrity: goodIntegrity,
    sourcesText: 'file_path and what stands below it',
  };
  const reading = capabilityReadingSchema.parse({
    uses: [{
      capability: 'any-io',
      functions: [{ path: 'file_path::open', place: { path: 'src/lib.rt', line: 3, column: 1 } }],
    }],
    isComplete: true,
  });
  const laterReading: CapabilityReading = { uses: [], isComplete: false };

  it('drops the capability readings of a replaced version alone', async () =>
  {
    const store = createPackageStore(testFolderPath);
    const checked = createPackageStore(join(testFolderPath, '.temporary'));
    await addGoodVersion(store, key.version);
    await addGoodVersion(checked, key.version);
    getSpecValue(await store.saveCapabilityReading(key, reading));
    getSpecValue(await store.saveCapabilityReading({ ...key, version: firstVersion }, laterReading));

    getSpecValue(
      await store.restorePackage({
        key: key,
        checkedFolderPath: checked.getPackageFolderPath(key),
        canBePrivate: false,
      }),
    );

    expect(await store.loadCapabilityReading(key)).toBeNull();
    expect(await store.loadCapabilityReading({ ...key, version: firstVersion })).toEqual(laterReading);
  });

  const entry: StoredEntry = {
    kind: 'version',
    name: key.name,
    version: key.version,
    integrity: key.integrity,
    realFolderPath: '',
  };

  const getReadingFilePath = (): string =>
  {
    return join(
      testFolderPath,
      '.capabilities',
      'file_path',
      `1.0.0-!alpha+${goodHexDigest}`,
      `${createHash('sha256').update(key.sourcesText).digest('hex')}.json`,
    );
  };

  it('loads the one saved last for the sources, and none for other sources or another integrity', async () =>
  {
    const store = createPackageStore(testFolderPath);

    expect(await store.loadCapabilityReading(key)).toBeNull();
    expect(await store.saveCapabilityReading(key, laterReading)).toEqual({ success: true, value: null });
    expect(await store.saveCapabilityReading(key, reading)).toEqual({ success: true, value: null });
    expect(await store.loadCapabilityReading(key)).toEqual(reading);
    expect(JSON.parse(await readFile(getReadingFilePath(), 'utf8'))).toEqual(reading);
    expect(await store.loadCapabilityReading({ ...key, sourcesText: 'other sources' })).toBeNull();
    expect(await store.loadCapabilityReading({ ...key, integrity: otherIntegrity })).toBeNull();
  });

  it.each([
    { title: 'no JSON', content: '{ "uses": ' },
    { title: 'JSON of another form', content: '{ "uses": [{ "capability": "flight" }] }' },
  ])('reads a file that holds $title as none, and the next save replaces it', async (testCase) =>
  {
    const store = createPackageStore(testFolderPath);

    getSpecValue(await store.saveCapabilityReading(key, reading));
    await writeFile(getReadingFilePath(), testCase.content);

    expect(await store.loadCapabilityReading(key)).toBeNull();

    getSpecValue(await store.saveCapabilityReading(key, reading));

    expect(await store.loadCapabilityReading(key)).toEqual(reading);
  });

  it('answers an error where it cannot keep one', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await writeFile(join(testFolderPath, '.capabilities'), 'a file');

    expect(getSpecError(await store.saveCapabilityReading(key, reading)).code).toBe('file-system-failed');
  });

  it('go with their version, are no entry of the store, and count for no entry', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await addGoodVersion(store, '1.0.0-Alpha');
    const bytesBefore = getSpecValue(await store.measureStoredEntry(entry));
    getSpecValue(await store.saveCapabilityReading(key, reading));
    getSpecValue(await store.saveCapabilityReading({ ...key, version: firstVersion }, reading));

    expect(getSpecValue(await store.measureStoredEntry(entry))).toBe(bytesBefore);
    expect(getSpecValue(await store.loadStoredEntries())).toMatchObject([{ kind: 'version', version: '1.0.0-Alpha' }]);

    getSpecValue(await store.deleteStoredEntry(entry));

    expect(await store.loadCapabilityReading(key)).toBeNull();
    expect(await readdir(join(testFolderPath, '.capabilities', 'file_path'))).toEqual([`1.0.0+${goodHexDigest}`]);
  });

  it('are gone before the version is, so an interrupted delete leaves none behind for good', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await addGoodVersion(store, '1.0.0-Alpha');
    getSpecValue(await store.saveCapabilityReading(key, reading));
    vi.mocked(rm).mockRejectedValueOnce(rmRefusal);

    expect(getSpecError(await store.deleteStoredEntry(entry)).code).toBe('file-system-failed');
    expect(await store.has(key)).toBe(true);

    getSpecValue(await store.deleteStoredEntry(entry));

    expect(await readdir(testFolderPath)).toEqual(['.capabilities', 'CACHEDIR.TAG']);
    expect(await readdir(join(testFolderPath, '.capabilities'))).toEqual([]);
  });
});

describe('deleteStoredEntry', () =>
{
  const firstEntry = {
    kind: 'version',
    name: filePathName,
    version: firstVersion,
    integrity: goodIntegrity,
    realFolderPath: '',
  } as const;

  it('removes the name folder with its last version and keeps it while another version stands', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await addGoodVersion(store, '1.0.0');
    await addGoodVersion(store, '2.0.0');

    expect(await store.deleteStoredEntry(firstEntry)).toEqual({ success: true, value: 'deleted' });
    expect(await readdir(join(testFolderPath, 'file_path'))).toEqual([`2.0.0+${goodHexDigest}`]);

    const secondEntry = { ...firstEntry, version: versionSchema.parse('2.0.0') };

    expect(await store.deleteStoredEntry(secondEntry)).toEqual({ success: true, value: 'deleted' });
    expect(await readdir(testFolderPath)).toEqual(['CACHEDIR.TAG']);
  });

  it('deletes a folder of the layout without an integrity and leaves the archive the store holds beside it', async () =>
  {
    const store = createPackageStore(testFolderPath);
    const earlierFolderPath = join(testFolderPath, 'file_path', '1.0.0');

    await addGoodVersion(store, '1.0.0');
    await mkdir(earlierFolderPath);
    await writeFile(join(earlierFolderPath, 'lib.rt'), 'earlier');

    expect(await store.deleteStoredEntry({ ...firstEntry, integrity: null })).toEqual({
      success: true,
      value: 'deleted',
    });
    expect(await readdir(join(testFolderPath, 'file_path'))).toEqual([`1.0.0+${goodHexDigest}`]);
  });

  it('puts back the original rights of a version a prune could not move', async () =>
  {
    const store = createPackageStore(testFolderPath);
    await addGoodVersion(store, '1.0.0');
    const folderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });
    const mode = (await lstat(folderPath)).mode;
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('rename failed'), { code: 'EACCES' }));

    expect(getSpecError(await store.deleteStoredEntry(firstEntry)).code).toBe('file-system-failed');
    expect((await lstat(folderPath)).mode).toBe(mode);
    expect(await store.deleteStoredEntry(firstEntry)).toEqual({ success: true, value: 'deleted' });
  });

  it('leaves the rights of a different folder in the same place alone when a move fails', async () =>
  {
    const store = createPackageStore(testFolderPath);
    await addGoodVersion(store, '1.0.0');
    const folderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });
    vi.mocked(rename).mockImplementationOnce(async (from) =>
    {
      await actualFileSystem.rename(from, join(testFolderPath, 'moved'));
      await mkdir(folderPath, { mode: 0o700 });
      throw Object.assign(new Error('rename failed'), { code: 'EACCES' });
    });

    expect(getSpecError(await store.deleteStoredEntry(firstEntry)).code).toBe('file-system-failed');
    // The version had no write right. Windows reports no right to execute for a folder.
    expect((await lstat(folderPath)).mode & 0o200).toBe(0o200);
  });

  it('recognises a version another process moved just before the rename', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await addGoodVersion(store, '1.0.0');
    vi.mocked(rename).mockImplementationOnce(async (from, to) =>
    {
      await actualFileSystem.rename(from, join(testFolderPath, 'moved'));
      await actualFileSystem.rename(from, to);
    });

    expect(getSpecValue(await store.deleteStoredEntry(firstEntry))).toBe('gone');
    expect(getSpecValue(await store.measureStoredEntry(firstEntry))).toBeNull();
  });

  it('moves a version off its place before it deletes it, so a failed delete leaves only remains', async () =>
  {
    const store = createPackageStore(testFolderPath);

    await addGoodVersion(store, '1.0.0');
    // The first call is for the readings of the version, which has none.
    vi.mocked(rm).mockResolvedValueOnce(undefined).mockRejectedValueOnce(rmRefusal);

    const outcome = await store.deleteStoredEntry(firstEntry);
    const names = await readdir(join(testFolderPath, 'file_path'));

    expect(outcome).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(await store.has({ name: filePathName, version: firstVersion, integrity: goodIntegrity })).toBe(false);
    expect(names).toEqual([expect.stringMatching(/^\.prune-/u)]);

    const entries = await store.loadStoredEntries();

    expect(entries).toEqual({ success: true, value: [{ kind: 'remains', name: filePathName, folderName: names[0] }] });
    expect(entries.success ? await store.deleteStoredEntry(entries.value[0] ?? firstEntry) : entries).toEqual({
      success: true,
      value: 'deleted',
    });
    expect(await readdir(testFolderPath)).toEqual(['CACHEDIR.TAG']);
  });

  it('refuses a link at the place of a version and leaves it and its target', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const outsideFolderPath = join(testFolderPath, 'outside');
    const linkPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });

    await mkdir(outsideFolderPath);
    await writeFile(join(outsideFolderPath, 'kept.txt'), 'kept');
    await mkdir(dirname(linkPath), { recursive: true });
    await symlink(outsideFolderPath, linkPath);

    expect(await store.measureStoredEntry(firstEntry)).toMatchObject({
      success: false,
      error: { code: 'file-system-failed' },
    });
    expect(await store.deleteStoredEntry(firstEntry)).toMatchObject({
      success: false,
      error: { code: 'file-system-failed' },
    });
    expect(await readlink(linkPath)).toBe(outsideFolderPath);
    expect(await readFile(join(outsideFolderPath, 'kept.txt'), 'utf8')).toBe('kept');
  });
});

describe('fromVersionFolderName', () =>
{
  it.each([
    { folderName: `1.0.0+${goodHexDigest}`, stored: { version: '1.0.0', integrity: goodIntegrity } },
    // 256 one bits.
    { folderName: `1.0.0+${'f'.repeat(64)}`, stored: { version: '1.0.0', integrity: `sha256-${'/'.repeat(42)}8=` } },
    {
      folderName: `1.0.0-!alpha.!r!c1+${goodHexDigest}`,
      stored: { version: '1.0.0-Alpha.RC1', integrity: goodIntegrity },
    },
    // The layout before the integrity named the folder.
    { folderName: '1.0.0', stored: { version: '1.0.0', integrity: null } },
    { folderName: '1.0.0-!alpha.!r!c1', stored: { version: '1.0.0-Alpha.RC1', integrity: null } },
    { folderName: '1.0.0-Alpha', stored: null },
    { folderName: `1.0.0-Alpha+${goodHexDigest}`, stored: null },
    { folderName: 'v1.0.0', stored: null },
    { folderName: '1.0.0-!!alpha', stored: null },
    { folderName: '.unpack-a1b2c3', stored: null },
    { folderName: '1.0.0+', stored: null },
    { folderName: '1.0.0+0000', stored: null },
    { folderName: `1.0.0+${'A'.repeat(64)}`, stored: null },
    { folderName: `1.0.0+${goodHexDigest}+${goodHexDigest}`, stored: null },
    { folderName: `+${goodHexDigest}`, stored: null },
  ])('reads $folderName as $stored', (example) =>
  {
    expect(fromVersionFolderName(example.folderName)).toEqual(example.stored);
  });
});

describe('fromPackageFolderPath', () =>
{
  it('reads the folder getPackageFolderPath gives', () =>
  {
    const store = createPackageStore(join('/home/ada/.rattlebell', STORE_FOLDER_NAME));
    const folderPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: goodIntegrity,
    });

    expect(fromPackageFolderPath(folderPath, filePathName)).toEqual({ version: '1.0.0', integrity: goodIntegrity });
  });

  it.each([
    {
      title: 'the version alone of a folder of the layout before the integrity named it',
      folderPath: '/home/ada/.rattlebell/store/json/1.0.0',
      stored: { version: '1.0.0', integrity: null },
    },
    {
      title: 'null for a version folder of another package',
      folderPath: `/home/ada/.rattlebell/store/file_path/1.0.0+${goodHexDigest}`,
      stored: null,
    },
    {
      title: 'null for a copy of a version folder outside a store',
      folderPath: `/work/vendor/json/1.0.0+${goodHexDigest}`,
      stored: null,
    },
  ])('answers $title', (testCase) =>
  {
    expect(fromPackageFolderPath(testCase.folderPath, 'json')).toEqual(testCase.stored);
  });
});
