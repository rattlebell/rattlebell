import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';

import { buildSpecFoundationCompiler, SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecImportedToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';

import type { RecordingSpecContext } from '../testing/command-context.ts';
import type { InitResult } from './init.ts';

import { loadManifest } from '../lib/project.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildRecordingSpecContext,
  buildSpecCommandContextFromFetch,
  countTerminalWrites,
} from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { initCommand } from './init.ts';

const buildListedToolchain = (version: string): ImportedToolchain =>
{
  return buildSpecImportedToolchain({
    compiler: buildSpecFoundationCompiler(version),
    importedAt: '2026-12-21T10:00:00.000Z',
    proofKit: null,
  });
};

const buildListAnswer = (toolchains: ImportedToolchain[]): Response =>
{
  return Response.json({ toolchains: toolchains });
};

const buildSpecContext = (cwd: string): RecordingSpecContext =>
{
  return buildRecordingSpecContext({
    cwd: cwd,
    answers: [buildListAnswer([buildListedToolchain('0.1.0-preview.3'), buildListedToolchain('0.1.0-preview.2')])],
  });
};

const runSpecInit = (
  spec: Pick<RecordingSpecContext, 'context'>,
  input: { from: boolean; positionals: string[]; } = { from: false, positionals: [] },
): ReturnType<typeof initCommand.run> =>
{
  return initCommand.run({ options: { from: input.from }, positionals: input.positionals }, spec.context);
};

const createSpecProjectFolder = async (name: string): Promise<string> =>
{
  const folderPath = join(await createTemporaryFolder(), name);

  await mkdir(folderPath);

  return folderPath;
};

const expectUnpinnedProject = async (folderPath: string, result: InitResult, reason: string): Promise<void> =>
{
  expect(result.rattle).toBeNull();
  expect(result.pinError?.message).toContain(reason);
  expect(drawSpecResult(initCommand, result)).toEqual({
    person: `
  ✓ Created rattlebell.json for my_thing 0.1.0

  ▲ It pins no Rattle compiler yet
    ${result.pinError?.message}
    Run b toolchain install later to set the pin
`,
    plain: `Created rattlebell.json for my_thing 0.1.0
warning  It pins no Rattle compiler yet
  ${result.pinError?.message}
  Run \`bell toolchain install\` later to set the pin
`,
  });
  expect(getSpecValue(await loadManifest(folderPath)).rattle).toBeNull();
};

describe('bell init', () =>
{
  it('writes a manifest that loadManifest reads, pinned to the newest release of the registry', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const result = getSpecValue(await runSpecInit(buildSpecContext(folderPath)));

    expect(result).toEqual({
      manifestPath: manifestPath,
      name: 'my_thing',
      version: '0.1.0',
      rattle: SPEC_PIN,
      pinError: null,
      imported: null,
    });
    expect(drawSpecResult(initCommand, result)).toEqual({
      person: `
  ✓ Created rattlebell.json for my_thing 0.1.0
    Compiler ${SPEC_PIN}

  Next   b add <name>   add a dependency
         b install      write the lockfile, also without a dependency
`,
      plain: `Created rattlebell.json for my_thing 0.1.0
  Compiler ${SPEC_PIN}
`,
    });
    expect(getSpecValue(await loadManifest(folderPath))).toMatchObject({
      name: 'my_thing',
      description: 'The package my_thing.',
      license: 'MIT',
      rattle: SPEC_PIN,
    });
  });

  it('writes a manifest without a pin when the registry lists no toolchain', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = buildRecordingSpecContext({ cwd: folderPath, answers: [buildListAnswer([])] });

    await expectUnpinnedProject(folderPath, getSpecValue(await runSpecInit(spec)), 'The registry lists no toolchain');
  });

  it('writes a manifest without a pin when the registry does not answer', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const context = buildSpecCommandContextFromFetch({
      cwd: folderPath,
      env: {},
      fetch: () => Promise.reject(new TypeError('fetch failed')),
      report: () => undefined,
    });
    const result = getSpecValue(await runSpecInit({ context: context }));

    expect(result.pinError?.code).toBe('registry-unreachable');
    await expectUnpinnedProject(folderPath, result, result.pinError?.message ?? 'no reason');
  });

  it('answers manifest-exists before it asks the registry, and leaves rattlebell.json unchanged', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const text = '{ "not": "a manifest" ';
    const spec = buildSpecContext(folderPath);

    await writeFile(manifestPath, text);

    const error = getSpecError(await runSpecInit(spec));

    expect(error.code).toBe('manifest-exists');
    expect(error.message).toContain(manifestPath);
    expect(await readFile(manifestPath, 'utf8')).toBe(text);
    expect(spec.requestedUrls).toEqual([]);
  });

  it('leaves a rattlebell.json that was written while the registry answered', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const context = buildSpecCommandContextFromFetch({
      cwd: folderPath,
      env: {},
      fetch: async () =>
      {
        await writeFile(manifestPath, 'by hand');

        return buildListAnswer([]);
      },
      report: () => undefined,
    });

    expect(getSpecError(await runSpecInit({ context: context })).code).toBe('manifest-exists');
    expect(await readFile(manifestPath, 'utf8')).toBe('by hand');
  });

  it('answers invalid-package-name for a folder whose name is no crate name and writes nothing', async () =>
  {
    const folderPath = await createSpecProjectFolder('My-Thing');
    const error = getSpecError(await runSpecInit(buildSpecContext(folderPath)));

    expect(error.code).toBe('invalid-package-name');
    expect(error.fix).toContain('my_thing');
    expect(await readdir(folderPath)).toEqual([]);
  });

  it.each([
    { from: false, positionals: ['Rattle.json'], problem: 'only behind --from' },
    { from: true, positionals: ['Rattle.json', 'BUILD'], problem: 'one file, but got: Rattle.json BUILD' },
  ])('refuses the arguments $positionals with --from as $from', async ({ from, positionals, problem }) =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = buildSpecContext(folderPath);
    const error = getSpecError(await runSpecInit(spec, { from: from, positionals: positionals }));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain(problem);
    expect(error.fix).toContain('bell init [--from [<file>]]');
    expect(await readdir(folderPath)).toEqual([]);
    expect(spec.requestedUrls).toEqual([]);
  });

  it.each([
    { positionals: [], problem: 'holds no project file' },
    { positionals: ['lib/Rattle.json'], problem: 'lib/Rattle.json' },
  ])('answers foreign-manifest-not-found for --from $positionals', async ({ positionals, problem }) =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = buildSpecContext(folderPath);
    const error = getSpecError(await runSpecInit(spec, { from: true, positionals: positionals }));

    expect(error.code).toBe('foreign-manifest-not-found');
    expect(error.message).toContain(problem);
    expect(error.fix).toContain('maraca.toml, Seed.toml, rattlery.json, Rattle.json, BUILD.bazel, BUILD');
    expect(await readdir(folderPath)).toEqual([]);
    expect(spec.requestedUrls).toEqual([]);
  });

  it('answers manifest-exists for --from before it looks for a file', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await writeFile(join(folderPath, 'rattlebell.json'), '{}');

    const error = getSpecError(
      await runSpecInit(buildSpecContext(folderPath), { from: true, positionals: ['nowhere/Rattle.json'] }),
    );

    expect(error.code).toBe('manifest-exists');
  });

  it('reports what it waits for through context.report and writes nothing to the terminal', async () =>
  {
    const spec = buildSpecContext(await createSpecProjectFolder('my_thing'));

    expect(await countTerminalWrites(() => runSpecInit(spec))).toBe(0);
    expect(spec.reportedEvents.map((event) => event.kind)).toEqual(['activity']);
  });
});
