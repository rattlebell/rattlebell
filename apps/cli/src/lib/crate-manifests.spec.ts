import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Lockfile } from '@rattlebell/contract/lockfile';

import { describe, expect, it } from 'vitest';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildLockedRegistryPackage,
  buildSpecLockfile,
  buildSpecManifest,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadInstalledCrates } from './crate-manifests.ts';

const manifest = buildSpecManifest({ geometry: '^1.0.0' });
const lockfile = buildSpecLockfile({ geometry: buildLockedRegistryPackage('geometry', '1.0.0') });
const geometryManifest = { ...buildSpecManifest({}), name: toSpecName('geometry') };

const createSpecProjectFolder = async (projectLockfile: Lockfile = lockfile): Promise<string> =>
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
      },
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
    const projectFolderPath = await createSpecProjectFolder(
      buildSpecLockfile({ geometry: { source: 'path', path: '../geometry', dependencies: [] } }),
    );
    await writeSpecCrateManifest(projectFolderPath, JSON.stringify({ ...geometryManifest, later_key: true }));

    const error = getSpecError(await loadInstalledCrates(projectFolderPath, 'bell build'));

    expect(error.code).toBe('invalid-manifest');
    expect(error.message).toContain('later_key: unknown key');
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
