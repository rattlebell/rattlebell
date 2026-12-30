import { readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { callBellStrength } from './strength-process.ts';

const place = { path: 'src/lib.rt', line: 2, column: 1 };
const entry = { name: 'choose', verdict: 'loose', place: place, total: true, markedLoose: null };
const choice = { ...entry, witness: { inputs: '', first: 'result = false', second: 'result = true' } };

const prepare = async (functions: unknown[], status = 0, path?: string) =>
{
  const folderPath = await createTemporaryFolder();
  const result = { projectName: 'app', projectFolder: path ?? folderPath, functions: functions };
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
  };
};

describe('callBellStrength', () =>
{
  it('reads the witness offline in the folder the editor opened', async () =>
  {
    const params = await prepare([choice]);

    expect((await callBellStrength(params)).functions).toEqual([choice]);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['strength', '--json', '--offline', '--registry', params.registryOrigin, ''].join('\n'),
    );
  });

  it('recognises the real project behind a linked folder', async () =>
  {
    const params = await prepare([choice]);
    const link = join(await createTemporaryFolder(), 'linked project');

    await symlink(params.folderPath, link, 'junction');

    expect(await callBellStrength({ ...params, folderPath: link })).toMatchObject({ functions: [choice] });
  });

  it('refuses another folder, an incomplete pair or a status that disagrees', async () =>
  {
    await expect(callBellStrength(await prepare([choice], 0, await createTemporaryFolder()))).rejects.toThrow(
      'another project folder',
    );
    await expect(callBellStrength(await prepare([entry]))).rejects.toThrow('readable result');
    await expect(callBellStrength(await prepare([choice], 2))).rejects.toThrow('disagrees');
  });
});
