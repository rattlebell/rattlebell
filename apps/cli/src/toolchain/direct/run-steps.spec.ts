import { beforeEach, describe, expect, it } from 'vitest';

import type { DirectStepEnd } from '../../resolve/direct/outcome.ts';
import type { DirectStep } from '../../resolve/direct/plan.ts';

import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { runDirectSteps } from './run-steps.ts';

describe('runDirectSteps', () =>
{
  let folderPath: string;
  let compilerPath: string;

  beforeEach(async () =>
  {
    folderPath = await createTemporaryFolder();
    // A fake of the compiler that runs its first argument as a shell script. A step gets no PATH, so the fake brings one.
    compilerPath = join(
      await createSpecProgram('rattle', `PATH='${process.env['PATH'] ?? ''}'\neval "$1"\n`),
      'rattle',
    );
  });

  const buildSpecStep = (id: string, script: string, values: Partial<DirectStep> = {}): DirectStep =>
  {
    return {
      id: id,
      crateName: 'geometry',
      mnemonic: 'RattleTheorem',
      arguments: [script],
      outputPaths: [],
      cacheFolderPath: null,
      neededStepIds: [],
      reservedMegabytes: 1,
      ...values,
    };
  };

  const runSpecSteps = async (steps: DirectStep[], timeoutMs: number | null = null) =>
  {
    const ends = await runDirectSteps({
      steps: steps,
      compilerPath: compilerPath,
      workspaceFolderPath: folderPath,
      timeout: timeoutMs === null ? null : { afterMs: timeoutMs, graceMs: 100 },
      report: () =>
      {
        // No case here reads what a step prints.
      },
    });

    return Object.fromEntries(ends) as Record<string, DirectStepEnd>;
  };

  it('runs a step after those it needs, in the workspace and without the environment of the shell', async () =>
  {
    const outputPath = join(folderPath, 'out', 'b');
    const ends = await runSpecSteps([
      buildSpecStep('a', 'sleep 0.1; echo a > a'),
      buildSpecStep('b', 'read line < a; echo "$line$HOME" > out/b', {
        neededStepIds: ['a'],
        outputPaths: [outputPath],
      }),
    ]);

    expect(ends).toEqual({ a: { kind: 'succeeded' }, b: { kind: 'succeeded' } });
    expect(await readFile(outputPath, 'utf8')).toBe('a\n');
  });

  it('goes on after a failure with what does not need it, and skips what does', async () =>
  {
    const ends = await runSpecSteps([
      buildSpecStep('a', 'echo no >&2; exit 1'),
      buildSpecStep('b', 'exit 0', { neededStepIds: ['a'] }),
      buildSpecStep('c', 'exit 0', { neededStepIds: ['b'] }),
      buildSpecStep('d', 'exit 0'),
    ]);

    expect(ends).toEqual({
      a: { kind: 'failed', outcome: { kind: 'exited', exitCode: 1 }, stderrText: 'no\n', missingOutputPath: null },
      b: { kind: 'skipped' },
      c: { kind: 'skipped' },
      d: { kind: 'succeeded' },
    });
  });

  it('fails a step that exits with 0 and leaves an output out, or a link in its place', async () =>
  {
    const missingPath = join(folderPath, 'missing');
    const linkPath = join(folderPath, 'link');
    const ends = await runSpecSteps([
      buildSpecStep('a', 'exit 0', { outputPaths: [missingPath] }),
      buildSpecStep('b', ': > file; ln -s file link', {
        outputPaths: [linkPath],
      }),
    ]);

    expect(ends['a']).toMatchObject({ kind: 'failed', missingOutputPath: missingPath });
    expect(ends['b']).toMatchObject({ kind: 'failed', missingOutputPath: linkPath });
  });

  it('starts no step on a cache folder that stands there already', async () =>
  {
    const cacheFolderPath = join(folderPath, 'a.theorem.cache');

    await mkdir(cacheFolderPath);
    await expect(runSpecSteps([buildSpecStep('a', 'exit 0', { cacheFolderPath: cacheFolderPath })])).rejects.toThrow(
      'EEXIST',
    );
  });

  it('counts no step as a success that ended after an interrupt, whatever its exit', async () =>
  {
    // The step sends SIGINT to this process, its parent, as a terminal does to both.
    const ends = await runSpecSteps([
      buildSpecStep('a', 'kill -INT $PPID; sleep 0.2; exit 0'),
      buildSpecStep('b', 'exit 0', { neededStepIds: ['a'] }),
    ]);

    expect(ends).toEqual({ a: { kind: 'stopped', by: 'interrupt' }, b: { kind: 'stopped', by: 'interrupt' } });
  });

  it('stops the running step at the timeout of the whole run and starts none after it', async () =>
  {
    const ends = await runSpecSteps([
      buildSpecStep('a', 'exec sleep 30'),
      buildSpecStep('b', 'exit 0', { neededStepIds: ['a'] }),
    ], 300);

    expect(ends['a']).toEqual({ kind: 'stopped', by: 'timeout' });
    expect(ends['b']?.kind).not.toBe('succeeded');
  });
});
