import { mkdir, readdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { RecordingSpecContext } from '../testing/command-context.ts';

import { deleteFolder } from '../lib/file-system.ts';
import { createManifest, loadManifest } from '../lib/project.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  answerSpecToolchains,
  buildCreatingSpecContext,
  listSpecProjectFiles,
  SPEC_NEWEST_PIN,
  specWriteError,
} from '../testing/created-projects.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { newCommand } from './new.ts';

vi.mock('../lib/project.ts', async (importOriginal) =>
{
  const original = await importOriginal<typeof import('../lib/project.ts')>();

  return { ...original, createManifest: vi.fn(original.createManifest) };
});

vi.mock('../lib/file-system.ts', async (importOriginal) =>
{
  const original = await importOriginal<typeof import('../lib/file-system.ts')>();

  return { ...original, deleteFolder: vi.fn(original.deleteFolder) };
});

const buildSpecContext = (cwd: string): Promise<RecordingSpecContext> =>
{
  return buildCreatingSpecContext({ cwd: cwd, answerRequest: answerSpecToolchains });
};

const runSpecNew = (
  spec: Pick<RecordingSpecContext, 'context'>,
  positionals: string[],
  isProgram = false,
): ReturnType<typeof newCommand.run> =>
{
  return newCommand.run({ options: { bin: isProgram }, positionals: positionals }, spec.context);
};

describe('bell new', () =>
{
  it.each(['@acme/thing', 'acme__thing'])('makes the folder acme__thing with a library for %s', async (nameText) =>
  {
    const cwd = await createTemporaryFolder();
    const folderPath = join(cwd, 'acme__thing');
    const result = getSpecValue(await runSpecNew(await buildSpecContext(cwd), [nameText]));

    expect(result).toMatchObject({
      folderPath: folderPath,
      manifestPath: join(folderPath, 'rattlebell.json'),
      name: 'acme__thing',
      root: 'src/lib.rt',
      rattle: SPEC_NEWEST_PIN,
      installError: null,
    });
    expect(result.files.kept).toEqual([]);
    expect(await listSpecProjectFiles(folderPath)).toEqual(result.files.written.toSorted());
    expect(getSpecValue(await loadManifest(folderPath)).name).toBe('acme__thing');

    const drawn = drawSpecResult(newCommand, result);

    expect(drawn.plain).toContain('Created the project @acme/thing 0.1.0\n');
    expect(drawn.plain).toContain('  Go to its folder first: `cd acme__thing`\n');
    expect(drawn.person).toContain('Next   b check');
  });

  it('makes a program with --bin', async () =>
  {
    const cwd = await createTemporaryFolder();
    const result = getSpecValue(await runSpecNew(await buildSpecContext(cwd), ['my_program'], true));

    expect(result.root).toBe('src/main.rt');
    expect(result.files.written).toContain('src/main.rt');
    expect(result.files.written).not.toContain('src/lib.rt');
    expect(getSpecValue(await loadManifest(result.folderPath)).root).toBe('src/main.rt');
  });

  it('answers folder-exists for a folder, a file, and a link, asks no registry, and leaves each alone', async () =>
  {
    const cwd = await createTemporaryFolder();
    const spec = await buildSpecContext(cwd);

    await mkdir(join(cwd, 'a_folder'));
    await writeFile(join(cwd, 'a_file'), 'my own text');
    await symlink('nowhere', join(cwd, 'a_link'));

    for (const name of ['a_folder', 'a_file', 'a_link'])
    {
      const error = getSpecError(await runSpecNew(spec, [name]));

      expect(error.code).toBe('folder-exists');
      expect(error.message).toContain(join(cwd, name));
    }

    expect(spec.requestedUrls).toEqual([]);
    expect(await readdir(join(cwd, 'a_folder'))).toEqual([]);
    expect(await readFile(join(cwd, 'a_file'), 'utf8')).toBe('my own text');
    expect(await readlink(join(cwd, 'a_link'))).toBe('nowhere');
  });

  it.each([
    { positionals: [], code: 'invalid-request' },
    { positionals: ['one', 'two'], code: 'invalid-request' },
    { positionals: ['my-thing'], code: 'invalid-package-name' },
  ])('answers $code for the names $positionals and makes no folder', async (names) =>
  {
    const cwd = await createTemporaryFolder();

    expect(getSpecError(await runSpecNew(await buildSpecContext(cwd), names.positionals)).code).toBe(names.code);
    expect(await readdir(cwd)).toEqual([]);
  });

  it('takes its folder back when a write fails, so that the same command runs again', async () =>
  {
    const cwd = await createTemporaryFolder();

    vi.mocked(createManifest).mockResolvedValueOnce({ success: false, error: specWriteError });

    expect(getSpecError(await runSpecNew(await buildSpecContext(cwd), ['my_thing']))).toEqual(specWriteError);
    expect(await readdir(cwd)).toEqual([]);
    expect(getSpecValue(await runSpecNew(await buildSpecContext(cwd), ['my_thing'])).installError).toBeNull();
  });

  it('names the folder to delete where it could not take it back', async () =>
  {
    const cwd = await createTemporaryFolder();

    vi.mocked(createManifest).mockResolvedValueOnce({ success: false, error: specWriteError });
    vi.mocked(deleteFolder).mockResolvedValueOnce({ success: false, error: specWriteError });

    const error = getSpecError(await runSpecNew(await buildSpecContext(cwd), ['my_thing']));

    expect(error.message).toBe(specWriteError.message);
    expect(error.fix).toContain(`Delete the folder ${join(cwd, 'my_thing')} first`);
  });
});
