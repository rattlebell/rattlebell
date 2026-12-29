import { delimiter } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { PythonProbe } from './host.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadPythonProbe } from './python-probe.ts';

const probeSpecPython = async (script: string): Promise<PythonProbe> =>
{
  return loadPythonProbe({ PATH: await createSpecProgram('python3', script) }, { afterMs: 500, graceMs: 100 });
};

const buildAnswerScript = (...lines: string[]): string =>
{
  return `printf '%s\\n' ${lines.map((line) => `'${line}'`).join(' ')}`;
};

describe('loadPythonProbe', () =>
{
  it('prefers the chosen python3 even where a newer interpreter comes first on the PATH', async () =>
  {
    const first = await createSpecProgram('python3.14', buildAnswerScript('3.14.0', '/bin/newer'));
    const chosen = await createSpecProgram('python3', buildAnswerScript('3.11.0', '/bin/chosen'));

    expect(await loadPythonProbe({ PATH: [first, chosen].join(delimiter) }))
      .toEqual({ kind: 'found', executablePath: '/bin/chosen' });
  });

  it('finds a versioned Python beside the old python3 of a Mac and checks the interpreter itself', async () =>
  {
    const system = await createSpecProgram('python3', buildAnswerScript('3.9.6', '/usr/bin/python3'));
    const stale = await createSpecProgram('python3.14', buildAnswerScript('3.10.0', '/bin/stale'));
    const homebrew = await createSpecProgram('python3.13', buildAnswerScript('3.13.4', '/opt/homebrew/bin/python3.13'));

    expect(await loadPythonProbe({ PATH: [system, stale, homebrew].join(delimiter) }))
      .toEqual({ kind: 'found', executablePath: '/opt/homebrew/bin/python3.13' });
  });

  it('finds the newest working versioned command where there is no python3', async () =>
  {
    const older = await createSpecProgram('python3.11', buildAnswerScript('3.11.0', '/bin/older'));
    const newer = await createSpecProgram('python3.12', buildAnswerScript('3.12.1', '/bin/newer'));

    expect(await loadPythonProbe({ PATH: [older, newer].join(delimiter) }))
      .toEqual({ kind: 'found', executablePath: '/bin/newer' });
  });

  it('gives the whole search one timeout, even with another interpreter available', async () =>
  {
    const stuck = await createSpecProgram('python3', 'while :; do :; done');
    const other = await createSpecProgram('python3.11', buildAnswerScript('3.11.0', '/bin/other'));

    expect(await loadPythonProbe({ PATH: [stuck, other].join(delimiter) }, { afterMs: 200, graceMs: 100 }))
      .toEqual({ kind: 'missing' });
  });

  it('finds the interpreter behind the python3 of the PATH from Python 3.11 on', async () =>
  {
    expect(await probeSpecPython(buildAnswerScript('3.11.0', '/opt/python/bin/python3.11'))).toEqual({
      kind: 'found',
      executablePath: '/opt/python/bin/python3.11',
    });
  });

  it('names the version of a Python that is too old', async () =>
  {
    expect(await probeSpecPython(buildAnswerScript('3.10.12', '/usr/bin/python3'))).toEqual({
      kind: 'too-old',
      versionText: '3.10.12',
    });
  });

  it.each<{ title: string; script: string; }>([
    { title: 'fails', script: `${buildAnswerScript('3.12.1', '/usr/bin/python3')}\nexit 1` },
    { title: 'hangs', script: 'while :; do :; done' },
    { title: 'prints a version it cannot read', script: buildAnswerScript('3.x', '/usr/bin/python3') },
    { title: 'names no path of itself', script: buildAnswerScript('3.12.1', '') },
    { title: 'prints more than it was asked', script: buildAnswerScript('hello', '3.12.1', '/usr/bin/python3') },
  ])('counts a python3 that $title as missing', async ({ script }) =>
  {
    expect(await probeSpecPython(script)).toEqual({ kind: 'missing' });
  });

  it('counts a PATH without python3 as missing', async () =>
  {
    expect(await loadPythonProbe({ PATH: await createTemporaryFolder() })).toEqual({ kind: 'missing' });
  });

  it('hands the program that picks a Python its variables, and none of bell', async () =>
  {
    const probe = await loadPythonProbe({
      PATH: await createSpecProgram('python3', 'printf "3.12.1\\n/$PICKED$RATTLEBELL_TOKEN\\n"'),
      PICKED: 'picked',
      RATTLEBELL_TOKEN: 'token',
    });

    expect(probe).toEqual({ kind: 'found', executablePath: '/picked' });
  });
});
