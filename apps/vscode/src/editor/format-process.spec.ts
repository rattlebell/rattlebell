import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { callBellFormat } from './format-process.ts';

const source = '// π 😀\r\nfn main( ){}\r\n';
const formatted = '// π 😀\r\nfn main() {}\r\n';
const answer = { source: 'stdin', isChanged: true, isCheck: false, text: formatted };

const prepare = async (document: unknown, status = 0, readInput = true) =>
{
  const folderPath = await createTemporaryFolder();
  const programFolder = await createSpecProgram(
    'my bell',
    `printf '%s\\n' "$@" > arguments
${readInput ? 'cat > input' : ''}
echo 'activity' >&2
printf '%s\\n' '${JSON.stringify(document)}'
exit ${status}
`,
  );

  return {
    bellPath: join(programFolder, 'my bell'),
    folderPath: folderPath,
    registryOrigin: 'https://registry.example',
    signal: new AbortController().signal,
    path: '-a file.rt',
    text: source,
  };
};

describe('callBellFormat', () =>
{
  it('passes the name after -- and sends the exact unsaved text offline', async () =>
  {
    const params = await prepare({ ok: true, result: answer });

    expect(await callBellFormat(params)).toBe(formatted);
    expect(await readFile(join(params.folderPath, 'input'), 'utf8')).toBe(source);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      ['fmt', '--json', '--offline', '--registry', params.registryOrigin, '--stdin', '--', params.path, ''].join('\n'),
    );
    expect(existsSync(join(params.folderPath, params.path))).toBe(false);
  });

  it.each(['', formatted])('returns unchanged text, even when it is empty', async (text) =>
  {
    const params = await prepare({ ok: true, result: { ...answer, isChanged: false, text: text } });

    expect(await callBellFormat({ ...params, text: text })).toBe(text);
  });

  it.each([
    { title: 'no text', result: { ...answer, text: undefined } },
    { title: 'a check', result: { ...answer, isCheck: true } },
    { title: 'a patch', result: { ...answer, isCheck: true, diff: 'a patch' } },
    { title: 'a change it denies', result: { ...answer, isChanged: false } },
    { title: 'a change it did not make', result: { ...answer, text: source } },
    { title: 'an empty replacement for code', result: { ...answer, text: '\n' } },
    {
      title: 'a project',
      result: {
        source: 'project',
        isCheck: false,
        fileCount: 0,
        changed: [],
        failed: [],
        skipped: [],
        hasProofKit: true,
      },
    },
  ])('never replaces a buffer with $title', async ({ result }) =>
  {
    const params = await prepare({ ok: true, result: result });

    await expect(callBellFormat(params)).rejects.toThrow('bell fmt');
  });

  it('refuses an unsuccessful status and a successful answer after an incomplete write', async () =>
  {
    const ok = { ok: true, result: answer };

    await expect(callBellFormat(await prepare(ok, 1))).rejects.toThrow('disagrees');
    const params = await prepare(ok, 0, false);
    await expect(callBellFormat({ ...params, text: 'a'.repeat(4 * 1024 * 1024) })).rejects.toThrow('input');
  });

  it('reports the reason and fix even where the command refused the call before reading', async () =>
  {
    const error = { code: 'format-failed', message: 'Unexpected token.', fix: 'Check the file.' };
    const params = await prepare({ ok: false, error: error }, 1, false);

    await expect(callBellFormat({ ...params, text: 'a'.repeat(4 * 1024 * 1024) })).rejects.toThrow(
      'Unexpected token.\nCheck the file.',
    );
  });

  it('starts nothing after cancellation', async () =>
  {
    const params = await prepare({ ok: true, result: answer });

    await expect(callBellFormat({ ...params, signal: AbortSignal.abort() })).rejects.toThrow('cancelled');
    expect(existsSync(join(params.folderPath, 'arguments'))).toBe(false);
  });
});
