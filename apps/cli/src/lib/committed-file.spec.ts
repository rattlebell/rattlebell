import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import type { CommittedFile } from './committed-file.ts';

import { createSpecCommit, createSpecRepository, runSpecGit, specGitEnvironment } from '../testing/git-repository.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadCommittedFile } from './committed-file.ts';

const loadSpecFile = (params: {
  folderPath: string;
  commitName: string;
  // Left out, specGitEnvironment.
  env?: Record<string, string>;
}): Promise<CommittedFile> =>
{
  return loadCommittedFile({ env: specGitEnvironment, ...params, fileName: 'file.txt' });
};

describe('loadCommittedFile', () =>
{
  it('reads the file by the id, a short id, a branch, a tag, a commit before another, and words of a message', async () =>
  {
    const repositoryPath = await createSpecRepository();

    await createSpecCommit(repositoryPath, { 'file.txt': 'first\nline\n' });
    runSpecGit(repositoryPath, ['commit', '--amend', '--quiet', '--message', 'fix: words of the first']);

    const first = runSpecGit(repositoryPath, ['rev-parse', 'HEAD']);

    runSpecGit(repositoryPath, ['branch', 'release/next']);
    runSpecGit(repositoryPath, ['tag', '--annotate', '--message', 'a tag', 'v1']);
    await createSpecCommit(repositoryPath, { 'file.txt': 'second\n' });

    for (const commitName of [first, first.slice(0, 7), 'release/next', 'v1', 'HEAD~1', ':/words of the first'])
    {
      expect(await loadSpecFile({ folderPath: repositoryPath, commitName: commitName })).toEqual({
        kind: 'found',
        commit: first,
        text: 'first\nline\n',
      });
    }
  });

  it('answers the text of the commit unchanged, whatever ends its lines', async () =>
  {
    const repositoryPath = await createSpecRepository();
    const text = 'one\r\ntwo\u2028three\u2029four\n\nfive';

    await createSpecCommit(repositoryPath, { 'file.txt': text });

    expect(await loadSpecFile({ folderPath: repositoryPath, commitName: 'HEAD' })).toMatchObject({ text: text });
  });

  it('reads the file of the folder, not the one of the repository', async () =>
  {
    const repositoryPath = await createSpecRepository();
    const commit = await createSpecCommit(repositoryPath, { 'file.txt': 'root', 'apps/app/file.txt': 'app' });

    const file = await loadSpecFile({ folderPath: join(repositoryPath, 'apps', 'app'), commitName: 'main' });

    expect(file).toEqual({
      kind: 'found',
      commit: commit,
      text: 'app',
    });
  });

  it('takes the repository of the folder, whatever repository the environment names, as that of a hook does', async () =>
  {
    const repositoryPath = await createSpecRepository();
    const otherRepositoryPath = await createSpecRepository();

    await createSpecCommit(repositoryPath, { 'file.txt': 'root', 'app/file.txt': 'app' });

    const repositoryVariables: Record<string, string>[] = [
      { GIT_DIR: join(repositoryPath, '.git') },
      { GIT_DIR: join(otherRepositoryPath, '.git'), GIT_WORK_TREE: otherRepositoryPath },
      { GIT_COMMON_DIR: join(otherRepositoryPath, '.git') },
    ];

    for (const variables of repositoryVariables)
    {
      const file = await loadSpecFile({
        folderPath: join(repositoryPath, 'app'),
        commitName: 'main',
        env: { ...specGitEnvironment, ...variables },
      });

      expect(file).toMatchObject({ kind: 'found', text: 'app' });
    }
  });

  it.each([
    'missing',
    '--help',
    '--all',
    '-h',
    '^main',
    'main:',
    'main:file.txt',
    'main..main',
    'main other',
    '^{commit}',
    ':/words of no message',
    'f'.repeat(40),
  ])('answers commit-unknown for the name "%s"', async (commitName) =>
  {
    const repositoryPath = await createSpecRepository();

    await createSpecCommit(repositoryPath, { 'file.txt': 'text' });

    expect(await loadSpecFile({ folderPath: repositoryPath, commitName: commitName })).toEqual({
      kind: 'commit-unknown',
    });
  });

  it('answers commit-unknown in a repository without a commit', async () =>
  {
    const folderPath = await createSpecRepository();

    expect(await loadSpecFile({ folderPath: folderPath, commitName: 'HEAD' })).toEqual({ kind: 'commit-unknown' });
  });

  it('answers file-missing with the commit where the folder holds the file elsewhere alone', async () =>
  {
    const repositoryPath = await createSpecRepository();
    const commit = await createSpecCommit(repositoryPath, { 'other.txt': 'text' });

    await createSpecCommit(repositoryPath, { 'app/file.txt': 'text' });

    expect(await loadSpecFile({ folderPath: repositoryPath, commitName: 'HEAD' }))
      .toMatchObject({ kind: 'file-missing' });
    expect(await loadSpecFile({ folderPath: join(repositoryPath, 'app'), commitName: 'HEAD~1' }))
      .toEqual({ kind: 'file-missing', commit: commit });
  });

  it('answers git-failed, not file-missing, for a file whose object the repository lacks', async () =>
  {
    const repositoryPath = await createSpecRepository();

    await createSpecCommit(repositoryPath, { 'file.txt': 'text' });

    const blob = runSpecGit(repositoryPath, ['rev-parse', 'HEAD:file.txt']);

    await rm(join(repositoryPath, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });

    expect(await loadSpecFile({ folderPath: repositoryPath, commitName: 'HEAD' })).toMatchObject({
      kind: 'git-failed',
      commandText: 'git cat-file',
      outcome: { kind: 'exited', exitCode: 128 },
    });
  });

  it('answers no-repository for a folder outside of any', async () =>
  {
    const folderPath = await createTemporaryFolder();

    expect(await loadSpecFile({ folderPath: folderPath, commitName: 'HEAD' })).toEqual({ kind: 'no-repository' });
  });

  it('answers git-missing for a PATH without git', async () =>
  {
    const file = await loadSpecFile({
      folderPath: await createSpecRepository(),
      commitName: 'HEAD',
      env: { PATH: await createTemporaryFolder() },
    });

    expect(file).toEqual({ kind: 'git-missing' });
  });

  it('answers git-failed with what git wrote for a refusal of the repository', async () =>
  {
    const programFolderPath = await createSpecProgram(
      'git',
      `echo "fatal: detected dubious ownership in repository at '/work'" >&2
exit 128`,
    );

    const file = await loadSpecFile({
      folderPath: await createTemporaryFolder(),
      commitName: 'HEAD',
      env: { PATH: programFolderPath },
    });

    expect(file).toEqual({
      kind: 'git-failed',
      commandText: 'git rev-parse',
      outcome: { kind: 'exited', exitCode: 128 },
      errorLines: ["fatal: detected dubious ownership in repository at '/work'"],
    });
  });

  it('hands git the variables that keep it from a write and a translation, and none of bell', async () =>
  {
    const programFolderPath = await createSpecProgram(
      'git',
      `echo "$LC_ALL $GIT_NO_LAZY_FETCH $GIT_OPTIONAL_LOCKS \${RATTLEBELL_TOKEN:-unset}" >&2
exit 2`,
    );

    const file = await loadSpecFile({
      folderPath: await createTemporaryFolder(),
      commitName: 'HEAD',
      env: { PATH: programFolderPath, LC_ALL: 'de_DE.UTF-8', RATTLEBELL_TOKEN: 'secret' },
    });

    expect(file).toMatchObject({ errorLines: ['C 1 0 unset'] });
  });

  it('leaves the working tree, the index, and the refs as they are', async () =>
  {
    const repositoryPath = await createSpecRepository();

    await createSpecCommit(repositoryPath, { 'file.txt': 'first' });
    await createSpecCommit(repositoryPath, { 'file.txt': 'second' });

    const loadState = async (): Promise<unknown> =>
    {
      return {
        file: await readFile(join(repositoryPath, 'file.txt'), 'utf8'),
        index: await readFile(join(repositoryPath, '.git', 'index'), 'hex'),
        head: await readFile(join(repositoryPath, '.git', 'HEAD'), 'utf8'),
        refs: runSpecGit(repositoryPath, ['for-each-ref']),
        objects: runSpecGit(repositoryPath, ['count-objects', '--verbose']),
      };
    };
    const before = await loadState();

    expect(await loadSpecFile({ folderPath: repositoryPath, commitName: 'HEAD~1' }))
      .toMatchObject({ kind: 'found', text: 'first' });
    expect(await loadState()).toEqual(before);
  });
});
