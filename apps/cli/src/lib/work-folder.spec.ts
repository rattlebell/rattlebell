import { chmod, mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { DEAD_PID } from '../testing/dead-process.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildOwnerHash, loadCurrentPidNamespace } from './entry-owner.ts';
import { runInNewWorkFolder, runInStoreWorkFolder } from './work-folder.ts';

const PID_NAMESPACE = getSpecValue(await loadCurrentPidNamespace());
const WORK_FOLDER_HOST = buildOwnerHash(hostname(), PID_NAMESPACE);
// The owner of a process on this host name in another pid namespace, such as a container on the network of the host.
const OTHER_PID_NAMESPACE_HOST = buildOwnerHash(hostname(), `${PID_NAMESPACE}-other`);
const WORK_FOLDER_START_MS = Math.round(performance.timeOrigin);
const OTHER_HOST = WORK_FOLDER_HOST === 'f'.repeat(12) ? 'e'.repeat(12) : 'f'.repeat(12);
const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000;

const throwLeftover = (error: BellError): never =>
{
  throw new Error(`The spec expects no leftover: ${error.message}`);
};

describe('runInNewWorkFolder', () =>
{
  it('runs in an empty folder below the parent and deletes it with what the job left, read-only folders too', async () =>
  {
    const parentFolderPath = await createTemporaryFolder();

    const outcome = await runInNewWorkFolder({
      parentFolderPath: parentFolderPath,
      prefix: 'job-',
      run: async (workFolderPath) =>
      {
        expect(dirname(workFolderPath)).toBe(parentFolderPath);
        expect(await readdir(workFolderPath)).toEqual([]);
        await mkdir(join(workFolderPath, 'tree'));
        await writeFile(join(workFolderPath, 'tree', 'file.txt'), 'left behind');
        await chmod(join(workFolderPath, 'tree'), 0o555);

        return { success: true, value: 'answer' };
      },
      reportLeftover: throwLeftover,
    });

    expect(outcome).toEqual({ success: true, value: 'answer' });
    expect(await readdir(parentFolderPath)).toEqual([]);
  });

  it('creates a missing parent and leaves it', async () =>
  {
    const parentFolderPath = join(await createTemporaryFolder(), 'home', 'store');

    const outcome = await runInNewWorkFolder({
      parentFolderPath: parentFolderPath,
      prefix: 'job-',
      run: () => Promise.resolve({ success: true, value: 'answer' }),
      reportLeftover: throwLeftover,
    });

    expect(outcome).toEqual({ success: true, value: 'answer' });
    expect(await readdir(parentFolderPath)).toEqual([]);
  });

  it('answers file-system-failed for a parent below a file, and runs no job', async () =>
  {
    const filePath = join(await createTemporaryFolder(), 'file.txt');
    await writeFile(filePath, 'content');

    const outcome = await runInNewWorkFolder({
      parentFolderPath: join(filePath, 'store'),
      prefix: 'job-',
      run: () => Promise.reject(new Error('The job ran.')),
      reportLeftover: throwLeftover,
    });

    expect(getSpecError(outcome).code).toBe('file-system-failed');
  });

  it('deletes the folder when the job throws', async () =>
  {
    const parentFolderPath = await createTemporaryFolder();

    const outcome = runInNewWorkFolder({
      parentFolderPath: parentFolderPath,
      prefix: 'job-',
      run: () => Promise.reject(new Error('a bug')),
      reportLeftover: throwLeftover,
    });

    await expect(outcome).rejects.toThrow('a bug');
    expect(await readdir(parentFolderPath)).toEqual([]);
  });

  it('sweeps the dead folders of its prefix and keeps the live, the young foreign, and every other entry', async () =>
  {
    const parentFolderPath = await createTemporaryFolder();
    const oldForeignFolderName = `job-${OTHER_HOST}-${process.pid}-${WORK_FOLDER_START_MS}-cccccc`;
    const deadFolderNames = [
      `job-${WORK_FOLDER_HOST}-${DEAD_PID}-${WORK_FOLDER_START_MS}-aaaaaa`,
      `job-${WORK_FOLDER_HOST}-${process.pid}-1-bbbbbb`,
      oldForeignFolderName,
    ];
    const keptFolderNames = [
      `job-${WORK_FOLDER_HOST}-${process.pid}-${WORK_FOLDER_START_MS}-dddddd`,
      `job-${WORK_FOLDER_HOST}-${process.ppid}-1-eeeeee`,
      `job-${OTHER_HOST}-${DEAD_PID}-1-ffffff`,
      `job-${OTHER_PID_NAMESPACE_HOST}-${DEAD_PID}-${WORK_FOLDER_START_MS}-gggggg`,
      `other-${WORK_FOLDER_HOST}-${DEAD_PID}-${WORK_FOLDER_START_MS}-hhhhhh`,
      'job-a1B2c3',
      'crates',
    ];

    for (const name of [...deadFolderNames, ...keptFolderNames])
    {
      await mkdir(join(parentFolderPath, name, 'tree'), { recursive: true });
      await writeFile(join(parentFolderPath, name, 'tree', 'file.txt'), 'left behind');
      await chmod(join(parentFolderPath, name, 'tree'), 0o555);
    }

    const oldTime = new Date(Date.now() - EIGHT_DAYS_MS);
    await utimes(join(parentFolderPath, oldForeignFolderName), oldTime, oldTime);

    getSpecValue(
      await runInNewWorkFolder({
        parentFolderPath: parentFolderPath,
        prefix: 'job-',
        run: () => Promise.resolve({ success: true, value: null }),
        reportLeftover: throwLeftover,
      }),
    );

    expect((await readdir(parentFolderPath)).toSorted()).toEqual(keptFolderNames.toSorted());
  });
});

describe('runInStoreWorkFolder', () =>
{
  it.each<{ jobName: Parameters<typeof runInStoreWorkFolder>[0]['jobName']; prefix: string; }>([
    { jobName: 'format', prefix: '.format-' },
    { jobName: 'program-build', prefix: '.program-build-' },
    { jobName: 'contracts-build', prefix: '.contracts-build-' },
    { jobName: 'bisect', prefix: '.bisect-' },
  ])('runs the job $jobName in a folder of the store named $prefix…, and leaves none', async (testCase) =>
  {
    const storeFolderPath = await createTemporaryFolder();
    // As a killed run of an older bell left it.
    await mkdir(join(storeFolderPath, `${testCase.prefix}${WORK_FOLDER_HOST}-${DEAD_PID}-1-aaaaaa`));

    const names = await runInStoreWorkFolder({
      store: { rootFolderPath: storeFolderPath },
      jobName: testCase.jobName,
      run: async () => ({ success: true, value: await readdir(storeFolderPath) }),
    });

    expect(getSpecValue(names)).toEqual([
      expect.stringContaining(`${testCase.prefix}${WORK_FOLDER_HOST}-${process.pid}-`),
    ]);
    expect(await readdir(storeFolderPath)).toEqual([]);
  });
});
