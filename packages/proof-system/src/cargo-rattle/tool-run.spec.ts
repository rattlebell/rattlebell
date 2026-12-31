import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError } from '@rattlebell/contract/errors';

import type { ToolReport, ToolReportReader } from './diagnostic-lines.ts';
import type { ContainerFolders } from './tool-places.ts';
import type { StartTool } from './tool-run.ts';

import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildLineReader } from './diagnostic-lines.ts';
import { buildSampleToolchain, specContainerFolders } from './sample-runs.fixtures.ts';
import { runCompiler, runTool, startRunBound } from './tool-run.ts';

const buildSpecParams = (
  runSpecTool: (params: Parameters<StartTool>[0]) => Promise<ChildProcessOutcome>,
  containerFolders: ContainerFolders | null = null,
): Parameters<typeof runTool>[0] =>
{
  return {
    host: {
      pythonPath: '/usr/bin/python3',
      pathVariable: '/usr/bin:/bin',
      containerFolders: containerFolders,
      crateTakerPath: null,
      startTool: async (params) => ({ success: true, value: await runSpecTool(params) }),
    },
    run: { toolchain: buildSampleToolchain('/toolchain'), workFolderPath: '/work' },
    toolArguments: ['check', '--warnings', 'allow'],
    bound: startRunBound(60),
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
  it('starts the tool of the toolchain offline, with its folders below the work folder and no variable of this process', async () =>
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
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/work/home',
        TMPDIR: '/work/temporary',
        LANG: 'C.UTF-8',
      },
      timeout: { afterMs: 60_000, graceMs: 2000 },
      toolchainFolderPath: '/toolchain',
      workFolderPath: '/work',
    }]);
  });

  it('names each folder as a container shows it, and hands on where both stand on this machine', async () =>
  {
    const starts: Parameters<StartTool>[0][] = [];

    await runTool(buildSpecParams((params) =>
    {
      starts.push(params);

      return Promise.resolve({ kind: 'exited', exitCode: 0 });
    }, specContainerFolders));

    expect(starts).toMatchObject([{
      command: [
        '/usr/bin/python3',
        '-I',
        '/in/toolchain/cargo-rattle',
        'check',
        '--warnings',
        'allow',
        '--offline',
        '--compiler',
        '/in/toolchain',
        '--target-dir',
        '/in/work/target',
      ],
      folderPath: '/in/work/project',
      env: { HOME: '/in/work/home', TMPDIR: '/in/work/temporary' },
      toolchainFolderPath: '/toolchain',
      workFolderPath: '/work',
    }]);
  });

  it('starts the command that stands in for the tool, with the arguments of the tool behind it', async () =>
  {
    const commands: string[][] = [];

    await runTool({
      ...buildSpecParams((params) =>
      {
        commands.push(params.command);

        return Promise.resolve({ kind: 'exited', exitCode: 0 });
      }),
      toolCommand: ['/opt/take-crates.py', '/work/built/orders.json'],
    });

    expect(commands).toEqual([[
      '/usr/bin/python3',
      '-I',
      '/opt/take-crates.py',
      '/work/built/orders.json',
      'check',
      '--warnings',
      'allow',
      '--offline',
      '--compiler',
      '/toolchain',
      '--target-dir',
      '/work/target',
    ]]);
  });

  it('hands on what stands behind its own options at the end of the command', async () =>
  {
    const commands: string[][] = [];

    await runTool({
      ...buildSpecParams((params) =>
      {
        commands.push(params.command);

        return Promise.resolve({ kind: 'exited', exitCode: 0 });
      }),
      trailingArguments: ['--include-ignored'],
    });

    expect(commands[0]?.slice(-4)).toEqual(['--target-dir', '/work/target', '--', '--include-ignored']);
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
      bound: startRunBound(null),
    });

    expect(timeouts).toEqual([null]);
  });

  it('gives a later command what the earlier ones left of the bound, and answers its timeout with the whole of it', async () =>
  {
    const timeouts: unknown[] = [];

    const run = await runTool({
      ...buildSpecParams((params) =>
      {
        timeouts.push(params.timeout);

        return Promise.resolve({ kind: 'timed-out', exitCode: null });
      }),
      bound: { timeoutSeconds: 60, startedAtMs: Date.now() - 45_500 },
    });

    expect(timeouts).toEqual([{ afterMs: 15_000, graceMs: 2000 }]);
    expect(run).toEqual({
      success: true,
      value: { end: { kind: 'timed-out', timeoutSeconds: 60 }, errorLines: [] },
    });
  });

  it('starts nothing where the bound of the run has passed', async () =>
  {
    const run = await runTool({
      ...buildSpecParams(() =>
      {
        throw new Error('Nothing is left of the bound.');
      }),
      bound: { timeoutSeconds: 60, startedAtMs: Date.now() - 60_000 },
    });

    expect(run).toEqual({
      success: true,
      value: { end: { kind: 'timed-out', timeoutSeconds: 60 }, errorLines: [] },
    });
  });

  it('ends with the fault of the way the tool starts as it is', async () =>
  {
    const error: BellError = { code: 'docker-not-running', message: 'No engine answers.', fix: 'Start Docker.' };
    const params = buildSpecParams(() =>
    {
      throw new Error('This host starts nothing.');
    });

    const run = await runTool({
      ...params,
      host: { ...params.host, startTool: () => Promise.resolve({ success: false, error: error }) },
    });

    expect(run).toEqual({ success: false, error: error });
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

describe('runCompiler', () =>
{
  const lengthsReader: ToolReportReader<number[], never> = buildLineReader({
    commandText: 'rattle lint',
    noFindings: [],
    readLine: (report: ToolReport<number[], never>, text) =>
    {
      return { kind: 'found', findings: [...report.findings, text.length] };
    },
  });

  it('starts the compiler of the toolchain itself, and reads each line of stderr whole', async () =>
  {
    const commands: string[][] = [];
    const reportedLines: string[] = [];
    const longLine = 'a'.repeat(20_000);

    const run = await runCompiler({
      ...buildSpecParams((params) =>
      {
        commands.push(params.command);
        params.onLine('stdout', 'no part of the report');
        params.onLine('stderr', longLine);

        return Promise.resolve({ kind: 'exited', exitCode: 1 });
      }),
      compilerArguments: ['lint', 'acme__top/src/lib.rt'],
      reportLine: (line) =>
      {
        reportedLines.push(line);
      },
      reader: lengthsReader,
    });

    expect(commands).toEqual([['/toolchain/rattle', 'lint', 'acme__top/src/lib.rt']]);
    expect(reportedLines).toEqual([longLine]);
    expect(run).toEqual({
      success: true,
      value: {
        end: { kind: 'exited', exitCode: 1 },
        report: { findings: [20_000], end: null, unreadableCause: null, strayLine: null },
      },
    });
  });

  it('starts the compiler where a container shows it, and blames the one of this machine where it does not start', async () =>
  {
    const commands: string[][] = [];
    const installedCompilerPath = join('/toolchain/rattle');

    const run = await runCompiler({
      ...buildSpecParams((params) =>
      {
        commands.push(params.command);

        return Promise.resolve({ kind: 'not-started', errorCode: 'EACCES' });
      }, specContainerFolders),
      compilerArguments: ['lint'],
      reader: lengthsReader,
    });

    expect(commands).toEqual([['/in/toolchain/rattle', 'lint']]);
    expect(run).toEqual({
      success: false,
      error: {
        code: 'toolchain-not-installed',
        message:
          `The toolchain cannot answer: the system could not start ${installedCompilerPath} and answered EACCES.`,
        fix: 'Install the toolchain again, then run the same command again.',
      },
    });
  });
});
