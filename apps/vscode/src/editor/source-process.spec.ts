import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { checkBellSources } from './source-process.ts';

const clean = {
  checkOnly: true,
  name: 'app',
  mode: 'development',
  target: 'x86_64-linux',
  compilerFolderPath: null,
  durationMs: 42,
  functions: null,
  programs: [],
  outputPath: null,
};

const prepare = async (document: unknown, status: number, folderPath = '') =>
{
  const programFolder = await createSpecProgram(
    'local bell',
    `printf '%s\\n' "$@" > arguments
echo '${JSON.stringify(document)}'
exit ${status}
`,
  );

  return {
    bellPath: join(programFolder, 'local bell'),
    folderPath: folderPath || await createTemporaryFolder(),
    registryOrigin: 'https://registry.example',
    signal: new AbortController().signal,
  };
};

describe('checkBellSources', () =>
{
  it('checks all saved sources offline without asking for a program or proof', async () =>
  {
    const params = await prepare({ ok: true, result: clean }, 0);

    await checkBellSources(params);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['build', '--check', '--json', '--offline', '--registry', params.registryOrigin, ''].join('\n'),
    );
  });

  it('reports the source in the opened project alone', async () =>
  {
    const folder = await createTemporaryFolder();
    const place = { path: 'bins/serve/src/main.rt', line: 3, column: 8 };
    const local = { crateName: 'app', message: 'Unknown value.', place: place };
    const error = {
      code: 'build-failed',
      message: 'Rejected sources.',
      fix: 'Run bell build --check again.',
      rejectedSources: {
        projectName: 'app',
        projectFolder: folder,
        errors: [local, { ...local, crateName: 'dependency' }, { ...local, place: null }],
      },
    };
    const document = { ok: false, error: error };

    await expect(checkBellSources(await prepare(document, 1, folder))).rejects.toMatchObject({
      message: 'Rejected sources.\nRun bell build --check again.',
      findings: [{ code: 'source-rejected', isError: true, message: local.message, place: place }],
    });
    await expect(checkBellSources(await prepare(document, 1))).rejects.not.toHaveProperty('findings');
  });

  it.each([
    { checkOnly: undefined },
    { programs: [{ name: 'serve', outputPath: '/project/serve' }] },
    { outputPath: '/project/serve' },
    { mode: 'release' },
    { compilerFolderPath: '/compiler' },
    { selectedProgram: 'serve' },
  ])('refuses to call the project clean with %j', async (extra) =>
  {
    const params = await prepare({ ok: true, result: { ...clean, ...extra } }, 0);

    await expect(checkBellSources(params)).rejects.toThrow('bell build --check');
  });

  it('requires a successful exit and respects cancellation', async () =>
  {
    const params = await prepare({ ok: true, result: clean }, 1);

    await expect(checkBellSources(params)).rejects.toThrow('disagrees');
    await expect(checkBellSources({ ...params, signal: AbortSignal.abort() })).rejects.toThrow('cancelled');
  });
});
