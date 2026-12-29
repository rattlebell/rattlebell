import { delimiter, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { OfflineRun } from '../lib/offline.ts';
import type { RunningScript } from '../resolve/running-scripts.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { scriptNameSchema } from '@rattlebell/contract/names';

import { readProcessEnvironment } from '../lib/process-environment.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext, listSpecProgramLines, SPEC_SUPPORTED_HOST } from '../testing/command-context.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { runScript } from './script-run.ts';

const OTHER_REGISTRY_URL = 'https://registry.example.com';

const POSIX_PATH_VARIABLE = '/usr/bin:/bin';

type SpecShellWay = {
  title: string;
  platform: string;
  createPathVariable: () => Promise<string>;
};

// On Windows the shell of the PATH of this process, such as the one of Git for Windows.
const ownShellWay: SpecShellWay = {
  title: `the shell of ${process.platform}`,
  platform: process.platform,
  createPathVariable: () =>
  {
    return Promise.resolve(
      process.platform === 'win32' ? readProcessEnvironment()['PATH'] ?? '' : POSIX_PATH_VARIABLE,
    );
  },
};

const fakeWindowsShellWay: SpecShellWay = {
  title: 'the sh.exe of a Windows a spec plays',
  platform: 'win32',
  createPathVariable: async () =>
  {
    return [await createSpecProgram('sh.exe', 'exec /bin/sh "$@"'), POSIX_PATH_VARIABLE].join(delimiter);
  },
};

const shellWays = process.platform === 'win32' ? [ownShellWay] : [ownShellWay, fakeWindowsShellWay];

type SpecScriptRun = {
  end: BellResult<UnboundedProcessEnd>;
  lines: string[];
  runningScripts: RunningScript[];
};

const runSpecScript = async (params: {
  shellWay: SpecShellWay;
  command: string;
  programArguments?: string[];
  env?: Record<string, string>;
  registryUrl?: string;
  offline?: OfflineRun;
  projectFolderPath?: string;
}): Promise<SpecScriptRun> =>
{
  const projectFolderPath = params.projectFolderPath ?? await createTemporaryFolder();
  const runningScripts: RunningScript[] = [
    { projectFolderPath: projectFolderPath, name: scriptNameSchema.parse('dev'), isInterruptShared: true },
  ];
  const { context, reportedEvents } = buildFakeRegistrySpecContext({
    env: { PATH: await params.shellWay.createPathVariable(), ...params.env },
    host: { ...SPEC_SUPPORTED_HOST, platform: params.shellWay.platform },
    registryUrl: params.registryUrl ?? DEFAULT_REGISTRY_URL,
  });
  const end = await runScript({
    context: { ...context, offline: params.offline ?? null },
    projectFolderPath: projectFolderPath,
    commandText: 'bell run dev',
    command: params.command,
    programArguments: params.programArguments ?? [],
    runningScripts: runningScripts,
  });

  return {
    end: end,
    lines: listSpecProgramLines(reportedEvents),
    runningScripts: runningScripts,
  };
};

describe.each(shellWays)('runScript in $title', (shellWay) =>
{
  it('hands each argument to the last command as it was typed', async () =>
  {
    const programArguments = [
      'a b',
      `it's "so"`,
      '$HOME',
      ';echo no',
      '',
      '*',
      '--json',
      '^2.1.0',
      '%PATH%',
      'C:\\work\\',
      '\\"',
    ];

    const { lines } = await runSpecScript({
      shellWay: shellWay,
      command: `echo first && printf '<%s>\\n'`,
      programArguments: programArguments,
    });

    expect(lines).toEqual(['first', ...programArguments.map((argument) => `<${argument}>`)]);
  });

  it.each([
    { command: `printf '<%s>\\n' "$@"`, programArguments: ['x'], lines: ['<x>'] },
    { command: `set -- a b; printf '<%s>\\n' "$@"`, programArguments: ['c'], lines: ['<a>', '<b>', '<c>'] },
  ])('leaves the parameters of the shell to the command $command', async (testCase) =>
  {
    const { lines } = await runSpecScript({
      shellWay: shellWay,
      command: testCase.command,
      programArguments: testCase.programArguments,
    });

    expect(lines).toEqual(testCase.lines);
  });

  it.each([
    { title: 'reaches the command as it was typed', command: `printf '<%s>\\n'`, lines: ['<x', 'echo ran #>'] },
    { title: 'runs nothing behind a comment', command: 'echo first # note', lines: ['first'] },
  ])('takes an argument of two lines, which $title', async ({ command, lines }) =>
  {
    const run = await runSpecScript({
      shellWay: shellWay,
      command: command,
      programArguments: ['x\necho ran #'],
    });

    expect(run.lines).toEqual(lines);
  });

  it('answers the end of the command', async () =>
  {
    const { end } = await runSpecScript({ shellWay: shellWay, command: 'exit 7' });

    expect(getSpecValue(end)).toEqual({ kind: 'exited', exitCode: 7 });
  });

  it('gives the command every variable of the shell but the one the launcher set for this call', async () =>
  {
    const { lines, runningScripts } = await runSpecScript({
      shellWay: shellWay,
      command: 'env',
      env: {
        PORT: '8000',
        RATTLEBELL_TOKEN: 'bell_ci_spec',
        RATTLEBELL_CALLED_AS: 'b',
        RATTLEBELL_RUNNING_SCRIPTS: '[]',
      },
    });

    expect(lines).toContain('PORT=8000');
    expect(lines.filter((line) => line.startsWith('RATTLEBELL_')).toSorted()).toEqual([
      `RATTLEBELL_RUNNING_SCRIPTS=${JSON.stringify(runningScripts)}`,
      'RATTLEBELL_TOKEN=bell_ci_spec',
    ]);
  });

  it.each([
    { title: 'the option names', registryUrl: OTHER_REGISTRY_URL, env: {} },
    {
      title: 'the option names over the one of the shell',
      registryUrl: DEFAULT_REGISTRY_URL,
      env: { RATTLEBELL_REGISTRY: OTHER_REGISTRY_URL },
    },
  ])('hands on the registry $title', async ({ registryUrl, env }) =>
  {
    const { lines } = await runSpecScript({
      shellWay: shellWay,
      command: 'env',
      registryUrl: registryUrl,
      env: env,
    });

    expect(lines).toContain(`RATTLEBELL_REGISTRY=${registryUrl}`);
  });

  it('hands on a run offline, over a variable that says otherwise', async () =>
  {
    const { lines } = await runSpecScript({
      shellWay: shellWay,
      command: 'env',
      offline: specOfflineRun,
      env: { RATTLEBELL_OFFLINE: '0' },
    });

    expect(lines).toContain('RATTLEBELL_OFFLINE=1');
  });

  it('hands on no RATTLEBELL_OFFLINE of the shell in a run with the network', async () =>
  {
    const { lines } = await runSpecScript({
      shellWay: shellWay,
      command: 'env',
      env: { RATTLEBELL_OFFLINE: '1' },
    });

    expect(lines.filter((line) => line.startsWith('RATTLEBELL_OFFLINE'))).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('runScript in /bin/sh', () =>
{
  // The comment swallows the arguments in the text of the command, so the count is the one of the parameters.
  it.each([
    { title: 'in the text up to 128 KiB with its closing zero byte', textByteCount: 128 * 1024 - 1, line: '0' },
    { title: 'beside the text above it', textByteCount: 128 * 1024, line: '1' },
  ])('hands the arguments over $title, counted in bytes', async ({ textByteCount, line }) =>
  {
    const command = 'echo $# #';
    const wideText = '€'.repeat(4000);
    const quotedByteCount = textByteCount - Buffer.byteLength(`${command} ''`);
    const argument = wideText + 'a'.repeat(quotedByteCount - Buffer.byteLength(wideText));

    const { end, lines } = await runSpecScript({
      shellWay: ownShellWay,
      command: command,
      programArguments: [argument],
    });

    expect(getSpecValue(end)).toEqual({ kind: 'exited', exitCode: 0 });
    expect(lines).toEqual([line]);
  });

  it('starts with more arguments than Linux takes as one text', async () =>
  {
    const { end, lines } = await runSpecScript({
      shellWay: ownShellWay,
      command: `/bin/sh -c 'echo $#' sh`,
      programArguments: Array.from({ length: 4000 }, () => 'a'.repeat(40)),
    });

    expect(getSpecValue(end)).toEqual({ kind: 'exited', exitCode: 0 });
    expect(lines).toEqual(['4000']);
  });

  it('says where a script runs when the system starts no shell', async () =>
  {
    const projectFolderPath = join(await createTemporaryFolder(), 'missing');
    const { end } = await runSpecScript({
      shellWay: ownShellWay,
      command: 'echo hi',
      projectFolderPath: projectFolderPath,
    });

    expect(getSpecError(end)).toEqual({
      code: 'host-unsupported',
      message: 'The system refused to start /bin/sh: ENOENT.',
      fix:
        `A script runs in /bin/sh, in the folder ${projectFolderPath}. Make sure that both are there and that you may use them, then run \`bell run dev\` again.`,
    });
  });
});

describe('runScript on Windows', () =>
{
  it('starts nothing without a shell on the PATH', async () =>
  {
    const emptyFolderPath = await createTemporaryFolder();
    const { end, lines } = await runSpecScript({
      shellWay: {
        title: 'no shell',
        platform: 'win32',
        createPathVariable: () => Promise.resolve(emptyFolderPath),
      },
      command: 'echo hi',
    });

    expect(getSpecError(end).code).toBe('host-unsupported');
    expect(getSpecError(end).fix).toContain('Install Git for Windows');
    expect(lines).toEqual([]);
  });

  it('starts nothing for more than a variable holds', async () =>
  {
    const { end, lines } = await runSpecScript({
      shellWay: process.platform === 'win32' ? ownShellWay : fakeWindowsShellWay,
      command: 'echo hi',
      programArguments: ['a'.repeat(33_000)],
    });

    expect(getSpecError(end).code).toBe('invalid-request');
    expect(lines).toEqual([]);
  });
});
