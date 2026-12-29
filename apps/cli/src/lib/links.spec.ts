import type * as FileSystem from 'node:fs/promises';

import { lstat, mkdir, readdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PackageName } from '@rattlebell/contract/names';

import { packageNameSchema } from '@rattlebell/contract/names';

import type { CrateLinkChanges } from './links.ts';

import { CRATE_LINKS_FOLDER_PATH } from '../resolve/crate-links.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_INTEGRITY } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadLinkTarget } from './file-system.ts';
import { linkTargetToLinkedFolder, loadCrateLinkTargets, saveCrateLinks } from './links.ts';

// Every call stays real; a spec may make realpath meet an entry gone since the listing.
vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return { ...actual, realpath: vi.fn(actual.realpath) };
});

const actualFileSystem = await vi.importActual<typeof FileSystem>('node:fs/promises');

const filePathName = packageNameSchema.parse('file_path');
const jsonName = packageNameSchema.parse('json');
const tomlName = packageNameSchema.parse('toml');
const yamlName = packageNameSchema.parse('yaml');

let testFolderPath = '';
let projectFolderPath = '';
let cratesFolderPath = '';

beforeEach(async () =>
{
  testFolderPath = await createTemporaryFolder();
  projectFolderPath = join(testFolderPath, 'project');
  cratesFolderPath = join(projectFolderPath, CRATE_LINKS_FOLDER_PATH);
  await mkdir(projectFolderPath);
  vi.mocked(realpath).mockReset();
});

const buildStoreFolderPath = (folderName: string): string =>
{
  return join(testFolderPath, 'store', folderName);
};

const loadCrateLinkTargetsByName = async (): Promise<Record<string, string | null>> =>
{
  const names = await readdir(cratesFolderPath);
  const targets: Record<string, string | null> = {};

  for (const name of names.toSorted())
  {
    targets[name] = getSpecValue(await loadLinkTarget(join(cratesFolderPath, name)));
  }

  return targets;
};

const saveTargets = async (targetFolderPaths: Record<PackageName, string>): Promise<CrateLinkChanges> =>
{
  const outcome = await saveCrateLinks({ projectFolderPath: projectFolderPath, targetFolderPaths: targetFolderPaths });

  return getSpecValue(outcome);
};

describe('saveCrateLinks', () =>
{
  it('creates one link per crate name to its folder', async () =>
  {
    await saveTargets({
      [filePathName]: buildStoreFolderPath('file_path'),
      [jsonName]: buildStoreFolderPath('json'),
    });

    expect(await loadCrateLinkTargetsByName()).toEqual({
      file_path: buildStoreFolderPath('file_path'),
      json: buildStoreFolderPath('json'),
    });
  });

  it('removes the link of a name no longer given and replaces a changed target', async () =>
  {
    await saveTargets({
      [filePathName]: buildStoreFolderPath('file_path-1'),
      [jsonName]: buildStoreFolderPath('json'),
    });
    await saveTargets({ [filePathName]: buildStoreFolderPath('file_path-2') });

    expect(await loadCrateLinkTargetsByName()).toEqual({ file_path: buildStoreFolderPath('file_path-2') });
  });

  it('answers the links it added, replaced, and removed, and names no link it left as it was', async () =>
  {
    const firstChanges = await saveTargets({
      [filePathName]: buildStoreFolderPath('file_path-1'),
      [jsonName]: buildStoreFolderPath('json'),
      [yamlName]: buildStoreFolderPath('yaml'),
    });
    const secondChanges = await saveTargets({
      [filePathName]: buildStoreFolderPath('file_path-2'),
      [jsonName]: buildStoreFolderPath('json'),
      [tomlName]: buildStoreFolderPath('toml'),
    });

    expect(firstChanges).toEqual({ added: ['file_path', 'json', 'yaml'], replaced: [], removed: [] });
    expect(secondChanges).toEqual({ added: ['toml'], replaced: ['file_path'], removed: ['yaml'] });
  });

  it('leaves the links as they are when called twice with the same targets', async () =>
  {
    const targetFolderPaths = { [filePathName]: buildStoreFolderPath('file_path') };

    await saveTargets(targetFolderPaths);

    const firstStats = await lstat(join(cratesFolderPath, 'file_path'));

    await saveTargets(targetFolderPaths);

    const secondStats = await lstat(join(cratesFolderPath, 'file_path'));

    expect(secondStats.ino).toBe(firstStats.ino);
    expect(await loadCrateLinkTargetsByName()).toEqual({ file_path: buildStoreFolderPath('file_path') });
  });

  it('keeps a file beside crates/ in .rattlebell/', async () =>
  {
    const besideFilePath = join(projectFolderPath, '.rattlebell', 'beside.txt');

    await mkdir(join(projectFolderPath, '.rattlebell'));
    await writeFile(besideFilePath, 'kept');

    await saveTargets({ [filePathName]: buildStoreFolderPath('file_path') });

    expect(await readFile(besideFilePath, 'utf8')).toBe('kept');
  });

  it('removes what stands in crates/ and is no link of a crate, and lists none of it as a removed link', async () =>
  {
    await mkdir(cratesFolderPath, { recursive: true });
    await writeFile(join(cratesFolderPath, '.DS_Store'), 'finder');
    await writeFile(join(cratesFolderPath, 'json'), 'a file with the name of a crate');
    await symlink(buildStoreFolderPath('yaml'), join(cratesFolderPath, '.yaml.interrupted'));

    const changes = await saveTargets({ [filePathName]: buildStoreFolderPath('file_path') });

    expect(await readdir(cratesFolderPath)).toEqual(['file_path']);
    expect(changes).toEqual({ added: ['file_path'], replaced: [], removed: [] });
  });

  it('refuses a folder in crates/ with crate-links-blocked and changes nothing', async () =>
  {
    const blockingFolderPath = join(cratesFolderPath, 'json');

    await mkdir(blockingFolderPath, { recursive: true });
    await symlink(buildStoreFolderPath('old'), join(cratesFolderPath, 'stale'));

    const outcome = await saveCrateLinks({
      projectFolderPath: projectFolderPath,
      targetFolderPaths: { [filePathName]: buildStoreFolderPath('file_path') },
    });

    const error = getSpecError(outcome);

    expect(error.code).toBe('crate-links-blocked');
    expect(error.message).toContain(blockingFolderPath);
    expect((await readdir(cratesFolderPath)).toSorted()).toEqual(['json', 'stale']);
  });

  it.each([
    { title: '.rattlebell', linkPath: '.rattlebell', targetPath: '.rattlebell/crates' },
    { title: '.rattlebell/crates', linkPath: '.rattlebell/crates', targetPath: '' },
  ])('refuses a link in the place of $title and deletes nothing behind it', async (testCase) =>
  {
    const outsideFolderPath = await createTemporaryFolder();
    const victimFolderPath = join(outsideFolderPath, testCase.targetPath);
    const linkPath = join(projectFolderPath, testCase.linkPath);

    await mkdir(victimFolderPath, { recursive: true });
    await writeFile(join(victimFolderPath, 'id_ed25519'), 'key\n');
    await mkdir(join(linkPath, '..'), { recursive: true });
    await symlink(outsideFolderPath, linkPath);

    const outcome = await saveCrateLinks({
      projectFolderPath: projectFolderPath,
      targetFolderPaths: { [filePathName]: buildStoreFolderPath('file_path') },
    });

    const error = getSpecError(outcome);

    expect(error.code).toBe('project-folder-linked');
    expect(error.message).toContain(linkPath);
    expect(await readdir(victimFolderPath)).toEqual(['id_ed25519']);
  });

  it('writes a relative target as its absolute path', async () =>
  {
    const relativeTargetFolderPath = relative(process.cwd(), buildStoreFolderPath('file_path'));

    await saveTargets({ [filePathName]: relativeTargetFolderPath });

    expect(await loadCrateLinkTargetsByName()).toEqual({ file_path: resolve(relativeTargetFolderPath) });
  });
});

describe('linkTargetToLinkedFolder', () =>
{
  it.each([
    {
      title: 'a folder of the store with its version and integrity',
      linkTargetPath: `/home/ada/.rattlebell/store/json/1.0.0+${'0'.repeat(64)}`,
      linkedFolder: {
        path: `../../home/ada/.rattlebell/store/json/1.0.0+${'0'.repeat(64)}`,
        stored: { version: '1.0.0', integrity: SPEC_INTEGRITY },
      },
    },
    {
      title: 'the folder of a path dependency with its path alone',
      linkTargetPath: '/work/vendor/json',
      linkedFolder: { path: '../vendor/json', stored: null },
    },
  ])('answers $title', (testCase) =>
  {
    const target = { linkName: 'json', linkTargetPath: testCase.linkTargetPath, realPath: testCase.linkTargetPath };

    expect(linkTargetToLinkedFolder('/work/app', target)).toEqual(testCase.linkedFolder);
  });
});

describe('loadCrateLinkTargets', () =>
{
  const createStoreFolder = async (folderName: string): Promise<string> =>
  {
    const folderPath = buildStoreFolderPath(folderName);

    await mkdir(folderPath, { recursive: true });

    return actualFileSystem.realpath(folderPath);
  };

  it('answers the path each link holds and the realpath of the folder it reaches', async () =>
  {
    const filePathFolderPath = await createStoreFolder('file_path');
    const jsonFolderPath = await createStoreFolder('json');

    await saveTargets({ [filePathName]: filePathFolderPath, [jsonName]: jsonFolderPath });

    const targets = await loadCrateLinkTargets(projectFolderPath);
    const sortedTargets = targets.success
      ? targets.value.toSorted((left, right) => left.realPath.localeCompare(right.realPath))
      : targets;

    expect(sortedTargets).toEqual([
      { linkName: 'file_path', linkTargetPath: filePathFolderPath, realPath: filePathFolderPath },
      { linkName: 'json', linkTargetPath: jsonFolderPath, realPath: jsonFolderPath },
    ]);
  });

  it('answers an empty list for a project without .rattlebell/crates/', async () =>
  {
    expect(await loadCrateLinkTargets(projectFolderPath)).toEqual({ success: true, value: [] });
  });

  it('skips a file and a link that reaches nothing', async () =>
  {
    const jsonFolderPath = await createStoreFolder('json');

    await saveTargets({ [filePathName]: buildStoreFolderPath('missing'), [jsonName]: jsonFolderPath });
    await writeFile(join(cratesFolderPath, 'notes.txt'), 'not a link');

    expect(await loadCrateLinkTargets(projectFolderPath)).toEqual({
      success: true,
      value: [{ linkName: 'json', linkTargetPath: jsonFolderPath, realPath: jsonFolderPath }],
    });
  });

  it('skips a link gone between the listing and its read', async () =>
  {
    const filePathFolderPath = await createStoreFolder('file_path');
    const jsonFolderPath = await createStoreFolder('json');
    const goneLinkPath = join(cratesFolderPath, 'file_path');

    await saveTargets({ [filePathName]: filePathFolderPath, [jsonName]: jsonFolderPath });
    vi.mocked(realpath).mockImplementation(async (path) =>
    {
      if (path === goneLinkPath)
      {
        throw Object.assign(new Error('ENOENT: no such file or directory, realpath'), { code: 'ENOENT' });
      }

      return actualFileSystem.realpath(path);
    });

    expect(await loadCrateLinkTargets(projectFolderPath)).toEqual({
      success: true,
      value: [{ linkName: 'json', linkTargetPath: jsonFolderPath, realPath: jsonFolderPath }],
    });
  });
});
