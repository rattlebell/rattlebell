import { mkdir, readdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { listFolderFilePaths } from '@rattlebell/archive/archive.fixtures';
import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';

import { createManifest, loadManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue, specWriteError } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext, buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { newCommand } from './new.ts';

vi.mock('../lib/project.ts', { spy: true });

const buildSpecContext = async (cwd: string): Promise<FakeRegistrySpecContext> =>
{
  return buildFakeRegistrySpecContext({ cwd: cwd, store: createPackageStore(await createTemporaryFolder()) });
};

const runSpecNew = (
  spec: Pick<FakeRegistrySpecContext, 'context'>,
  positionals: string[],
  isProgram = false,
): ReturnType<typeof newCommand.run> =>
{
  return newCommand.run({ options: { bin: isProgram }, positionals: positionals }, spec.context);
};

describe('bell new', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    fakeRegistry.answerRoute('GET /api/v1/toolchain-list', [
      buildJsonAnswer(200, { toolchains: [specListedRelease] }),
    ]);
  });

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
      rattle: SPEC_PIN,
      hasProofKit: true,
      installError: null,
      youngFixes: [],
      waitingFixes: [],
    });
    expect(result.files.kept).toEqual([]);
    expect((await listFolderFilePaths(folderPath)).filter((path) => !path.startsWith('.rattlebell/')))
      .toEqual(result.files.written.toSorted());
    expect(getSpecValue(await loadManifest(folderPath)).name).toBe('acme__thing');

    const drawn = drawSpecResult(newCommand, result);

    expect(drawn.plain).toContain('Created the project @acme/thing 0.1.0\n');
    expect(drawn.plain).toContain('  Go to its folder first: `cd acme__thing`\n');
    expect(drawn.person).toContain('Next   b check');
  });

  it('names the fixes of its install in both forms of its result', async () =>
  {
    const result = getSpecValue(await runSpecNew(await buildSpecContext(await createTemporaryFolder()), ['my_thing']));
    const fix = {
      name: packageNameSchema.parse('json'),
      version: versionSchema.parse('1.0.1'),
      publishedAt: '2025-12-31T21:00:00.000Z',
      closedAdvisories: [buildSpecVersionAdvisory()],
    };
    const drawn = drawSpecResult(newCommand, {
      ...result,
      youngFixes: [{ ...fix, ageMs: 10_800_000 }],
      waitingFixes: [{
        ...fix,
        youngVersions: [{
          ...fix,
          reason: {
            kind: 'too-young',
            comesOfAgeAt: '2026-01-03T21:00:00.000Z',
            remainingMs: 248_400_000,
            acceptanceRefusal: null,
          },
        }],
      }],
    });

    for (const text of [drawn.person, drawn.plain])
    {
      expect(text).toContain('Skipped the minimum release age to close an advisory: 1 package\n');
      expect(text).toContain('json 1.0.1, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): ');
      expect(text).toContain('Closes an advisory, but waits for the minimum release age: 1 package\n');
      expect(text).toContain('json 1.0.1 closes RATTLEBELL-2026-0001 (high). ');
      expect(text).toContain('2026-01-03T21:00:00.000Z');
    }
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

    expect(fakeRegistry.requests).toEqual([]);
    expect(await readdir(join(cwd, 'a_folder'))).toEqual([]);
    expect(await readFile(join(cwd, 'a_file'), 'utf8')).toBe('my own text');
    expect(await readlink(join(cwd, 'a_link'))).toBe('nowhere');
  });

  it.each([
    { positionals: [], code: 'invalid-request' },
    { positionals: ['one', 'two'], code: 'invalid-request' },
    { positionals: ['my-thing'], code: 'invalid-package-name' },
    { positionals: ['con'], code: 'invalid-package-name' },
    { positionals: ['lpt9'], code: 'invalid-package-name' },
  ])('answers $code for the names $positionals and makes no folder', async (names) =>
  {
    const cwd = await createTemporaryFolder();

    expect(getSpecError(await runSpecNew(await buildSpecContext(cwd), names.positionals)).code).toBe(names.code);
    expect(await readdir(cwd)).toEqual([]);
  });

  it('leaves its folder and names it when a write fails', async () =>
  {
    const cwd = await createTemporaryFolder();
    const folderPath = join(cwd, 'my_thing');

    vi.mocked(createManifest).mockResolvedValueOnce({ success: false, error: specWriteError });

    const error = getSpecError(await runSpecNew(await buildSpecContext(cwd), ['my_thing']));

    expect(error).toMatchObject({ code: specWriteError.code, message: specWriteError.message });
    expect(error.fix).toContain(`${specWriteError.fix} \`bell new\` made the folder ${folderPath}, which stays`);
    expect(await readdir(folderPath)).toContain('README.md');
  });

  it('deletes no file that was written into its folder while the registry answered', async () =>
  {
    const cwd = await createTemporaryFolder();
    const folderPath = join(cwd, 'my_thing');
    const context = buildSpecCommandContextFromFetch({
      cwd: cwd,
      env: {},
      fetch: async (...request) =>
      {
        await writeFile(join(folderPath, 'rattlebell.json'), 'by hand');

        return fakeRegistry.fetch(...request);
      },
      report: () => undefined,
    });
    const error = getSpecError(await runSpecNew({ context: context }, ['my_thing']));

    expect(error.code).toBe('manifest-exists');
    expect(error.fix).toContain(`made the folder ${folderPath}, which stays`);
    expect(error.fix).not.toContain('bell init');
    expect(await readFile(join(folderPath, 'rattlebell.json'), 'utf8')).toBe('by hand');
  });
});
