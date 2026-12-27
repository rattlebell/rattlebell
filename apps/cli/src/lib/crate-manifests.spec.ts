import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { SPEC_ANTHROPIC_COMMIT } from '@rattlebell/contract/compilers.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { describe, expect, it } from 'vitest';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  specAppLockfile as lockfile,
  specAppManifest as manifest,
  specGeometryManifest as geometryManifest,
} from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadInstalledCrates } from './crate-manifests.ts';

const pathLockfile = lockfileFormat2Schema.parse({
  ...lockfile,
  packages: { geometry: { source: 'path', path: '../geometry', dependencies: [] } },
});

const createSpecProjectFolder = async (projectLockfile: LockfileFormat2 = lockfile): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeFile(join(folderPath, 'rattlebell.json'), JSON.stringify(manifest));
  await writeFile(join(folderPath, 'rattlebell.lock'), JSON.stringify(projectLockfile));

  return folderPath;
};

const writeSpecCrateManifest = async (projectFolderPath: string, manifestText: string): Promise<void> =>
{
  const linkFolderPath = join(projectFolderPath, '.rattlebell', 'crates', 'geometry');

  await mkdir(linkFolderPath, { recursive: true });
  await writeFile(join(linkFolderPath, 'rattlebell.json'), manifestText);
};

describe('loadInstalledCrates', () =>
{
  it('loads the project files and the manifest of each locked crate through its link', async () =>
  {
    const projectFolderPath = await createSpecProjectFolder();
    await writeSpecCrateManifest(projectFolderPath, JSON.stringify(geometryManifest));

    expect(await loadInstalledCrates(projectFolderPath, 'bell check')).toEqual({
      success: true,
      value: {
        project: { folderPath: projectFolderPath, manifest: manifest },
        lockfile: lockfile,
        crateManifests: { geometry: geometryManifest },
        programs: { found: [], faults: [] },
      },
    });
  });

  it('loads the programs of the project, and none of a crate it depends on', async () =>
  {
    const projectFolderPath = await createSpecProjectFolder();
    const crateFolderPath = join(projectFolderPath, '.rattlebell', 'crates', 'geometry');
    await writeSpecCrateManifest(projectFolderPath, JSON.stringify(geometryManifest));

    for (const programFolderPath of [join(projectFolderPath, 'bins/serve'), join(crateFolderPath, 'bins/draw')])
    {
      await mkdir(join(programFolderPath, 'src'), { recursive: true });
      await writeFile(join(programFolderPath, 'src/main.rt'), 'fn main() {}\n');
    }

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.programs).toEqual({
      found: [{ name: 'serve', folderPath: 'bins/serve', rootFilePath: 'src/main.rt' }],
      faults: [],
    });
  });

  it('answers not-installed with the command to run again when a link holds no manifest', async () =>
  {
    const projectFolderPath = await createSpecProjectFolder();

    expect(await loadInstalledCrates(projectFolderPath, 'bell check')).toEqual({
      success: false,
      error: {
        code: 'not-installed',
        message:
          `The crate geometry is not installed: its link ${projectFolderPath}/.rattlebell/crates/geometry holds no rattlebell.json.`,
        fix: `Run \`bell install\` in ${projectFolderPath}, then run \`bell check\` again.`,
      },
    });
  });

  it('reads past a key of a registry crate that this release does not know', async () =>
  {
    const projectFolderPath = await createSpecProjectFolder();
    await writeSpecCrateManifest(projectFolderPath, JSON.stringify({ ...geometryManifest, later_key: true }));

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crateManifests).toEqual({ geometry: geometryManifest });
  });

  it('refuses a key of a path crate that this release does not know', async () =>
  {
    const projectFolderPath = await createSpecProjectFolder(pathLockfile);
    await writeSpecCrateManifest(projectFolderPath, JSON.stringify({ ...geometryManifest, later_key: true }));

    const error = getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(error.code).toBe('invalid-manifest');
    expect(error.message).toContain('later_key: unknown key');
  });

  it.each([
    { source: 'the registry', projectLockfile: lockfile },
    { source: 'a path', projectLockfile: pathLockfile },
  ])('reads a crate of $source with a pin of bell before 0.9.0 as if it had none', async ({ projectLockfile }) =>
  {
    const projectFolderPath = await createSpecProjectFolder(projectLockfile);
    await writeSpecCrateManifest(
      projectFolderPath,
      JSON.stringify({ ...geometryManifest, rattle: SPEC_ANTHROPIC_COMMIT }),
    );

    const installed = getSpecValue(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(installed.crateManifests).toEqual({ geometry: geometryManifest });
  });

  it('passes on any other failure of a manifest', async () =>
  {
    const projectFolderPath = await createSpecProjectFolder();
    await writeSpecCrateManifest(projectFolderPath, '{ not json');

    expect(await loadInstalledCrates(projectFolderPath, 'bell check')).toMatchObject({
      success: false,
      error: { code: 'invalid-manifest' },
    });
  });
});
