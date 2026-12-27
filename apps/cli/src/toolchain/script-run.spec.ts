import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { RunningScript } from '../resolve/running-scripts.ts';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { scriptNameSchema } from '@rattlebell/contract/names';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext, listSpecProgramLines } from '../testing/command-context.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { runScript } from './script-run.ts';

const OTHER_REGISTRY_URL = 'https://registry.example.com';

type SpecScriptRun = {
  end: BellResult<UnboundedProcessEnd>;
  lines: string[];
  runningScripts: RunningScript[];
};

const runSpecScript = async (params: {
  command: string;
  programArguments?: string[];
  env?: Record<string, string>;
  registryUrl?: string;
  projectFolderPath?: string;
}): Promise<SpecScriptRun> =>
{
  const projectFolderPath = params.projectFolderPath ?? await createTemporaryFolder();
  const runningScripts: RunningScript[] = [
    { projectFolderPath: projectFolderPath, name: scriptNameSchema.parse('dev'), isGroupSignaled: true },
  ];
  const { context, reportedEvents } = buildFakeRegistrySpecContext({
    env: { PATH: '/usr/bin:/bin', ...params.env },
    registryUrl: params.registryUrl ?? DEFAULT_REGISTRY_URL,
  });
  const end = await runScript({
    context: context,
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

describe('runScript', () =>
{
  it('hands each argument to the last command as it was typed', async () =>
  {
    const programArguments = ['a b', `it's "so"`, '$HOME', ';echo no', '', '*', '--json'];

    const { lines } = await runSpecScript({
      command: `echo first && printf '<%s>\\n'`,
      programArguments: programArguments,
    });

    expect(lines).toEqual(['first', ...programArguments.map((argument) => `<${argument}>`)]);
  });

  it('starts with more arguments than Linux takes as one text', async () =>
  {
    const { end, lines } = await runSpecScript({
      command: `/bin/sh -c 'echo $#' sh`,
      programArguments: Array.from({ length: 4000 }, () => 'a'.repeat(40)),
    });

    expect(getSpecValue(end)).toEqual({ kind: 'exited', exitCode: 0 });
    expect(lines).toEqual(['4000']);
  });

  it('answers the end of the command', async () =>
  {
    expect(getSpecValue((await runSpecScript({ command: 'exit 7' })).end)).toEqual({ kind: 'exited', exitCode: 7 });
  });

  it('gives the command every variable of the shell but the one the launcher set for this call', async () =>
  {
    const { lines, runningScripts } = await runSpecScript({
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
    const { lines } = await runSpecScript({ command: 'env', registryUrl: registryUrl, env: env });

    expect(lines).toContain(`RATTLEBELL_REGISTRY=${registryUrl}`);
  });

  it('says where a script runs when the system starts no shell', async () =>
  {
    const { end } = await runSpecScript({
      command: 'echo hi',
      projectFolderPath: join(await createTemporaryFolder(), 'missing'),
    });

    expect(getSpecError(end)).toEqual({
      code: 'host-unsupported',
      message: 'The system refused to start /bin/sh: ENOENT.',
      fix:
        'A script runs in /bin/sh, which macOS and Linux have and Windows has not. Run `bell run dev` on one of them.',
    });
  });
});
