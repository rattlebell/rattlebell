import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { SPEC_ANTHROPIC_COMMIT } from '@rattlebell/contract/compilers.fixtures';
import { buildLockfileDocument, lockfileFormat2Schema } from '@rattlebell/contract/lockfile';

import type { ProjectFilesPlan } from './project-files.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { buildSpecCrateManifest, buildSpecRegistryEntry } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { runInClaimedFolder } from './folder-claim.ts';
import {
  findNearestProjectFiles,
  loadInstalledProjectFiles,
  loadProjectFiles,
  loadProjectFilesForInstall,
  updateProjectFiles,
  updateProjectFilesAndThen,
} from './project-files.ts';

const manifest = buildSpecCrateManifest({ name: 'app', dependencies: { json: '^1.0.0' } });
const lockfile = lockfileFormat2Schema.parse({ formatVersion: 2, packages: { json: buildSpecRegistryEntry([]) } });
const changedManifest = buildSpecCrateManifest({ name: 'app', dependencies: { json: '^1.0.1' } });
const changedLockfile: LockfileFormat2 = { ...lockfile, toolchain: specLockedRelease };

// On one line, which no command writes, so a file that was written again shows it.
const toHandFormattedText = (value: ProjectManifest): string =>
{
  return JSON.stringify(value);
};

const handFormattedLockfileText = JSON.stringify(buildLockfileDocument(lockfile));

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

describe('findNearestProjectFiles', () =>
{
  it('answers the files of the nearest project upward, and null outside a project', async () =>
  {
    const folderPath = await createSpecProjectFolder(null);
    const startFolderPath = join(folderPath, 'src');

    await mkdir(startFolderPath);

    expect(getSpecValue(await findNearestProjectFiles(startFolderPath))).toEqual({
      project: { folderPath: folderPath, manifest: manifest },
      lockfile: null,
    });
    expect(getSpecValue(await findNearestProjectFiles(await createTemporaryFolder()))).toBeNull();
  });

  it('passes on every other error', async () =>
  {
    const brokenFolderPath = await createTemporaryFolder();

    await writeFile(join(brokenFolderPath, 'rattlebell.json'), '{');

    expect(getSpecError(await findNearestProjectFiles(brokenFolderPath)).code).toBe('invalid-manifest');
    expect(getSpecError(await findNearestProjectFiles(await createSpecProjectFolder('not json'))).code).toBe(
      'invalid-lockfile',
    );
  });
});

describe('loadInstalledProjectFiles', () =>
{
  it('answers the manifest and the lockfile of the nearest project upward', async () =>
  {
    const folderPath = await createSpecProjectFolder(handFormattedLockfileText);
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

describe('loadProjectFilesForInstall', () =>
{
  const oldManifestText = JSON.stringify({ ...manifest, rattle: SPEC_ANTHROPIC_COMMIT });
  const oldLockfileText = JSON.stringify({ formatVersion: 1, packages: {} });

  const createSpecFolder = async (manifestText: string, lockfileText: string): Promise<string> =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'rattlebell.json'), manifestText);
    await writeFile(join(folderPath, 'rattlebell.lock'), lockfileText);

    return folderPath;
  };

  it.each([
    {
      title: 'an old pin alone',
      manifestText: oldManifestText,
      lockfileText: handFormattedLockfileText,
      countingLockfile: lockfile,
      move: { oldPin: SPEC_ANTHROPIC_COMMIT, hasOldLockfile: false },
    },
    {
      title: 'an old lockfile alone',
      manifestText: toHandFormattedText(manifest),
      lockfileText: oldLockfileText,
      countingLockfile: null,
      move: { oldPin: null, hasOldLockfile: true },
    },
    {
      title: 'both',
      manifestText: oldManifestText,
      lockfileText: oldLockfileText,
      countingLockfile: null,
      move: { oldPin: SPEC_ANTHROPIC_COMMIT, hasOldLockfile: true },
    },
    {
      title: 'neither',
      manifestText: toHandFormattedText(manifest),
      lockfileText: handFormattedLockfileText,
      countingLockfile: lockfile,
      move: { oldPin: null, hasOldLockfile: false },
    },
  ])('answers the files as they count with $title, and changes neither', async (testCase) =>
  {
    const folderPath = await createSpecFolder(testCase.manifestText, testCase.lockfileText);

    expect(await loadProjectFilesForInstall(folderPath, { mayMove: true, mayMerge: true })).toEqual({
      success: true,
      value: {
        project: { folderPath: folderPath, manifest: manifest },
        lockfile: testCase.countingLockfile,
        move: testCase.move,
      },
    });
    expect(await readFile(join(folderPath, 'rattlebell.json'), 'utf8')).toBe(testCase.manifestText);
    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(testCase.lockfileText);
  });

  it.each([
    {
      title: 'another fault beside an old pin',
      manifestText: JSON.stringify({ ...manifest, rattle: SPEC_ANTHROPIC_COMMIT, colour: 'red' }),
      lockfileText: oldLockfileText,
      code: 'invalid-manifest',
      messagePart: 'colour: unknown key',
    },
    {
      title: 'a pin of another wrong form',
      manifestText: JSON.stringify({ ...manifest, rattle: 'newest' }),
      lockfileText: oldLockfileText,
      code: 'invalid-manifest',
      messagePart: '"newest" is not a distribution and a version',
    },
    {
      title: 'a lockfile of a newer bell',
      manifestText: oldManifestText,
      lockfileText: JSON.stringify({ formatVersion: 5, packages: {} }),
      code: 'invalid-lockfile',
      messagePart: 'written by a newer bell',
    },
  ])('refuses $title', async (testCase) =>
  {
    const folderPath = await createSpecFolder(testCase.manifestText, testCase.lockfileText);
    const error = getSpecError(await loadProjectFilesForInstall(folderPath, { mayMove: true, mayMerge: true }));

    expect(error.code).toBe(testCase.code);
    expect(error.message).toContain(testCase.messagePart);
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
    const folderPath = await createSpecProjectFolder(handFormattedLockfileText);

    const updated = getSpecValue(
      await updateProjectFiles({
        loadInputs: () => loadProjectFiles(folderPath),
        prepareUpdate: () => Promise.resolve({ success: true, value: plan }),
      }),
    );
    const manifestText = await readFile(join(folderPath, 'rattlebell.json'), 'utf8');
    const lockfileText = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');

    expect(manifestText !== toHandFormattedText(manifest)).toBe(isManifestWritten);
    expect(lockfileText !== handFormattedLockfileText).toBe(isLockfileWritten);
    expect(updated.lockfileChanged).toBe(isLockfileWritten);
    expect(getSpecValue(await loadProjectFiles(folderPath))).toMatchObject({
      project: { manifest: plan.manifest },
      lockfile: plan.lockfile,
    });
  });

  it('keeps both changes when two commands prepare from the same files', async () =>
  {
    const folderPath = await createSpecProjectFolder(handFormattedLockfileText);
    const bothReady = Promise.withResolvers<void>();
    let preparations = 0;

    const change = (field: 'description' | 'license', value: string) =>
    {
      return updateProjectFiles({
        loadInputs: () => loadProjectFiles(folderPath),
        prepareUpdate: async (inputs): Promise<BellResult<ProjectFilesPlan>> =>
        {
          preparations += 1;

          if (preparations === 2)
          {
            bothReady.resolve();
          }

          await bothReady.promise;

          return {
            success: true,
            value: { manifest: { ...inputs.project.manifest, [field]: value }, lockfile: lockfile },
          };
        },
      });
    };

    const results = await Promise.all([change('description', 'A new description.'), change('license', 'ISC')]);

    expect(results.map((result) => result.success)).toEqual([true, true]);
    expect(preparations).toBe(3);
    expect(getSpecValue(await loadProjectFiles(folderPath)).project.manifest).toMatchObject({
      description: 'A new description.',
      license: 'ISC',
    });
  });

  it('keeps the claim while linking and gives it back even when linking fails', async () =>
  {
    const folderPath = await createSpecProjectFolder(handFormattedLockfileText);
    const updated = await updateProjectFilesAndThen({
      loadInputs: () => loadProjectFiles(folderPath),
      prepareUpdate: () => Promise.resolve({ success: true, value: { manifest: manifest, lockfile: changedLockfile } }),
      finish: async () =>
      {
        expect(getSpecValue(await loadProjectFiles(folderPath)).lockfile).toEqual(changedLockfile);
        const other = await runInClaimedFolder({
          folderPath: join(folderPath, '.rattlebell'),
          held: { code: 'project-busy', holderClause: 'Another bell changes this project', rerunText: 'the command' },
          waitMs: 1,
          run: () => Promise.resolve({ success: true, value: null }),
        });

        expect(getSpecError(other).code).toBe('project-busy');

        return { success: false, error: { code: 'file-system-failed', message: 'No room.', fix: 'Free space.' } };
      },
    });

    expect(getSpecError(updated).code).toBe('file-system-failed');
    expect((await readdir(folderPath)).toSorted()).toEqual(['rattlebell.json', 'rattlebell.lock']);
  });

  it('prepares again for an edit made during a preparation that failed', async () =>
  {
    const folderPath = await createSpecProjectFolder(handFormattedLockfileText);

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
