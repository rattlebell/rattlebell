import { existsSync } from 'node:fs';
import { readFile, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it, vi } from 'vitest';

import { callBellTests } from './test-process.ts';

const selection = { name: 'project', target: null, nameFilter: null, durationMs: 42 };
const listing = { ...selection, listed: true, tests: [] };

const prepare = async (body: string) =>
{
  const folderPath = await createTemporaryFolder();
  const programFolder = await createSpecProgram('my bell', body);

  return {
    bellPath: join(programFolder, 'my bell'),
    folderPath: folderPath,
    registryOrigin: 'https://registry.example',
    args: ['--list'],
    signal: new AbortController().signal,
  };
};

describe('callBellTests', () =>
{
  it('uses the project folder and offline mode, keeps an example name one argument and reads stdout alone', async () =>
  {
    const params = await prepare(`printf '%s\\n' "$@" > arguments
echo 'activity' >&2
echo '${JSON.stringify({ ok: true, result: listing })}'
`);
    const args = ['--list', '--doc', '--', 'src/lib.rt - halve (line 4)'];

    expect(await callBellTests({ ...params, args: args })).toEqual(listing);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['test', '--json', '--offline', '--registry', params.registryOrigin, ...args, ''].join('\n'),
    );
  });

  it('returns a failed test with all its text at exit 2', async () =>
  {
    const failure = {
      crateName: 'project',
      message: 'assertion failed',
      printedText: 'before the panic\n',
      place: null,
    };
    const result = {
      ...selection,
      tests: [{ target: { kind: 'library' }, name: 'rounds', outcome: 'failed', failure: failure }],
      counts: { passed: 0, failed: 1, leftOut: 0 },
      proof: null,
    };
    const params = await prepare(`printf '%s\\n' '${JSON.stringify({ ok: true, result: result })}'
exit 2`);

    await expect(callBellTests({ ...params, args: [] })).resolves.toEqual(result);
  });

  it.each([
    { body: 'echo bad', message: 'without a readable result' },
    { body: `echo '${JSON.stringify({ ok: true, result: listing })}'; exit 2`, message: 'disagrees' },
    {
      body: `echo '{"ok":false,"error":{"code":"build-failed","message":"Broken.","fix":"Run bell build."}}'; exit 1`,
      message: 'Broken.\nRun bell build.',
    },
  ])('reports $message', async ({ body, message }) =>
  {
    await expect(callBellTests(await prepare(body))).rejects.toThrow(message);
  });

  it('recognises the project of a compiler error through a link to the folder', async () =>
  {
    const projectFolder = await realpath(await createTemporaryFolder());
    const place = { path: 'src/lib.rt', line: 42, column: 8 };
    const errors = [{ crateName: 'project', message: 'Unknown value.', place: place }];
    const error = {
      code: 'build-failed',
      message: 'Broken.',
      fix: 'Run bell build.',
      rejectedSources: { projectName: 'project', projectFolder: projectFolder, errors: errors },
    };
    const params = await prepare(`echo '${JSON.stringify({ ok: false, error: error })}'; exit 1`);
    const link = join(params.folderPath, 'workspace');

    await symlink(projectFolder, link, 'dir');
    await expect(callBellTests({ ...params, folderPath: link, args: [] })).rejects.toMatchObject({
      message: 'Broken.\nRun bell build.',
      projectName: 'project',
      findings: [{ place: place, message: 'Unknown value.' }],
    });
  });

  it('starts nothing after cancellation', async () =>
  {
    const params = await prepare('touch started');

    await expect(callBellTests({ ...params, signal: AbortSignal.abort() })).rejects.toThrow('cancelled');
    expect(existsSync(join(params.folderPath, 'started'))).toBe(false);
  });

  it('interrupts a running bell and waits for it to close', async () =>
  {
    const params = await prepare(`trap 'touch stopped; exit 130' INT
touch started
while :; do sleep 0.1; done`);
    const controller = new AbortController();
    const ended = expect(callBellTests({ ...params, signal: controller.signal })).rejects.toThrow('cancelled');

    try
    {
      await vi.waitFor(() => expect(existsSync(join(params.folderPath, 'started'))).toBe(true), 4000);
    }
    finally
    {
      controller.abort();
      await ended;
    }

    expect(existsSync(join(params.folderPath, 'stopped'))).toBe(true);
  });
});
