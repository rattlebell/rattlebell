import { readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { callBellMutate } from './mutate-process.ts';

const change = {
  functionPath: 'app::scale',
  place: { path: 'src/lib.rt', line: 2, column: 1 },
  kind: 'arithmetic',
  original: '*',
  replacement: '/',
};
const survivor = { ...change, outcome: { state: 'survived' } };

const prepare = async (extra: Record<string, unknown> = {}, status = 0) =>
{
  const folderPath = await createTemporaryFolder();
  const result = {
    projectFolder: folderPath,
    name: 'app',
    version: '1.0.0',
    unmutatedFunctions: [],
    mutants: [survivor],
    stoppedBy: null,
    failsOnSurvivors: false,
    ...extra,
  };
  const programFolder = await createSpecProgram(
    'local bell',
    `printf '%s\\n' "$@" > arguments
echo '${JSON.stringify({ ok: true, result: result })}'
exit ${status}
`,
  );

  return {
    bellPath: join(programFolder, 'local bell'),
    folderPath: folderPath,
    registryOrigin: 'https://registry.example',
    signal: new AbortController().signal,
    filePath: null,
  };
};

describe('callBellMutate', () =>
{
  it('tries the changes of the whole project offline and writes no report', async () =>
  {
    const params = await prepare();

    expect((await callBellMutate(params)).mutants).toEqual([survivor]);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['mutate', '--json', '--offline', '--registry', params.registryOrigin, ''].join('\n'),
    );
  });

  it('tries the changes of one file, also where its name looks like an option', async () =>
  {
    const path = '--list.rt';
    const mutant = { ...survivor, place: { ...survivor.place, path: path } };
    const params = await prepare({ mutants: [mutant] });

    expect((await callBellMutate({ ...params, filePath: path })).mutants).toEqual([mutant]);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['mutate', '--json', '--offline', '--registry', params.registryOrigin, '--', path, ''].join('\n'),
    );
  });

  it('refuses a change outside the chosen file', async () =>
  {
    await expect(callBellMutate({ ...await prepare(), filePath: 'src/other.rt' })).rejects.toThrow('src/other.rt');
  });

  it('names the selected file scope when the command answers with a preview', async () =>
  {
    const params = await prepare({ listed: true, availableCount: 1, mutants: [change] });

    await expect(callBellMutate({ ...params, filePath: change.place.path })).rejects.toThrow('the selected file');
  });

  it('recognises the real project behind a linked folder', async () =>
  {
    const params = await prepare();
    const link = join(await createTemporaryFolder(), 'linked project');

    await symlink(params.folderPath, link, 'junction');
    expect((await callBellMutate({ ...params, folderPath: link })).mutants).toEqual([survivor]);
  });

  it('refuses another folder, an untried change without a cause or a status that disagrees', async () =>
  {
    await expect(callBellMutate(await prepare({ projectFolder: await createTemporaryFolder() }))).rejects.toThrow(
      'another project folder',
    );
    await expect(callBellMutate(await prepare({ mutants: [{ ...change, outcome: null }] }))).rejects.toThrow(
      'readable result',
    );
    await expect(callBellMutate(await prepare({}, 2))).rejects.toThrow('disagrees');
  });

  it.each([
    { fields: { listed: true, availableCount: 1, mutants: [change] }, status: 0 },
    { fields: { kinds: ['arithmetic'] }, status: 0 },
    { fields: { shard: { index: 1, count: 2, totalCount: 2 } }, status: 0 },
    { fields: { failsOnSurvivors: true }, status: 2 },
    { fields: { sarifFile: '/report' }, status: 0 },
  ])('refuses a preview or a part of the project %j', async ({ fields, status }) =>
  {
    await expect(callBellMutate(await prepare(fields, status))).rejects.toThrow('whole project');
  });
});
