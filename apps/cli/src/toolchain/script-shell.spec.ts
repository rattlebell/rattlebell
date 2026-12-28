import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join, win32 } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ScriptShell } from './script-shell.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildShellStart, findScriptShell, listWindowsShellCandidates } from './script-shell.ts';

const windowsShell: ScriptShell = { kind: 'windows', path: 'C:\\Program Files\\Git\\bin\\sh.exe' };

const WINDOWS_SHELL_TEXT = 'eval "unset RATTLEBELL_SCRIPT_COMMAND; $RATTLEBELL_SCRIPT_COMMAND"';

// A fresh folder that holds an empty file at each of the paths.
const createFolderWithFiles = async (relativeFilePaths: string[]): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  for (const relativeFilePath of relativeFilePaths)
  {
    const filePath = join(folderPath, relativeFilePath);

    await mkdir(join(filePath, '..'), { recursive: true });
    await writeFile(filePath, '');
  }

  return folderPath;
};

describe('listWindowsShellCandidates', () =>
{
  it('names the shell in each folder and the one beside a git.exe, and none of an empty or a relative entry', () =>
  {
    const pathVariable = 'C:\\tools;;tools;.;C:\\Program Files\\Git\\cmd';

    expect(listWindowsShellCandidates(pathVariable, win32)).toEqual([
      { shellPath: 'C:\\tools\\sh.exe', gitPath: null },
      { shellPath: 'C:\\bin\\sh.exe', gitPath: 'C:\\tools\\git.exe' },
      { shellPath: 'C:\\Program Files\\Git\\cmd\\sh.exe', gitPath: null },
      { shellPath: 'C:\\Program Files\\Git\\bin\\sh.exe', gitPath: 'C:\\Program Files\\Git\\cmd\\git.exe' },
    ]);
  });
});

describe('findScriptShell', () =>
{
  const findWindowsShell = (folderPaths: string[]): ReturnType<typeof findScriptShell> =>
  {
    return findScriptShell({
      platform: 'win32',
      pathVariable: folderPaths.join(delimiter),
      commandText: 'bell run dev',
    });
  };

  it.each(['linux', 'darwin'])('takes /bin/sh on %s', async (platform) =>
  {
    const shell = await findScriptShell({ platform: platform, pathVariable: '', commandText: 'bell run dev' });

    expect(getSpecValue(shell)).toEqual({ kind: 'posix', path: '/bin/sh' });
  });

  it('takes the first sh.exe of the PATH on Windows', async () =>
  {
    const emptyFolderPath = await createTemporaryFolder();
    const firstFolderPath = await createFolderWithFiles(['sh.exe']);
    const secondFolderPath = await createFolderWithFiles(['sh.exe']);

    expect(getSpecValue(await findWindowsShell([emptyFolderPath, firstFolderPath, secondFolderPath]))).toEqual({
      kind: 'windows',
      path: join(firstFolderPath, 'sh.exe'),
    });
  });

  it('takes the shell of Git for Windows, whose folder with git.exe alone is on the PATH', async () =>
  {
    const gitFolderPath = await createFolderWithFiles(['cmd/git.exe', 'bin/sh.exe']);

    expect(getSpecValue(await findWindowsShell([join(gitFolderPath, 'cmd')]))).toEqual({
      kind: 'windows',
      path: join(gitFolderPath, 'bin', 'sh.exe'),
    });
  });

  it('answers host-unsupported where the PATH leads to no shell', async () =>
  {
    const withoutGitPath = await createFolderWithFiles(['tools/other.exe', 'bin/sh.exe']);
    const withoutShellPath = await createFolderWithFiles(['cmd/git.exe']);
    const withFolderPath = await createFolderWithFiles(['sh.exe/file']);

    const shell = await findWindowsShell([
      join(withoutGitPath, 'tools'),
      join(withoutShellPath, 'cmd'),
      withFolderPath,
    ]);

    expect(getSpecError(shell)).toEqual({
      code: 'host-unsupported',
      message:
        'bell run dev cannot run the script here: a script is a line of a POSIX shell, and the PATH holds none, neither a sh.exe nor the git.exe of Git for Windows, which brings one.',
      fix: 'Install Git for Windows from https://git-scm.com, open a new terminal, then run `bell run dev` again.',
    });
  });
});

describe('buildShellStart', () =>
{
  it('hands the command and its arguments to a POSIX shell on the command line', () =>
  {
    const start = buildShellStart({
      shell: { kind: 'posix', path: '/bin/sh' },
      command: 'echo hi',
      programArguments: ['a b'],
      env: { PORT: '8000' },
    });

    expect(getSpecValue(start)).toEqual({ command: ['/bin/sh', '-c', `echo hi 'a b'`], env: { PORT: '8000' } });
  });

  it.each([
    { title: 'one line', programArguments: ['a b', `it's`], scriptText: `echo hi 'a b' 'it'\\''s'` },
    {
      title: 'an argument of two lines',
      programArguments: ['x\ny', 'z'],
      scriptText: `set -- 'x\ny' 'z'\necho hi "$@"`,
    },
  ])('hands $title over in a variable on Windows, behind a text that never varies', (testCase) =>
  {
    const start = buildShellStart({
      shell: windowsShell,
      command: 'echo hi',
      programArguments: testCase.programArguments,
      env: { PORT: '8000' },
    });

    expect(getSpecValue(start)).toEqual({
      command: [windowsShell.path, '-c', WINDOWS_SHELL_TEXT],
      env: { PORT: '8000', RATTLEBELL_SCRIPT_COMMAND: testCase.scriptText },
    });
  });

  it('refuses what is longer than a variable of Windows, and takes what just fits', () =>
  {
    const buildStartOfLength = (scriptLength: number): ReturnType<typeof buildShellStart> =>
    {
      const argument = 'a'.repeat(scriptLength - `echo ''`.length);

      return buildShellStart({ shell: windowsShell, command: 'echo', programArguments: [argument], env: {} });
    };

    expect(buildStartOfLength(32_766).success).toBe(true);
    expect(getSpecError(buildStartOfLength(32_767))).toEqual({
      code: 'invalid-request',
      message: 'The script with its arguments is 32767 characters long, and Windows hands over at most 32766.',
      fix: 'Pass fewer arguments, or write them into a file and pass its name, where the script takes one.',
    });
  });
});
