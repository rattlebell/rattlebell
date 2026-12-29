import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { SourceLanguage } from '@rattlebell/contract/source-language';

import type { FormatAnswer, FormatRun, SourceText } from '../proof-system.ts';
import type { ContainerFolders } from './tool-places.ts';
import type { StartTool, ToolHost } from './tool-run.ts';

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { writeEmptyFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { formatSources } from './format-sources.ts';
import { buildSampleToolchain } from './sample-runs.fixtures.ts';

type ToolStart = Parameters<StartTool>[0];

const buildSource = (language: SourceLanguage, text: string): SourceText =>
{
  return { language: language, content: new TextEncoder().encode(text) };
};

type SpecRun = FormatRun & { reportedLines: [string, boolean][]; };

const createSpecRun = async (sources: SourceText[]): Promise<SpecRun> =>
{
  const folderPath = await createTemporaryFolder();
  const toolchainFolderPath = join(folderPath, 'toolchain');
  const reportedLines: [string, boolean][] = [];

  await writeEmptyFolderFiles(toolchainFolderPath, ['rattle_format', 'antt']);

  return {
    toolchain: buildSampleToolchain(toolchainFolderPath),
    workFolderPath: join(folderPath, 'work'),
    sources: sources,
    reportLine: (line, isRoutine) =>
    {
      reportedLines.push([line, isRoutine]);
    },
    reportedLines: reportedLines,
  };
};

const buildSpecHost = (startTool: StartTool, containerFolders: ContainerFolders | null = null): ToolHost =>
{
  return {
    pythonPath: '/usr/bin/python3',
    pathVariable: '/usr/bin:/bin',
    folders: containerFolders,
    startTool: startTool,
  };
};

const startNothing: StartTool = () =>
{
  throw new Error('This run starts no program.');
};

const listCopyNames = (start: ToolStart): string[] =>
{
  return start.command.filter((argument) => /^\d+\./u.test(argument));
};

// Stands for both formatters: it writes each copy in upper case but those a line of the case names.
const buildUpperCaseTool = (params: {
  starts?: ToolStart[];
  lines?: Record<string, string[]>;
  outcome?: ChildProcessOutcome;
}): StartTool =>
{
  return async (start) =>
  {
    const programName = basename(start.command[0] ?? '');
    const lines = params.lines?.[programName] ?? [];

    params.starts?.push(start);

    for (const name of listCopyNames(start))
    {
      const copyPath = join(start.workFolderPath, 'project', name);

      if (!lines.some((line) => line.includes(name)))
      {
        await writeFile(copyPath, (await readFile(copyPath, 'utf8')).toUpperCase());
      }
    }

    for (const line of lines)
    {
      start.onLine('stderr', line);
    }

    return {
      success: true,
      value: params.outcome ?? { kind: 'exited', exitCode: lines.some((line) => line.includes('error')) ? 1 : 0 },
    };
  };
};

const listAnswerTexts = (result: BellResult<FormatAnswer[]>): string[] =>
{
  if (!result.success)
  {
    throw new Error(result.error.message);
  }

  return result.value.map((answer) =>
  {
    return answer.kind === 'formatted' ? new TextDecoder().decode(answer.content) : `${answer.kind}: ${answer.message}`;
  });
};

describe('formatSources', () =>
{
  it('answers each source in its order, and runs both formatters over copies in the work folder', async () =>
  {
    const starts: ToolStart[] = [];
    const run = await createSpecRun([
      buildSource('antt', 'a\n'),
      buildSource('rattle', 'b\n'),
      buildSource('rattle', 'c\rd\n'),
      buildSource('rattle', 'e\n'),
      buildSource('antt', 'f\n'),
    ]);
    const host = buildSpecHost(buildUpperCaseTool({
      starts: starts,
      lines: { rattle_format: ['Pulling the image', 'error: 3.rt: line 1: syntax error (UnclosedBrace)'] },
    }));

    const result = await formatSources(host, run);

    expect(listAnswerTexts(result)).toEqual([
      'A\n',
      'B\n',
      'rejected: a carriage return stands here without a line feed: remove it',
      'rejected: syntax error (UnclosedBrace)',
      'F\n',
    ]);

    const shared = {
      folderPath: `${run.workFolderPath}/project`,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: `${run.workFolderPath}/home`,
        TMPDIR: `${run.workFolderPath}/temporary`,
        LANG: 'C.UTF-8',
      },
      timeout: null,
      onLine: expect.any(Function) as unknown,
      toolchainFolderPath: run.toolchain.folderPath,
      workFolderPath: run.workFolderPath,
    };

    expect(starts).toEqual([
      { ...shared, command: [`${run.toolchain.folderPath}/rattle_format`, '1.rt', '3.rt'] },
      { ...shared, command: [`${run.toolchain.folderPath}/antt`, 'fmt', '0.antt', '4.antt'] },
    ]);
    expect(run.reportedLines).toEqual([
      ['Pulling the image', false],
      ['error: 3.rt: line 1: syntax error (UnclosedBrace)', true],
    ]);
  });

  it('gives a Rattle text its CRLF back', async () =>
  {
    const run = await createSpecRun([buildSource('rattle', 'a\r\nb\r\n')]);

    expect(listAnswerTexts(await formatSources(buildSpecHost(buildUpperCaseTool({})), run))).toEqual(['A\r\nB\r\n']);
  });

  it.each([
    { title: 'no source', sources: [] },
    { title: 'a source no formatter takes', sources: [{ language: 'antt' as const, content: Uint8Array.of(0xff) }] },
  ])('starts and writes nothing for $title', async ({ sources }) =>
  {
    const run = await createSpecRun(sources);
    const result = await formatSources(buildSpecHost(startNothing), run);

    expect(result.success && result.value.length).toBe(sources.length);
    await expect(readdir(run.workFolderPath)).rejects.toThrow('ENOENT');
  });

  it.each([
    { title: 'by the paths of this machine', containerFolders: null },
    {
      title: 'by the paths a container shows',
      containerFolders: { toolchainFolderPath: '/in/toolchain', workFolderPath: '/in/work' },
    },
  ])('gives antt a project for each module of the proof kit, $title', async ({ containerFolders }) =>
  {
    const starts: ToolStart[] = [];
    const run = await createSpecRun([buildSource('antt', 'a\n')]);
    const { toolchainFolderPath, workFolderPath } = containerFolders ?? {
      toolchainFolderPath: run.toolchain.folderPath,
      workFolderPath: run.workFolderPath,
    };
    const baseMounts = { std: `${toolchainFolderPath}/lib`, native: `${toolchainFolderPath}/lib/native` };

    await writeFolderFiles(run.toolchain.folderPath, {
      'prove/recipe.json': JSON.stringify([{ args: ['RattleSep=logic/sep/src'] }]),
    });

    const result = await formatSources(buildSpecHost(buildUpperCaseTool({ starts: starts }), containerFolders), run);

    expect(listAnswerTexts(result)).toEqual(['A\n']);
    expect(starts[0]?.command).toEqual([`${toolchainFolderPath}/antt`, 'fmt', '0.antt']);

    const projectText = await readFile(join(run.workFolderPath, 'project', 'antt-project.json'), 'utf8');
    const moduleText = await readFile(join(run.workFolderPath, 'kit-modules/RattleSep/antt-project.json'), 'utf8');

    expect(JSON.parse(projectText)).toEqual({
      name: 'sources',
      src: '.',
      mounts: { ...baseMounts, RattleSep: `${workFolderPath}/kit-modules/RattleSep` },
    });
    expect(JSON.parse(moduleText)).toEqual({
      name: 'RattleSep',
      src: `${toolchainFolderPath}/prove/source/logic/sep/src`,
      mounts: baseMounts,
    });
  });

  it('leaves nothing of an earlier run beside the copies', async () =>
  {
    const run = await createSpecRun([buildSource('rattle', 'a\n')]);

    await writeFolderFiles(run.workFolderPath, { 'project/7.rt': 'old' });
    await formatSources(buildSpecHost(buildUpperCaseTool({})), run);

    expect(await readdir(join(run.workFolderPath, 'project'))).toEqual(['0.rt']);
  });

  it('fails before any run where the toolchain ships no formatter', async () =>
  {
    const run = await createSpecRun([buildSource('rattle', 'a\n'), buildSource('antt', 'b\n')]);

    await rm(join(run.toolchain.folderPath, 'antt'));

    const result = await formatSources(buildSpecHost(startNothing), run);

    expect(result).toMatchObject({
      success: false,
      error: {
        code: 'format-failed',
        message: `The toolchain in ${run.toolchain.folderPath} has no formatter antt.`,
      },
    });
    expect(result.success ? '' : result.error.fix).toContain('Pin a newer toolchain');
  });

  it('answers nothing once a formatter failed, with its last line', async () =>
  {
    const run = await createSpecRun([buildSource('rattle', 'a\n'), buildSource('antt', 'b\n')]);
    const host = buildSpecHost(buildUpperCaseTool({
      lines: { rattle_format: ['a first line', 'a last line'] },
      outcome: { kind: 'killed', signal: 'SIGSEGV' },
    }));

    expect(await formatSources(host, run)).toMatchObject({
      success: false,
      error: {
        code: 'format-failed',
        message:
          'rattle_format failed for a cause outside the sources of the project: it was killed by the signal SIGSEGV, and its last words are: a last line',
      },
    });
  });

  it('fails where rattle_format leaves a carriage return in a text that was in CRLF', async () =>
  {
    const run = await createSpecRun([buildSource('rattle', 'a\r\n')]);
    const host = buildSpecHost(async (start) =>
    {
      await writeFile(join(start.folderPath, '0.rt'), 'a\r\n');

      return { success: true, value: { kind: 'exited', exitCode: 0 } };
    });

    expect(await formatSources(host, run)).toMatchObject({ success: false, error: { code: 'format-failed' } });
  });

  it('fails with the error of the way the formatter starts as it is', async () =>
  {
    const error: BellError = { code: 'docker-not-running', message: 'No engine answers.', fix: 'Start Docker.' };
    const run = await createSpecRun([buildSource('rattle', 'a\n')]);
    const host = buildSpecHost(() => Promise.resolve({ success: false, error: error }));

    expect(await formatSources(host, run)).toEqual({ success: false, error: error });
  });

  it('fails where a copy cannot be read back', async () =>
  {
    const run = await createSpecRun([buildSource('rattle', 'a\n')]);
    const copyPath = join(run.workFolderPath, 'project', '0.rt');
    const host = buildSpecHost(async () =>
    {
      await rm(copyPath);

      return { success: true, value: { kind: 'exited', exitCode: 0 } };
    });

    expect(await formatSources(host, run)).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message: `rattlebell could not read the formatted copy ${copyPath}: the file system answered ENOENT.`,
      },
    });
  });

  it('fails where the work folder cannot be written', async () =>
  {
    const run = await createSpecRun([buildSource('rattle', 'a\n')]);

    await writeFile(run.workFolderPath, 'a file, not a folder');

    const result = await formatSources(buildSpecHost(startNothing), run);

    expect(result).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(result.success ? '' : result.error.message).toContain('could not prepare the sources');
  });

  it('fails where the recipe of the proof kit cannot be read', async () =>
  {
    const run = await createSpecRun([buildSource('antt', 'a\n')]);
    const recipePath = `${join(run.toolchain.folderPath, 'prove')}/recipe.json`;

    await mkdir(recipePath, { recursive: true });

    expect(await formatSources(buildSpecHost(startNothing), run)).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message:
          `rattlebell could not read the recipe of the proof kit ${recipePath}: the file system answered EISDIR.`,
      },
    });
  });
});
