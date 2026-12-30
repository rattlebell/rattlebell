import { readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { describe, expect, it } from 'vitest';

import { callBellCoverage } from './coverage-process.ts';

const place = { path: 'src/lib.rt', line: 2, column: 1 };
const gap = { path: 'app::scale', compilerPath: 'app::scale', place: place, reason: 'no-clauses' };
const prepare = async (extra: Record<string, unknown> = {}, status = 0) =>
{
  const folderPath = await createTemporaryFolder();
  const result = {
    projectFolder: folderPath,
    name: 'app',
    version: '1.0.0',
    compiler: specCompiler,
    origin: 'project-build',
    path: null,
    coverage: { total: 2, withClauses: 1, withoutClauses: 1, incomplete: 0 },
    gaps: [gap],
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
  };
};

describe('callBellCoverage', () =>
{
  it('asks only for the public contracts in the local project, offline and with no file output', async () =>
  {
    const params = await prepare();

    expect((await callBellCoverage(params)).gaps).toEqual([gap]);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['docs', '--contract-coverage', '--json', '--offline', '--registry', params.registryOrigin, ''].join('\n'),
    );
  });

  it('follows a link to the project folder', async () =>
  {
    const params = await prepare();
    const link = join(await createTemporaryFolder(), 'linked project');

    await symlink(params.folderPath, link, 'junction');
    expect((await callBellCoverage({ ...params, folderPath: link })).gaps).toEqual([gap]);
  });

  it('never shows findings for a different folder or a partial selection', async () =>
  {
    await expect(callBellCoverage(await prepare({ projectFolder: await createTemporaryFolder() })))
      .rejects.toThrow('another project folder');
    await expect(callBellCoverage(await prepare({ path: 'scale' }))).rejects.toThrow('whole project');
    await expect(callBellCoverage(await prepare({ failOnMissing: true }, 2))).rejects.toThrow('whole project');
    await expect(callBellCoverage(await prepare({ sarifFile: '/report' }))).rejects.toThrow('whole project');
  });

  it.each(['registry', 'version-build', 'project-build'])('needs the project folder even for %s', async (origin) =>
  {
    const params = await prepare({ origin: origin, projectFolder: undefined });

    await expect(callBellCoverage(params)).rejects.toThrow('project folder');
  });

  it('refuses missing gaps and a status which disagrees with the report', async () =>
  {
    await expect(callBellCoverage(await prepare({ gaps: [] }))).rejects.toThrow('readable result');
    await expect(callBellCoverage(await prepare({}, 2))).rejects.toThrow('disagrees');
  });
});
