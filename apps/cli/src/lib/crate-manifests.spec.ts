import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { lockfileSchema } from '@rattlebell/contract/lockfile';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadCrateManifests } from './crate-manifests.ts';

const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const lockfile = lockfileSchema.parse({
  formatVersion: 1,
  packages: {
    geometry: { source: 'registry', version: '1.0.0', integrity: SPEC_INTEGRITY, dependencies: [] },
  },
});

const writeSpecCrateManifest = async (projectFolderPath: string, manifestText: string): Promise<void> =>
{
  const linkFolderPath = join(projectFolderPath, '.rattlebell', 'crates', 'geometry');

  await mkdir(linkFolderPath, { recursive: true });
  await writeFile(join(linkFolderPath, 'rattlebell.json'), manifestText);
};

describe('loadCrateManifests', () =>
{
  it('loads the manifest of each locked crate through its link', async () =>
  {
    const projectFolderPath = await createTemporaryFolder();
    await writeSpecCrateManifest(
      projectFolderPath,
      JSON.stringify({
        name: 'geometry',
        version: '1.0.0',
        description: 'A crate of the spec.',
        license: 'MIT',
        dependencies: {},
      }),
    );

    const crateManifests = await loadCrateManifests({
      projectFolderPath: projectFolderPath,
      lockfile: lockfile,
      commandText: 'bell check',
    });

    expect(crateManifests).toMatchObject({
      success: true,
      value: { geometry: { name: 'geometry', version: '1.0.0' } },
    });
  });

  it('answers not-installed with the command to run again when a link holds no manifest', async () =>
  {
    const projectFolderPath = await createTemporaryFolder();

    const crateManifests = await loadCrateManifests({
      projectFolderPath: projectFolderPath,
      lockfile: lockfile,
      commandText: 'bell check',
    });

    expect(crateManifests).toEqual({
      success: false,
      error: {
        code: 'not-installed',
        message:
          `The crate geometry is not installed: its link ${projectFolderPath}/.rattlebell/crates/geometry holds no rattlebell.json.`,
        fix: `Run \`bell install\` in ${projectFolderPath}, then run \`bell check\` again.`,
      },
    });
  });

  it('passes on any other failure of a manifest', async () =>
  {
    const projectFolderPath = await createTemporaryFolder();
    await writeSpecCrateManifest(projectFolderPath, '{ not json');

    const crateManifests = await loadCrateManifests({
      projectFolderPath: projectFolderPath,
      lockfile: lockfile,
      commandText: 'bell check',
    });

    expect(crateManifests.success).toBe(false);
    expect(crateManifests).not.toMatchObject({ error: { code: 'not-installed' } });
  });
});
