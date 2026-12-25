import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { ProjectFilesPlan } from './project-files.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildLockedRegistryPackage, buildSpecLockfile, buildSpecManifest } from '../testing/dependency-commands.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadInstalledProjectFiles, loadProjectFiles, updateProjectFiles } from './project-files.ts';

const manifest = buildSpecManifest({ json: '^1.0.0' });
const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });
const changedManifest = buildSpecManifest({ json: '^1.1.0' });
const changedLockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.1.0') });

// On one line, which no command writes, so a file that was written again shows it.
const toHandFormattedText = (value: Manifest | Lockfile): string =>
{
  return JSON.stringify(value);
};

const createSpecProjectFolder = async (lockfileText: string | null): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeFile(join(folderPath, 'rattlebell.json'), toHandFormattedText(manifest));

  if (lockfileText !== null)
  {
    await writeFile(join(folderPath, 'rattlebell.lock'), lockfileText);
  }

  return folderPath;
};

describe('loadInstalledProjectFiles', () =>
{
  it('answers the manifest and the lockfile of the nearest project upward', async () =>
  {
    const folderPath = await createSpecProjectFolder(toHandFormattedText(lockfile));
    const startFolderPath = join(folderPath, 'src');

    await mkdir(startFolderPath);

    expect(await loadInstalledProjectFiles(startFolderPath, 'bell build')).toEqual({
      success: true,
      value: { project: { folderPath: folderPath, manifest: manifest }, lockfile: lockfile },
    });
  });

  it('answers not-installed naming the folder and the command to run again when the project has no lockfile', async () =>
  {
    const folderPath = await createSpecProjectFolder(null);

    expect(await loadInstalledProjectFiles(folderPath, 'bell why serde')).toEqual({
      success: false,
      error: {
        code: 'not-installed',
        message: `The project folder ${folderPath} holds no rattlebell.lock.`,
        fix: `Run \`bell install\` in ${folderPath}, then run \`bell why serde\` again.`,
      },
    });
  });

  it('passes on invalid-lockfile', async () =>
  {
    const folderPath = await createSpecProjectFolder('not json');

    expect(getSpecError(await loadInstalledProjectFiles(folderPath, 'bell build')).code).toBe('invalid-lockfile');
  });
});

describe('loadProjectFiles', () =>
{
  it('answers manifest-not-found for a folder without a manifest inside a project', async () =>
  {
    const folderPath = join(await createSpecProjectFolder(null), 'member');

    await mkdir(folderPath);

    expect(getSpecError(await loadProjectFiles(folderPath)).code).toBe('manifest-not-found');
  });
});

describe('updateProjectFiles', () =>
{
  it.each([
    {
      title: 'neither file',
      plan: { manifest: manifest, lockfile: lockfile },
      isManifestWritten: false,
      isLockfileWritten: false,
    },
    {
      title: 'the manifest alone',
      plan: { manifest: changedManifest, lockfile: lockfile },
      isManifestWritten: true,
      isLockfileWritten: false,
    },
    {
      title: 'the lockfile alone',
      plan: { manifest: manifest, lockfile: changedLockfile },
      isManifestWritten: false,
      isLockfileWritten: true,
    },
  ])('writes $title when the plan changes no more', async ({ plan, isManifestWritten, isLockfileWritten }) =>
  {
    const folderPath = await createSpecProjectFolder(toHandFormattedText(lockfile));

    const updated = getSpecValue(
      await updateProjectFiles({
        loadInputs: () => loadProjectFiles(folderPath),
        prepareUpdate: () => Promise.resolve({ success: true, value: plan }),
      }),
    );
    const manifestText = await readFile(join(folderPath, 'rattlebell.json'), 'utf8');
    const lockfileText = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');

    expect(manifestText !== toHandFormattedText(manifest)).toBe(isManifestWritten);
    expect(lockfileText !== toHandFormattedText(lockfile)).toBe(isLockfileWritten);
    expect(updated.lockfileChanged).toBe(isLockfileWritten);
    expect(getSpecValue(await loadProjectFiles(folderPath))).toMatchObject({
      project: { manifest: plan.manifest },
      lockfile: plan.lockfile,
    });
  });

  it('prepares again for an edit made during a preparation that failed', async () =>
  {
    const folderPath = await createSpecProjectFolder(toHandFormattedText(lockfile));

    const updated = await updateProjectFiles({
      loadInputs: () => loadProjectFiles(folderPath),
      prepareUpdate: async (inputs): Promise<BellResult<ProjectFilesPlan>> =>
      {
        if (isDeepStrictEqual(inputs.project.manifest, changedManifest))
        {
          return { success: true, value: { manifest: inputs.project.manifest, lockfile: changedLockfile } };
        }

        await writeFile(join(folderPath, 'rattlebell.json'), toHandFormattedText(changedManifest));

        return {
          success: false,
          error: { code: 'version-unsatisfied', message: 'No version fits.', fix: 'Pick another range.' },
        };
      },
    });

    expect(getSpecValue(updated).previous.project.manifest).toEqual(changedManifest);
    expect(getSpecValue(await loadProjectFiles(folderPath)).lockfile).toEqual(changedLockfile);
  });
});
