import type * as FileSystem from 'node:fs/promises';

import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { programNameSchema } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { buildSpecCrate } from '@rattlebell/proof-system/proof-crate.fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { InstalledProjectFiles } from './project-files.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specAppLockfile, specAppManifest, specGeometryManifest } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { saveRattleManifestFile, updateRattleManifest } from './rattle-manifest-file.ts';

// Every call stays real; a spec may make readdir meet a folder gone since the listing of the one that holds it.
vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return { ...actual, readdir: vi.fn(actual.readdir) };
});

const actualFileSystem = await vi.importActual<typeof FileSystem>('node:fs/promises');

beforeEach(() =>
{
  vi.mocked(readdir).mockReset();
});

type SpecProject = {
  // Holds the project and, beside it, the packages.
  folderPath: string;
  projectFolderPath: string;
};

// The project app above the packages of the names.
const buildSpecProject = (spec: SpecProject, packageNames: string[]): ProofProject =>
{
  const packages = packageNames.map((name) =>
  {
    return buildSpecCrate(name, { folderPath: join(spec.folderPath, name) });
  });

  return {
    crates: [
      ...packages,
      buildSpecCrate('app', { folderPath: spec.projectFolderPath, dependencyNames: packageNames }),
    ],
    programs: noPackagePrograms,
  };
};

const createSpecProject = async (): Promise<SpecProject> =>
{
  const folderPath = await createTemporaryFolder();

  await writeFolderFiles(folderPath, {
    'app/src/lib.rt': 'app',
    'geometry/src/lib.rt': 'geometry',
    'geometry/README.md': 'no source',
    'text/src/lib.rt': 'text',
  });

  return { folderPath: folderPath, projectFolderPath: join(folderPath, 'app') };
};

const saveSpecFile = (spec: SpecProject, packageNames: string[]): ReturnType<typeof saveRattleManifestFile> =>
{
  return saveRattleManifestFile({
    projectFolderPath: spec.projectFolderPath,
    project: buildSpecProject(spec, packageNames),
  });
};

// The project app within the sources of geometry, on which it depends.
const createNestedSpecProject = async (): Promise<{ projectFolderPath: string; project: ProofProject; }> =>
{
  const folderPath = await createTemporaryFolder();
  const projectFolderPath = join(folderPath, 'src/app');

  await writeFolderFiles(folderPath, { 'src/lib.rt': 'geometry', 'src/app/src/lib.rt': 'app' });

  return {
    projectFolderPath: projectFolderPath,
    project: {
      crates: [
        buildSpecCrate('geometry', { folderPath: folderPath }),
        buildSpecCrate('app', { folderPath: projectFolderPath, dependencyNames: ['geometry'] }),
      ],
      programs: noPackagePrograms,
    },
  };
};

const readProjectFile = (spec: SpecProject, relativePath: string): Promise<string> =>
{
  return readFile(join(spec.projectFolderPath, relativePath), 'utf8');
};

const expectedText = `{
  "name": "app",
  "version": "1.0.0",
  "crates": {
    "geometry": {
      "path": ".rattlebell/rattle/geometry",
      "deps": [
        "std"
      ]
    },
    "app": {
      "path": ".",
      "deps": [
        "std",
        "geometry"
      ]
    }
  }
}
`;

describe('saveRattleManifestFile', () =>
{
  it('writes the manifest and the sources of each crate below the root', async () =>
  {
    const spec = await createSpecProject();

    expect(getSpecValue(await saveSpecFile(spec, ['geometry']))).toEqual({ kind: 'written' });
    expect(await readProjectFile(spec, 'Rattle.json')).toBe(expectedText);
    expect(await readdir(join(spec.projectFolderPath, '.rattlebell'))).toEqual(['rattle']);
    expect(await readdir(join(spec.projectFolderPath, '.rattlebell/rattle'), { recursive: true })).toEqual([
      'geometry',
      'geometry/src',
      'geometry/src/lib.rt',
    ]);
  });

  it('names a program beside the root where the author keeps it, and copies none of its sources', async () =>
  {
    const spec = await createSpecProject();
    const project: ProofProject = {
      ...buildSpecProject(spec, ['geometry']),
      programs: {
        found: [{ name: programNameSchema.parse('serve'), folderPath: 'bins/serve', rootFilePath: 'src/main.rt' }],
        faults: [],
      },
    };
    const save = { projectFolderPath: spec.projectFolderPath, project: project };

    expect(getSpecValue(await saveRattleManifestFile(save))).toEqual({ kind: 'written' });
    expect(JSON.parse(await readProjectFile(spec, 'Rattle.json'))).toMatchObject({
      crates: { app: { path: '.' }, serve: { path: 'bins/serve', deps: ['std', 'geometry', 'app'] } },
    });
    expect(await readdir(join(spec.projectFolderPath, '.rattlebell/rattle'))).toEqual(['geometry']);

    // The file with the program is still the one of bell once the program is gone.
    expect(getSpecValue(await saveSpecFile(spec, ['geometry']))).toEqual({ kind: 'written' });
    expect(await readProjectFile(spec, 'Rattle.json')).toBe(expectedText);
  });

  it('copies the sources anew where the manifest is unchanged, also read-only ones', async () =>
  {
    const spec = await createSpecProject();
    const sourcePath = join(spec.folderPath, 'geometry/src/lib.rt');

    await chmod(sourcePath, 0o444);
    await saveSpecFile(spec, ['geometry']);
    await rm(sourcePath);
    await writeFile(sourcePath, 'changed geometry');

    expect(getSpecValue(await saveSpecFile(spec, ['geometry']))).toEqual({ kind: 'written' });
    expect(await readProjectFile(spec, 'Rattle.json')).toBe(expectedText);
    expect(await readProjectFile(spec, '.rattlebell/rattle/geometry/src/lib.rt')).toBe('changed geometry');
  });

  it('writes its file again for another graph and removes the crates that left it', async () =>
  {
    const spec = await createSpecProject();

    await saveSpecFile(spec, ['geometry']);

    expect(getSpecValue(await saveSpecFile(spec, ['text']))).toEqual({ kind: 'written' });
    expect(await readdir(join(spec.projectFolderPath, '.rattlebell/rattle'))).toEqual(['text']);
    expect(await readProjectFile(spec, 'Rattle.json')).toContain('.rattlebell/rattle/text');
  });

  it('clears what an interrupted call left', async () =>
  {
    const spec = await createSpecProject();

    await writeFolderFiles(spec.projectFolderPath, { '.rattlebell/rattle.next/old/src/lib.rt': 'old' });
    getSpecValue(await saveSpecFile(spec, ['geometry']));

    expect(await readdir(join(spec.projectFolderPath, '.rattlebell'))).toEqual(['rattle']);
    expect(await readdir(join(spec.projectFolderPath, '.rattlebell/rattle'))).toEqual(['geometry']);
  });

  it('copies no copy of its own for a project below the sources of its dependency', async () =>
  {
    const spec = await createNestedSpecProject();

    getSpecValue(await saveRattleManifestFile(spec));
    getSpecValue(await saveRattleManifestFile(spec));

    const copiedPaths = await readdir(join(spec.projectFolderPath, '.rattlebell/rattle'), { recursive: true });

    expect(copiedPaths).toContain('geometry/src/app/src/lib.rt');
    expect(copiedPaths.filter((path) => path.includes('.rattlebell'))).toEqual([]);
  });

  it('writes the file while a check of that project deletes its folder', async () =>
  {
    const spec = await createNestedSpecProject();
    const checkFolderPath = join(spec.projectFolderPath, '.rattlebell/check-a1b2c3');

    await writeFolderFiles(checkFolderPath, { 'project/Rattle.json': '{}' });
    vi.mocked(readdir).mockImplementation(async (folderPath, options) =>
    {
      const entries = await actualFileSystem.readdir(folderPath, options);

      if (entries.some((entry) => entry.parentPath.startsWith(checkFolderPath)))
      {
        throw Object.assign(new Error('The folder is gone.'), { code: 'ENOENT' });
      }

      return entries;
    });

    expect(getSpecValue(await saveRattleManifestFile(spec))).toEqual({ kind: 'written' });
  });

  it('leaves the manifest and the folders as they were when the sources of a package cannot be read', async () =>
  {
    const spec = await createSpecProject();

    await saveSpecFile(spec, ['geometry']);

    expect(getSpecError(await saveSpecFile(spec, ['geometry', 'missing'])).code).toBe('file-system-failed');
    expect(await readProjectFile(spec, 'Rattle.json')).toBe(expectedText);
    expect(await readdir(join(spec.projectFolderPath, '.rattlebell/rattle'))).toEqual(['geometry']);
  });

  it('changes nothing on the disk beside a file of an author', async () =>
  {
    const spec = await createSpecProject();
    const authorText = expectedText.replace('"version": "1.0.0"', '"version": "1.0.0",\n  "unproved": []');

    await saveSpecFile(spec, ['geometry']);
    await writeFile(join(spec.projectFolderPath, 'Rattle.json'), authorText);

    expect(getSpecValue(await saveSpecFile(spec, ['text']))).toEqual({ kind: 'kept-of-author' });
    expect(await readProjectFile(spec, 'Rattle.json')).toBe(authorText);
    expect(await readdir(join(spec.projectFolderPath, '.rattlebell/rattle'))).toEqual(['geometry']);
  });

  it.each([
    { title: 'a file of bell', targetText: expectedText },
    { title: 'nothing', targetText: null },
  ])('keeps a link in the place of the file that leads to $title', async (testCase) =>
  {
    const spec = await createSpecProject();
    const targetPath = join(spec.folderPath, 'elsewhere.json');
    const linkPath = join(spec.projectFolderPath, 'Rattle.json');

    if (testCase.targetText !== null)
    {
      await writeFile(targetPath, testCase.targetText);
    }

    await symlink(targetPath, linkPath);

    expect(getSpecValue(await saveSpecFile(spec, ['text']))).toEqual({ kind: 'kept-of-author' });
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect((await readdir(spec.folderPath)).includes('elsewhere.json')).toBe(testCase.targetText !== null);
    expect(await readdir(spec.projectFolderPath)).toEqual(['Rattle.json', 'src']);
  });

  it('replaces a link in the place of the folder of the crates and writes nothing behind it', async () =>
  {
    const spec = await createSpecProject();
    const outsideFolderPath = join(spec.folderPath, 'outside');

    await writeFolderFiles(outsideFolderPath, { 'kept.txt': 'kept' });
    await mkdir(join(spec.projectFolderPath, '.rattlebell'));
    await symlink(outsideFolderPath, join(spec.projectFolderPath, '.rattlebell/rattle'));
    await symlink(outsideFolderPath, join(spec.projectFolderPath, '.rattlebell/rattle.next'));

    getSpecValue(await saveSpecFile(spec, ['geometry']));

    expect(await readdir(outsideFolderPath)).toEqual(['kept.txt']);
    expect(await readProjectFile(spec, '.rattlebell/rattle/geometry/src/lib.rt')).toBe('geometry');
  });

  it('refuses a link in the place of .rattlebell and writes nothing behind it', async () =>
  {
    const spec = await createSpecProject();
    const outsideFolderPath = join(spec.folderPath, 'outside');

    await mkdir(outsideFolderPath);
    await symlink(outsideFolderPath, join(spec.projectFolderPath, '.rattlebell'));

    const error = getSpecError(await saveSpecFile(spec, ['geometry']));

    expect(error.code).toBe('project-folder-linked');
    expect(error.message).toContain(`A link stands at ${join(spec.projectFolderPath, '.rattlebell')}`);
    expect(await readdir(outsideFolderPath)).toEqual([]);
    expect(await readdir(spec.projectFolderPath)).toEqual(['.rattlebell', 'src']);
  });
});

describe('updateRattleManifest', () =>
{
  // The project of specAppManifest, whose link holds the files of geometry.
  const createInstalledSpecProject = async (linkFiles: Record<string, string>): Promise<InstalledProjectFiles> =>
  {
    const projectFolderPath = await createTemporaryFolder();

    await writeFolderFiles(projectFolderPath, { 'src/main.rt': 'app' });
    await writeFolderFiles(join(projectFolderPath, '.rattlebell/crates/geometry'), linkFiles);

    return { project: { folderPath: projectFolderPath, manifest: specAppManifest }, lockfile: specAppLockfile };
  };

  const geometryFiles = { 'rattlebell.json': JSON.stringify(specGeometryManifest), 'src/lib.rt': 'geometry' };

  it('writes the file for the crates behind the links and has nothing to say', async () =>
  {
    const files = await createInstalledSpecProject(geometryFiles);
    const { folderPath } = files.project;

    expect(await updateRattleManifest(files)).toBeNull();
    expect(JSON.parse(await readFile(join(folderPath, 'Rattle.json'), 'utf8'))).toMatchObject({
      crates: { geometry: { path: '.rattlebell/rattle/geometry' }, app: { path: '.' } },
    });
    expect(await readFile(join(folderPath, '.rattlebell/rattle/geometry/src/lib.rt'), 'utf8')).toBe('geometry');
  });

  it('says that a file of an author stays', async () =>
  {
    const files = await createInstalledSpecProject(geometryFiles);

    await writeFile(join(files.project.folderPath, 'Rattle.json'), '{}');

    expect(await updateRattleManifest(files)).toContain('Rattle.json is not one bell wrote');
    expect(await readFile(join(files.project.folderPath, 'Rattle.json'), 'utf8')).toBe('{}');
  });

  it('names the fault that kept the file from being written', async () =>
  {
    const files = await createInstalledSpecProject({});

    expect(await updateRattleManifest(files)).toMatch(
      /^Rattle\.json is not up to date, so an editor may not see the installed packages\. The crate geometry is not installed/u,
    );
    expect(await readdir(files.project.folderPath)).toEqual(['src']);
  });
});
