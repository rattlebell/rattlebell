import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { SPEC_ANTHROPIC_COMMIT } from '@rattlebell/contract/compilers.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { packageNameSchema } from '@rattlebell/contract/names';
import { loadProofCrate } from '@rattlebell/proof-system/proof-crate';
import { buildSpecInternalCrate, buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';
import { describe, expect, it, vi } from 'vitest';

import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { linkSpecPackages } from '../testing/linked-packages.ts';
import {
  buildSpecCrateManifest,
  buildSpecManifestCrate,
  buildSpecRegistryEntry,
  specAppLockfile as lockfile,
  specAppManifest as manifest,
  specGeometryManifest as geometryManifest,
  specPulledAppLockfile,
} from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadInstalledCrates } from './installed-crates.ts';
import { createPackageStore, STORE_FOLDER_NAME } from './store.ts';

vi.mock('@rattlebell/proof-system/proof-crate', { spy: true });

const pathLockfile = lockfileFormat2Schema.parse({
  ...lockfile,
  packages: { geometry: { source: 'path', path: '../geometry', dependencies: [] } },
});

type SpecInstalledProject = {
  projectFolderPath: string;
  // The place of the link of geometry in the project.
  linkPath: string;
};

// Installs the packages of installedLockfile, each with the text of its manifest, then puts projectLockfile in place.
const installSpecProject = async (params: {
  // Left out, the lockfile of app, whose install is current.
  projectLockfile?: LockfileFormat2;
  // Left out, the lockfile of the project.
  installedLockfile?: LockfileFormat2;
  // A package left out has no manifest.
  manifestTexts: Record<string, string>;
}): Promise<SpecInstalledProject> =>
{
  const testFolderPath = await createTemporaryFolder();
  const projectFolderPath = join(testFolderPath, 'app');
  const projectLockfile = params.projectLockfile ?? lockfile;

  await mkdir(projectFolderPath);
  await writeFile(join(projectFolderPath, 'rattlebell.json'), JSON.stringify(manifest));
  await writeFile(join(projectFolderPath, 'rattlebell.lock'), JSON.stringify(projectLockfile));

  const folderPaths = await linkSpecPackages({
    lockfile: params.installedLockfile ?? projectLockfile,
    projectFolderPath: projectFolderPath,
    store: createPackageStore(join(testFolderPath, 'home', STORE_FOLDER_NAME)),
  });

  for (const [name, folderPath] of Object.entries(folderPaths))
  {
    const manifestText = params.manifestTexts[name];

    if (manifestText !== undefined)
    {
      await writeFile(join(folderPath, 'rattlebell.json'), manifestText);
    }
  }

  return {
    projectFolderPath: projectFolderPath,
    linkPath: buildCrateLinkFolderPath(projectFolderPath, packageNameSchema.parse('geometry')),
  };
};

const geometryTexts = { geometry: JSON.stringify(geometryManifest) };

// Installs geometry from ../tools/geometry, then puts projectLockfile in place and a file in the place of ../tools;
// answers the folder of the project.
const installSpecProjectBehindFile = async (projectLockfile: LockfileFormat2): Promise<string> =>
{
  const { projectFolderPath } = await installSpecProject({
    projectLockfile: projectLockfile,
    installedLockfile: lockfileFormat2Schema.parse({
      ...lockfile,
      packages: { geometry: { source: 'path', path: '../tools/geometry', dependencies: [] } },
    }),
    manifestTexts: geometryTexts,
  });
  const toolsPath = join(projectFolderPath, '../tools');

  await rm(toolsPath, { recursive: true });
  await writeFile(toolsPath, 'a file');

  return projectFolderPath;
};

describe('loadInstalledCrates', () =>
{
  it('loads the project files, the crate of the project, and each locked crate through its link', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });

    expect(await loadInstalledCrates(projectFolderPath, 'bell check')).toEqual({
      success: true,
      value: {
        project: { folderPath: projectFolderPath, manifest: manifest },
        lockfile: lockfile,
        root: buildSpecManifestCrate(manifest, projectFolderPath),
        crates: { geometry: buildSpecManifestCrate(geometryManifest, linkPath) },
        programs: { found: [], faults: [] },
      },
    });
  });

  it('loads the internal crates of the project, and which ones its crates and programs use', async () =>
  {
    const { projectFolderPath } = await installSpecProject({ manifestTexts: geometryTexts });

    await writeFolderFiles(projectFolderPath, {
      'src/main.rt': 'use app___codec::decode;\n',
      'crates/codec/src/lib.rt': 'use app___text::trim;\n',
      'crates/text/src/lib.rt': '',
      'bins/serve/src/main.rt': 'use app___text::trim;\n',
    });

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.root).toEqual({
      ...buildSpecManifestCrate(manifest, projectFolderPath),
      usedCrateNames: ['app___codec'],
      internalCrates: {
        found: [buildSpecInternalCrate('app___text'), buildSpecInternalCrate('app___codec', ['app___text'])],
        faults: [],
      },
    });
    expect(installed.programs).toEqual({ found: [buildSpecProgram('serve', ['app___text'])], faults: [] });
  });

  it('loads the internal crates of a crate through its link', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });

    await writeFolderFiles(linkPath, {
      'src/lib.rt': 'use geometry___codec::decode;\n',
      'crates/codec/src/lib.rt': '',
    });

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crates).toEqual({
      geometry: {
        ...buildSpecManifestCrate(geometryManifest, linkPath),
        usedCrateNames: ['geometry___codec'],
        internalCrates: { found: [buildSpecInternalCrate('geometry___codec')], faults: [] },
      },
    });
  });

  it('answers a fault below crates/ of a crate with that crate, as no error', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });

    await writeFolderFiles(linkPath, { 'crates/codec/lib.rt': '' });

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crates).toMatchObject({
      geometry: {
        internalCrates: {
          found: [],
          faults: [expect.stringContaining('"crates/codec" holds no regular file at src/lib.rt') as unknown],
        },
      },
    });
  });

  it('takes a longer name of an internal crate from another package than from the project', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });
    const folderName = 'c'.repeat(60);

    await writeFolderFiles(projectFolderPath, { [`crates/${folderName}/src/lib.rt`]: '' });
    await writeFolderFiles(linkPath, { [`crates/${folderName}/src/lib.rt`]: '' });

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.root.internalCrates).toEqual({
      found: [],
      faults: [expect.stringContaining('which has 66 characters, and at most 64 are allowed')],
    });
    expect(installed.crates).toMatchObject({
      geometry: { internalCrates: { found: [{ name: `geometry___${folderName}` }], faults: [] } },
    });
  });

  it('reads no source before every manifest', async () =>
  {
    const { projectFolderPath } = await installSpecProject({
      projectLockfile: lockfileFormat2Schema.parse({
        ...lockfile,
        packages: { geometry: buildSpecRegistryEntry([]), units: buildSpecRegistryEntry([]) },
      }),
      manifestTexts: { ...geometryTexts, units: '{ not json' },
    });

    vi.mocked(loadProofCrate).mockClear();

    expect(getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build')).code).toBe('invalid-manifest');
    expect(loadProofCrate).not.toHaveBeenCalled();
  });

  it('answers an error of the file system with the folder of the package', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });

    vi.mocked(loadProofCrate).mockRejectedValueOnce(Object.assign(new Error('The disk failed.'), { code: 'EIO' }));

    expect(getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'))).toMatchObject({
      code: 'file-system-failed',
      message: `rattlebell could not read the internal crates of ${linkPath}: the file system answered EIO.`,
    });
  });

  it('loads the programs of the project, and none of a crate it depends on', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });

    for (const programFolderPath of [join(projectFolderPath, 'bins/serve'), join(linkPath, 'bins/draw')])
    {
      await mkdir(join(programFolderPath, 'src'), { recursive: true });
      await writeFile(join(programFolderPath, 'src/main.rt'), 'fn main() {}\n');
    }

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.programs).toEqual({
      found: [buildSpecProgram('serve')],
      faults: [],
    });
  });

  it('answers not-installed with the command to run again when a link holds no manifest', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: {} });

    expect(await loadInstalledCrates(projectFolderPath, 'bell check')).toEqual({
      success: false,
      error: {
        code: 'not-installed',
        message: `The crate geometry is not installed: its link ${linkPath} holds no rattlebell.json.`,
        fix: `Run \`bell install\` in ${projectFolderPath}, then run \`bell check\` again.`,
      },
    });
  });

  it('names a stale package below a direct dependency alone', async () =>
  {
    const buildLockfile = (unitsVersion: string): LockfileFormat2 =>
    {
      return lockfileFormat2Schema.parse({
        ...lockfile,
        packages: { geometry: buildSpecRegistryEntry(['units']), units: buildSpecRegistryEntry([], unitsVersion) },
      });
    };
    const dependentManifest = buildSpecCrateManifest({ name: 'geometry', dependencies: { units: '^1.0.0' } });
    const { projectFolderPath } = await installSpecProject({
      projectLockfile: buildLockfile('1.1.0'),
      installedLockfile: buildLockfile('1.0.0'),
      manifestTexts: {
        geometry: JSON.stringify(dependentManifest),
        units: JSON.stringify(buildSpecCrateManifest({ name: 'units' })),
      },
    });

    expect(getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'))).toEqual({
      code: 'not-installed',
      message: 'rattlebell.lock locks packages the project does not hold: units 1.1.0 (installed: 1.0.0).',
      fix: `Run \`bell install\` in ${projectFolderPath}, then run \`bell build\` again.`,
    });
  });

  it('takes a path dependency whose version changed since the install', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({
      projectLockfile: pathLockfile,
      manifestTexts: geometryTexts,
    });
    const changedManifest: ProjectManifest = buildSpecCrateManifest({ name: 'geometry', version: '1.7.0' });
    await writeFile(join(linkPath, 'rattlebell.json'), JSON.stringify(changedManifest));

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crates).toEqual({ geometry: buildSpecManifestCrate(changedManifest, linkPath) });
  });

  it('takes the locked package from the store of another home', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });
    const otherStore = createPackageStore(join(await createTemporaryFolder(), STORE_FOLDER_NAME));
    const folderPaths = await linkSpecPackages({
      lockfile: lockfile,
      projectFolderPath: projectFolderPath,
      store: otherStore,
    });

    for (const folderPath of Object.values(folderPaths))
    {
      await writeFile(join(folderPath, 'rattlebell.json'), JSON.stringify(geometryManifest));
    }

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crates).toEqual({ geometry: buildSpecManifestCrate(geometryManifest, linkPath) });
  });

  it('names a stale package before it reads its manifest', async () =>
  {
    const { projectFolderPath } = await installSpecProject({
      projectLockfile: specPulledAppLockfile,
      installedLockfile: lockfile,
      manifestTexts: { geometry: '{ not json' },
    });

    const error = getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(error.code).toBe('not-installed');
    expect(error.message).toContain('geometry 1.2.0 (installed: 1.0.0)');
  });

  it('counts a folder in the place of a link as not installed', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({ manifestTexts: geometryTexts });
    await rename(linkPath, join(projectFolderPath, 'geometry-link'));
    await mkdir(linkPath);
    await writeFile(join(linkPath, 'rattlebell.json'), geometryTexts.geometry);

    const error = getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(error.code).toBe('not-installed');
    expect(error.message).toContain('geometry 1.0.0 (not installed)');
  });

  it('counts a link as not installed whose way holds a file', async () =>
  {
    const projectFolderPath = await installSpecProjectBehindFile(lockfile);

    const error = getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(error.code).toBe('not-installed');
    expect(error.message).toContain('geometry 1.0.0 (not installed)');
  });

  it('passes over a link whose way holds a file where the lockfile dropped its package', async () =>
  {
    const projectFolderPath = await installSpecProjectBehindFile({ ...lockfile, packages: {} });
    const independentManifest = buildSpecCrateManifest({ name: 'app' });
    await writeFile(join(projectFolderPath, 'rattlebell.json'), JSON.stringify(independentManifest));

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crates).toEqual({});
  });

  it('reads past a key of a registry crate that this release does not know', async () =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({
      manifestTexts: { geometry: JSON.stringify({ ...geometryManifest, later_key: true }) },
    });

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crates).toEqual({ geometry: buildSpecManifestCrate(geometryManifest, linkPath) });
  });

  it('refuses a key of a path crate that this release does not know', async () =>
  {
    const { projectFolderPath } = await installSpecProject({
      projectLockfile: pathLockfile,
      manifestTexts: { geometry: JSON.stringify({ ...geometryManifest, later_key: true }) },
    });

    const error = getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(error.code).toBe('invalid-manifest');
    expect(error.message).toContain('later_key: unknown key');
  });

  it.each([
    { source: 'the registry', projectLockfile: lockfile },
    { source: 'a path', projectLockfile: pathLockfile },
  ])('reads a crate of $source with a pin of bell before 0.9.0 as if it had none', async ({ projectLockfile }) =>
  {
    const { projectFolderPath, linkPath } = await installSpecProject({
      projectLockfile: projectLockfile,
      manifestTexts: { geometry: JSON.stringify({ ...geometryManifest, rattle: SPEC_ANTHROPIC_COMMIT }) },
    });

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crates).toEqual({ geometry: buildSpecManifestCrate(geometryManifest, linkPath) });
  });

  it('passes on any other failure of a manifest', async () =>
  {
    const { projectFolderPath } = await installSpecProject({ manifestTexts: { geometry: '{ not json' } });

    expect(await loadInstalledCrates(projectFolderPath, 'bell check')).toMatchObject({
      success: false,
      error: { code: 'invalid-manifest' },
    });
  });
});
