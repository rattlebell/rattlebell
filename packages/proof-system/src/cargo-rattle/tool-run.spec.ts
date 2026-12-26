import type { ToolRunParams } from './tool-run.ts';

import { describe, expect, it } from 'vitest';

import { getToolFolders } from './project-folder.ts';
import { buildSampleToolchain } from './sample-runs.fixtures.ts';
import { runTool } from './tool-run.ts';

const buildSpecParams = (startTool: ToolRunParams['host']['startTool']): Parameters<typeof runTool>[0] =>
{
  return {
    host: { pythonPath: '/usr/bin/python3', pathVariable: '/usr/bin:/bin', startTool: startTool },
    toolchain: buildSampleToolchain('/toolchain'),
    folders: getToolFolders('/work'),
    toolArguments: ['check', '--warnings', 'allow'],
    timeoutSeconds: 60,
    reportLine: () =>
    {
      // No case reads it.
    },
    takeOutputLine: () =>
    {
      // No case reads it.
    },
  };
};

describe('runTool', () =>
{
  it('starts the tool of the toolchain offline, with every folder it reads or writes and no variable of this process', async () =>
  {
    const starts: unknown[] = [];

    await runTool(buildSpecParams((params) =>
    {
      starts.push(params);

      return Promise.resolve({ kind: 'exited', exitCode: 0 });
    }));

    expect(starts).toEqual([{
      onLine: expect.any(Function) as unknown,
      command: [
        '/usr/bin/python3',
        '-I',
        '/toolchain/cargo-rattle',
        'check',
        '--warnings',
        'allow',
        '--offline',
        '--compiler',
        '/toolchain',
        '--target-dir',
        '/work/target',
      ],
      folderPath: '/work/project',
      env: { PATH: '/usr/bin:/bin', HOME: '/work/home', TMPDIR: '/work/temporary', LANG: 'C.UTF-8' },
      readFolderPaths: ['/toolchain'],
      writtenFolderPaths: ['/work'],
      timeout: { afterMs: 60_000, graceMs: 2000 },
    }]);
  });

  it('runs without a bound where the run has none', async () =>
  {
    const timeouts: unknown[] = [];

    await runTool({
      ...buildSpecParams((params) =>
      {
        timeouts.push(params.timeout);

        return Promise.resolve({ kind: 'exited', exitCode: 0 });
      }),
      timeoutSeconds: null,
    });

    expect(timeouts).toEqual([null]);
  });

  it('fails where the interpreter does not start', async () =>
  {
    const run = await runTool(buildSpecParams(() => Promise.resolve({ kind: 'not-started', errorCode: 'ENOENT' })));

    expect(run).toEqual({
      success: false,
      error: {
        code: 'host-unsupported',
        message:
          'The tool cargo-rattle of the toolchain could not run with /usr/bin/python3: the system answered ENOENT.',
        fix: 'Install Python 3.11 or later where the toolchain runs, then run the same command again.',
      },
    });
  });

  it('fails where the interpreter is too old for the tool', async () =>
  {
    const run = await runTool(buildSpecParams((params) =>
    {
      params.onLine(
        'stderr',
        'cargo-rattle: this needs Python 3.11 or later, and this is Python 3.9.2 (/usr/bin/python3).',
      );

      return Promise.resolve({ kind: 'exited', exitCode: 1 });
    }));

    expect(run).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
  });

  it('keeps the last thousand lines of stderr', async () =>
  {
    const run = await runTool(buildSpecParams((params) =>
    {
      for (let i = 1; i <= 1200; i += 1)
      {
        params.onLine('stderr', `line ${i}`);
      }

      return Promise.resolve({ kind: 'exited', exitCode: 0 });
    }));

    expect(run.success && run.value.errorLines.length).toBe(1000);
    expect(run.success && run.value.errorLines.at(-1)).toBe('line 1200');
  });
});
