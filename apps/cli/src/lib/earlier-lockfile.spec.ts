import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createSpecCommit, createSpecRepository, runSpecGit, specGitEnvironment } from '../testing/git-repository.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadEarlierLockfile } from './earlier-lockfile.ts';

const INTEGRITY = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';

const buildLockfileText = (version: string): string =>
{
  return JSON.stringify({
    formatVersion: 2,
    packages: { json: { source: 'registry', version: version, integrity: INTEGRITY, dependencies: [] } },
  });
};

const parseSpecLockfile = (text: string): unknown =>
{
  return lockfileFormat2Schema.parse(JSON.parse(text));
};

type LoadedEarlierLockfile = Awaited<ReturnType<typeof loadEarlierLockfile>>;

const loadSpecLockfile = (params: {
  good: string;
  projectFolderPath: string;
  cwd?: string;
  env?: Record<string, string>;
}): Promise<LoadedEarlierLockfile> =>
{
  return loadEarlierLockfile({
    good: params.good,
    cwd: params.cwd ?? params.projectFolderPath,
    projectFolderPath: params.projectFolderPath,
    env: params.env ?? specGitEnvironment,
  });
};

const expectNotFound = (result: BellResult<unknown>, texts: { message: string; fix: string; }): void =>
{
  expect(getSpecError(result)).toEqual({ code: 'earlier-lockfile-not-found', ...texts });
};

describe('loadEarlierLockfile', () =>
{
  it('takes the lockfile a commit holds in the folder of the project, below the repository', async () =>
  {
    const repositoryPath = await createSpecRepository();
    const commit = await createSpecCommit(repositoryPath, {
      'rattlebell.lock': buildLockfileText('9.0.0'),
      'apps/app/rattlebell.lock': buildLockfileText('1.0.0'),
    });

    await createSpecCommit(repositoryPath, { 'apps/app/rattlebell.lock': buildLockfileText('2.0.0') });

    const projectFolderPath = join(repositoryPath, 'apps', 'app');

    for (const good of ['HEAD~1', commit.slice(0, 8)])
    {
      expect(getSpecValue(await loadSpecLockfile({ good: good, projectFolderPath: projectFolderPath }))).toEqual({
        origin: { kind: 'commit', commit: commit },
        lockfile: parseSpecLockfile(buildLockfileText('1.0.0')),
      });
    }
  });

  it('takes a file named like a branch before the branch, relative to the current folder', async () =>
  {
    const repositoryPath = await createSpecRepository();

    await createSpecCommit(repositoryPath, { 'rattlebell.lock': buildLockfileText('1.0.0') });
    runSpecGit(repositoryPath, ['branch', 'good']);

    const cwd = await createTemporaryFolder();
    const filePath = join(cwd, 'good');

    await writeFile(filePath, buildLockfileText('0.9.0'));

    const loaded = await loadSpecLockfile({ good: 'good', projectFolderPath: repositoryPath, cwd: cwd });

    expect(getSpecValue(loaded)).toEqual({
      origin: { kind: 'file', path: filePath },
      lockfile: parseSpecLockfile(buildLockfileText('0.9.0')),
    });
  });

  it('takes a branch before a folder of its name', async () =>
  {
    const repositoryPath = await createSpecRepository();
    const commit = await createSpecCommit(repositoryPath, { 'rattlebell.lock': buildLockfileText('1.0.0') });

    runSpecGit(repositoryPath, ['branch', 'good']);
    await mkdir(join(repositoryPath, 'good'));

    const loaded = await loadSpecLockfile({ good: 'good', projectFolderPath: repositoryPath });

    expect(getSpecValue(loaded).origin).toEqual({ kind: 'commit', commit: commit });
  });

  it('takes a file without git and without a repository', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'old.lock');

    await writeFile(filePath, buildLockfileText('1.0.0'));

    const loaded = await loadSpecLockfile({ good: 'old.lock', projectFolderPath: folderPath, env: { PATH: '' } });

    expect(getSpecValue(loaded).origin).toEqual({ kind: 'file', path: filePath });
  });

  it.each(['', ' '])('refuses the empty value "%s"', async (good) =>
  {
    const loaded = await loadSpecLockfile({ good: good, projectFolderPath: await createTemporaryFolder() });

    expect(getSpecError(loaded)).toEqual({
      code: 'invalid-request',
      message: 'The option --good is empty.',
      fix: 'Name a commit, such as `--good HEAD~1`, or the path of an earlier rattlebell.lock.',
    });
  });

  it.each(['missing', '--help'])('names a value that is neither a file nor a commit, %s', async (good) =>
  {
    const repositoryPath = await createSpecRepository();

    await createSpecCommit(repositoryPath, { 'rattlebell.lock': buildLockfileText('1.0.0') });

    expectNotFound(await loadSpecLockfile({ good: good, projectFolderPath: repositoryPath }), {
      message: `"${good}" is neither a file nor a commit of the git repository of ${repositoryPath}.`,
      fix:
        'Name a commit that `git log` lists, or a file: `--good` takes the path of an earlier rattlebell.lock too, relative to the current folder. In a clone without its whole history, such as one of a CI job, run `git fetch --unshallow` first.',
    });
  });

  it('says that git is missing', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const env = { PATH: await createTemporaryFolder() };

    expectNotFound(await loadSpecLockfile({ good: 'HEAD~1', projectFolderPath: folderPath, env: env }), {
      message: '"HEAD~1" is no file, and to read it as a commit, bell needs `git`, which is not on the `PATH`.',
      fix:
        'Install git, then run the same command again. Without git, `--good` takes the path of an earlier rattlebell.lock too.',
    });
  });

  it('says that the project is in no repository', async () =>
  {
    const folderPath = await createTemporaryFolder();

    expectNotFound(await loadSpecLockfile({ good: 'HEAD~1', projectFolderPath: folderPath }), {
      message:
        `"HEAD~1" is no file, and it names no commit either, because the project folder ${folderPath} is in no git repository.`,
      fix: 'Name a file: `--good` takes the path of an earlier rattlebell.lock too, relative to the current folder.',
    });
  });

  it('names a commit without a lockfile in the folder of the project', async () =>
  {
    const repositoryPath = await createSpecRepository();
    const commit = await createSpecCommit(repositoryPath, { 'README.md': 'text' });

    expectNotFound(await loadSpecLockfile({ good: 'main', projectFolderPath: repositoryPath }), {
      message: `The commit ${commit.slice(0, 7)} holds no rattlebell.lock in the project folder ${repositoryPath}.`,
      fix:
        'Name a commit that holds one: `git log -- rattlebell.lock` in the project folder lists the commits that changed it. `--good` takes the path of an earlier rattlebell.lock too.',
    });
  });

  it('quotes what git wrote when it ended another way', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const env = { PATH: await createSpecProgram('git', 'echo "fatal: detected dubious ownership" >&2; exit 128') };

    expectNotFound(await loadSpecLockfile({ good: 'main', projectFolderPath: folderPath, env: env }), {
      message:
        `"main" is no file, and \`git rev-parse\`, which was to read it as a commit in ${folderPath}, exited with the code 128. It wrote "fatal: detected dubious ownership".`,
      fix:
        'Mend what git names, then run the same command again. Without git, `--good` takes the path of an earlier rattlebell.lock too.',
    });
  });

  const damagedFix = 'Name another commit, or the path of another lockfile, with `--good`.';
  const otherFormatFix =
    'Name another commit, or the path of another lockfile, with `--good`, one in a format this bell reads. For a lockfile of a newer bell, update bell instead.';

  it.each([
    { title: 'no JSON', text: '{ "formatVersion": 2,', fault: 'is not JSON: ', fix: damagedFix },
    {
      title: 'JSON the schema refuses',
      text: '{ "formatVersion": 2, "packages": [] }',
      fault: 'does not match the lockfile format: packages: ',
      fix: damagedFix,
    },
    {
      title: 'an older format',
      text: '{ "formatVersion": 1, "packages": {} }',
      fault: 'has the format 1, ',
      fix: otherFormatFix,
    },
    {
      title: 'a newer format',
      text: '{ "formatVersion": 4, "packages": {} }',
      fault: 'has the format 4, ',
      fix: otherFormatFix,
    },
  ])('refuses $title from a file and from a commit, with a fix for an earlier lockfile', async (testCase) =>
  {
    const repositoryPath = await createSpecRepository();
    const commit = await createSpecCommit(repositoryPath, { 'rattlebell.lock': testCase.text });
    const filePath = join(repositoryPath, 'rattlebell.lock');
    const sources = [
      { good: 'rattlebell.lock', lockfileText: filePath },
      { good: 'main', lockfileText: `rattlebell.lock of the commit ${commit.slice(0, 7)}` },
    ];

    for (const source of sources)
    {
      const error = getSpecError(await loadSpecLockfile({ good: source.good, projectFolderPath: repositoryPath }));

      expect(error.code).toBe('invalid-lockfile');
      expect(error.message.startsWith(`${source.lockfileText} ${testCase.fault}`)).toBe(true);
      expect(error.fix).toBe(testCase.fix);
    }
  });
});
