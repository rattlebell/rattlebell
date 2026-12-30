import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { callBellLint } from './lint-process.ts';

const warning = {
  name: 'unused_variables',
  level: 'warning',
  subject: 'code',
  message: 'unused variable',
  suggestion: null,
  place: { path: 'src/lib.rt', line: 2, column: 8 },
};

const prepare = async (result: unknown, status: number) =>
{
  const folderPath = await createTemporaryFolder();
  const programFolder = await createSpecProgram(
    'my bell',
    `printf '%s\\n' "$@" > arguments
echo 'activity' >&2
echo '${JSON.stringify(result)}'
exit ${status}
`,
  );

  return {
    bellPath: join(programFolder, 'my bell'),
    folderPath: folderPath,
    registryOrigin: 'https://registry.example',
    signal: new AbortController().signal,
  };
};

describe('callBellLint', () =>
{
  it.each([
    { title: 'a clean project', lints: [], status: 0 },
    { title: 'a contract warning', lints: [{ ...warning, subject: 'contract' }], status: 2 },
    { title: 'a denied code lint', lints: [{ ...warning, level: 'error' }], status: 2 },
    { title: 'a code warning', lints: [warning], status: 3 },
  ])('reads $title offline in the folder of the project', async ({ lints, status }) =>
  {
    const result = { projectName: 'app', projectFolder: '/project', lints: lints };
    const params = await prepare({ ok: true, result: result }, status);

    expect(await callBellLint(params)).toEqual(result);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['lint', '--json', '--offline', '--registry', params.registryOrigin, ''].join('\n'),
    );
  });

  it('refuses a status that disagrees with the findings and a result it cannot read', async () =>
  {
    const result = { projectName: 'app', projectFolder: '/project', lints: [warning] };
    await expect(callBellLint(await prepare({ ok: true, result: result }, 0))).rejects.toThrow('disagrees');
    await expect(callBellLint(await prepare({ ok: true, result: {} }, 0))).rejects.toThrow('without a readable result');
  });

  it('reports the reason and fix from the command', async () =>
  {
    const error = { code: 'build-failed', message: 'Broken.', fix: 'Run bell build.' };
    await expect(callBellLint(await prepare({ ok: false, error: error }, 1))).rejects.toThrow(
      'Broken.\nRun bell build.',
    );
  });

  it('keeps the message and fix and links each located error in this project', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const local = { crateName: 'app', message: 'Unknown value.', place: warning.place };
    const next = { ...local, message: 'Missing call.', place: { path: 'crates/net/src/lib.rt', line: 7, column: 1 } };
    const errors = [
      { ...local, crateName: 'dependency' },
      { ...local, place: null },
      { ...local, place: { ...local.place, path: '../lib.rt' } },
      local,
      next,
    ];
    const error = {
      code: 'build-failed',
      message: 'Broken.',
      fix: 'Run bell build.',
      rejectedSources: { projectName: 'app', projectFolder: folderPath, errors: errors },
    };
    const params = await prepare({ ok: false, error: error }, 1);

    await expect(callBellLint({ ...params, folderPath: folderPath })).rejects.toMatchObject({
      message: 'Broken.\nRun bell build.',
      projectName: 'app',
      findings: [
        { code: 'source-rejected', isError: true, message: local.message, place: local.place },
        { code: 'source-rejected', isError: true, message: next.message, place: next.place },
      ],
    });
  });

  it.each([
    { title: 'another checkout', code: 'build-failed', exit: 1, sameFolder: false },
    { title: 'another failure', code: 'not-found', exit: 1, sameFolder: true },
    { title: 'an unexpected exit', code: 'build-failed', exit: 2, sameFolder: true },
  ])('keeps only the command error for $title', async ({ code, exit, sameFolder }) =>
  {
    const folderPath = await createTemporaryFolder();
    const errors = [{ crateName: 'app', message: 'Unknown value.', place: warning.place }];
    const error = {
      code: code,
      message: 'Broken.',
      fix: 'Run bell build.',
      rejectedSources: { projectName: 'app', projectFolder: folderPath, errors: errors },
    };
    const params = await prepare({ ok: false, error: error }, exit);
    const result = callBellLint({ ...params, folderPath: sameFolder ? folderPath : params.folderPath });

    await expect(result).rejects.toThrow('Broken.\nRun bell build.');
    await expect(result).rejects.not.toHaveProperty('findings');
  });

  it('starts nothing after cancellation', async () =>
  {
    const params = await prepare({}, 1);
    await expect(callBellLint({ ...params, signal: AbortSignal.abort() })).rejects.toThrow('cancelled');
    expect(existsSync(join(params.folderPath, 'arguments'))).toBe(false);
  });
});
