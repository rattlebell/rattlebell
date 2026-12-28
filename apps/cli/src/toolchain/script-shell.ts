import type { PlatformPath } from 'node:path';

import { stat } from 'node:fs/promises';
import path from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { listAbsolutePathFolders } from '../lib/process-environment.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';

type ScriptShellPosix = {
  kind: 'posix';
  path: string;
};

type ScriptShellWindows = {
  kind: 'windows';
  path: string;
};

// The shell that runs a script. Both read the language of a POSIX shell; the kind says how the command reaches it.
export type ScriptShell = ScriptShellPosix | ScriptShellWindows;

type WindowsShellCandidate = {
  shellPath: string;
  // The file whose folder makes the shell one of Git for Windows; null for a shell that counts by itself.
  gitPath: string | null;
};

type ShellStart = {
  command: string[];
  env: Record<string, string>;
};

const POSIX_SHELL_PATH = '/bin/sh';

// Of one argument of a process: 128 KiB, of which its closing zero byte takes one.
const LINUX_ARGUMENT_MAX_BYTES = 128 * 1024 - 1;

// Of one variable of a process: 32,767 characters, of which its closing zero takes one.
const WINDOWS_VARIABLE_MAX_LENGTH = 32_767 - 1;

const SCRIPT_COMMAND_VARIABLE = 'RATTLEBELL_SCRIPT_COMMAND';

// Node.js, the runtime of Git for Windows, and the one of Microsoft split a command line by different rules, so the
// text on it never varies and holds nothing they read apart. The script does not see the variable.
const WINDOWS_SHELL_TEXT = `eval "unset ${SCRIPT_COMMAND_VARIABLE}; $${SCRIPT_COMMAND_VARIABLE}"`;

// In the order they count. With its default PATH, Git for Windows puts its folder `cmd` there, which holds git.exe, and
// not the folder `bin` beside it, which holds the shell.
export const listWindowsShellCandidates = (pathVariable: string, pathRules: PlatformPath): WindowsShellCandidate[] =>
{
  return listAbsolutePathFolders(pathVariable, pathRules).flatMap((folderPath) => [
    { shellPath: pathRules.join(folderPath, 'sh.exe'), gitPath: null },
    {
      shellPath: pathRules.join(folderPath, '..', 'bin', 'sh.exe'),
      gitPath: pathRules.join(folderPath, 'git.exe'),
    },
  ]);
};

const isFilePresent = async (filePath: string): Promise<boolean> =>
{
  const stats = await attemptSystemCall(() => stat(filePath));

  return stats.success && stats.value.isFile();
};

export const findScriptShell = async (params: {
  platform: string;
  pathVariable: string;
  // The call of bell, such as "bell run dev".
  commandText: string;
}): Promise<BellResult<ScriptShell>> =>
{
  if (params.platform !== 'win32')
  {
    return { success: true, value: { kind: 'posix', path: POSIX_SHELL_PATH } };
  }

  for (const candidate of listWindowsShellCandidates(params.pathVariable, path))
  {
    const isCounted = candidate.gitPath === null || await isFilePresent(candidate.gitPath);

    if (isCounted && await isFilePresent(candidate.shellPath))
    {
      return { success: true, value: { kind: 'windows', path: candidate.shellPath } };
    }
  }

  return {
    success: false,
    error: {
      code: 'host-unsupported',
      message:
        `${params.commandText} cannot run the script here: a script is a line of a POSIX shell, and the PATH holds none, neither a sh.exe nor the git.exe of Git for Windows, which brings one.`,
      fix:
        `Install Git for Windows from https://git-scm.com, open a new terminal, then run \`${params.commandText}\` again.`,
    },
  };
};

const joinCommandLine = (command: string, programArguments: string[]): string =>
{
  return [command, ...programArguments.map(quotePosixShellText)].join(' ');
};

// What follows `sh -c`: the command with each argument quoted behind it.
const buildPosixShellArguments = (command: string, programArguments: string[]): string[] =>
{
  const commandLine = joinCommandLine(command, programArguments);
  // Behind a command that ends in a comment, the shell would run the second line of an argument.
  const fitsOneLine = !commandLine.includes('\n');
  const fitsLinuxArgument = Buffer.byteLength(commandLine) <= LINUX_ARGUMENT_MAX_BYTES;

  // Beside the command, the arguments are the ones of the shell, which costs a command that reads or sets `$@` itself
  // its meaning.
  return fitsOneLine && fitsLinuxArgument
    ? [commandLine]
    : [`${command} "$@"`, POSIX_SHELL_PATH, ...programArguments];
};

const buildWindowsScriptText = (command: string, programArguments: string[]): string =>
{
  const commandLine = joinCommandLine(command, programArguments);

  // As in buildPosixShellArguments, an argument of several lines becomes one of the shell.
  return commandLine.includes('\n')
    ? `${joinCommandLine('set --', programArguments)}\n${command} "$@"`
    : commandLine;
};

// How the shell starts with the command of a script and the arguments behind it.
export const buildShellStart = (params: {
  shell: ScriptShell;
  // One line, as rattlebell.json holds it.
  command: string;
  programArguments: string[];
  env: Record<string, string>;
}): BellResult<ShellStart> =>
{
  switch (params.shell.kind)
  {
    case 'posix':
    {
      const shellArguments = buildPosixShellArguments(params.command, params.programArguments);

      return {
        success: true,
        value: { command: [params.shell.path, '-c', ...shellArguments], env: params.env },
      };
    }
    case 'windows':
    {
      const scriptText = buildWindowsScriptText(params.command, params.programArguments);

      if (scriptText.length > WINDOWS_VARIABLE_MAX_LENGTH)
      {
        return {
          success: false,
          error: {
            code: 'invalid-request',
            message:
              `The script with its arguments is ${scriptText.length} characters long, and Windows hands over at most ${WINDOWS_VARIABLE_MAX_LENGTH}.`,
            fix: 'Pass fewer arguments, or write them into a file and pass its name, where the script takes one.',
          },
        };
      }

      return {
        success: true,
        value: {
          command: [params.shell.path, '-c', WINDOWS_SHELL_TEXT],
          env: { ...params.env, [SCRIPT_COMMAND_VARIABLE]: scriptText },
        },
      };
    }
  }
};
