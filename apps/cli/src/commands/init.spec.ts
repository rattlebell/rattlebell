import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { RecordingSpecContext } from '../testing/command-context.ts';
import type { CreatedProject } from './create-project.ts';

import { createManifest, loadManifest } from '../lib/project.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { countTerminalWrites } from '../testing/command-context.ts';
import {
  answerSpecToolchains,
  buildCreatingSpecContext,
  listSpecProjectFiles,
  SPEC_NEWEST_PIN,
  specWriteError,
} from '../testing/created-projects.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { initCommand } from './init.ts';

vi.mock('../lib/project.ts', async (importOriginal) =>
{
  const original = await importOriginal<typeof import('../lib/project.ts')>();

  return { ...original, createManifest: vi.fn(original.createManifest) };
});

const SCAFFOLD_PATHS = [
  '.gitignore',
  'README.md',
  'AGENTS.md',
  '.github/workflows/package.yml',
  'proofs/Lib.antt',
  'src/lib.rt',
];
const PROJECT_FILE_PATHS = ['rattlebell.json', 'rattlebell.lock'];

const buildSpecContext = (cwd: string): Promise<RecordingSpecContext> =>
{
  return buildCreatingSpecContext({ cwd: cwd, answerRequest: answerSpecToolchains });
};

const runSpecInit = (spec: Pick<RecordingSpecContext, 'context'>): ReturnType<typeof initCommand.run> =>
{
  return initCommand.run({ options: {}, positionals: [] }, spec.context);
};

const createSpecProjectFolder = async (name: string): Promise<string> =>
{
  const folderPath = join(await createTemporaryFolder(), name);

  await mkdir(folderPath);

  return folderPath;
};

const writeSpecFile = async (folderPath: string, path: string, content: string): Promise<void> =>
{
  await mkdir(dirname(join(folderPath, path)), { recursive: true });
  await writeFile(join(folderPath, path), content);
};

const expectUnpinnedProject = async (folderPath: string, result: CreatedProject, reason: string): Promise<void> =>
{
  expect(result.rattle).toBeNull();
  expect(result.pinError?.message).toContain(reason);
  expect(result.installError).toBeNull();

  const drawn = drawSpecResult(initCommand, result);

  expect(drawn.plain).toContain(`warning  It pins no Rattle compiler yet
  ${result.pinError?.message}
  Run \`bell toolchain install\` later to set the pin
`);
  expect(drawn.person).toContain('Next   b toolchain install');
  expect(getSpecValue(await loadManifest(folderPath)).rattle).toBeNull();
  expect(await listSpecProjectFiles(folderPath)).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].toSorted());
};

describe('bell init in a folder without sources', () =>
{
  it('writes a library with its manifest, pinned to the newest release, and its lockfile', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildSpecContext(folderPath);
    const result = getSpecValue(await runSpecInit(spec));

    expect(result).toEqual({
      folderPath: folderPath,
      manifestPath: join(folderPath, 'rattlebell.json'),
      name: 'my_thing',
      version: '0.1.0',
      root: 'src/lib.rt',
      files: { written: [...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS], kept: [] },
      installError: null,
      rattle: SPEC_NEWEST_PIN,
      pinError: null,
    });
    expect(drawSpecResult(initCommand, result).plain).toBe(`Created the project my_thing 0.1.0
  Compiler ${SPEC_NEWEST_PIN}
  Wrote ${[...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].join(', ')}
`);
    expect(drawSpecResult(initCommand, result).person).toContain('Next   b check');
    expect(getSpecValue(await loadManifest(folderPath))).toMatchObject({
      name: 'my_thing',
      description: 'The package my_thing.',
      license: 'MIT',
      rattle: SPEC_NEWEST_PIN,
    });
    expect(await listSpecProjectFiles(folderPath)).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].toSorted());
    // The install takes the list the pin came from.
    expect(spec.requestedUrls).toHaveLength(1);
  });

  it('writes the lockfile also where CI is set', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildCreatingSpecContext({
      cwd: folderPath,
      answerRequest: answerSpecToolchains,
      env: { CI: 'true' },
    });
    const result = getSpecValue(await runSpecInit(spec));

    expect(result.installError).toBeNull();
    expect(result.files.written).toContain('rattlebell.lock');
  });

  it('overwrites no file that stands there and says what to add to the .gitignore', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await writeSpecFile(folderPath, 'README.md', 'my own text');
    await writeSpecFile(folderPath, '.gitignore', 'node_modules\n');

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.files.kept).toEqual(['.gitignore', 'README.md']);
    expect(await readFile(join(folderPath, 'README.md'), 'utf8')).toBe('my own text');
    expect(await readFile(join(folderPath, '.gitignore'), 'utf8')).toBe('node_modules\n');

    const { plain } = drawSpecResult(initCommand, result);

    expect(plain).toContain('  Left unchanged .gitignore, README.md\n');
    expect(plain).toContain('Add `.rattlebell/` to it');
  });

  it('writes nothing through a link', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const elsewherePath = await createTemporaryFolder();

    await symlink(elsewherePath, join(folderPath, '.github'));

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.files.kept).toEqual(['.github/workflows/package.yml']);
    expect(await readdir(elsewherePath)).toEqual([]);
  });

  it('writes a project without a pin when the registry lists no toolchain', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildCreatingSpecContext({
      cwd: folderPath,
      answerRequest: () => Promise.resolve(Response.json({ toolchains: [] })),
    });

    await expectUnpinnedProject(folderPath, getSpecValue(await runSpecInit(spec)), 'The registry lists no toolchain');
  });

  it('writes a project without a pin when the registry does not answer', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const spec = await buildCreatingSpecContext({
      cwd: folderPath,
      answerRequest: () => Promise.reject(new TypeError('fetch failed')),
    });
    const result = getSpecValue(await runSpecInit(spec));

    expect(result.pinError?.code).toBe('registry-unreachable');
    await expectUnpinnedProject(folderPath, result, result.pinError?.message ?? 'no reason');
  });

  it('keeps the project and says why when the install fails before the lockfile', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const filePath = join(await createTemporaryFolder(), 'a-file');

    await writeFile(filePath, '');

    const spec = await buildCreatingSpecContext({
      cwd: folderPath,
      answerRequest: answerSpecToolchains,
      storePath: join(filePath, 'store'),
    });
    const result = getSpecValue(await runSpecInit(spec));

    expect(result.installError?.code).toBe('file-system-failed');
    expect(result.files.written).toEqual([...SCAFFOLD_PATHS, 'rattlebell.json']);

    const drawn = drawSpecResult(initCommand, result);

    expect(drawn.plain).toContain(`warning  The install did not finish\n  ${result.installError?.message}\n`);
    expect(drawn.person).toContain('Next   b install');
  });

  it('names the lockfile among the written files also when the install fails behind it', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await symlink(await createTemporaryFolder(), join(folderPath, '.rattlebell'));

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.installError?.code).toBe('project-folder-linked');
    expect(result.files.written).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS]);
  });

  it('ends whole when it runs again after the manifest could not be written', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    vi.mocked(createManifest).mockResolvedValueOnce({ success: false, error: specWriteError });

    expect(getSpecError(await runSpecInit(await buildSpecContext(folderPath)))).toEqual(specWriteError);
    expect(await listSpecProjectFiles(folderPath)).toEqual(SCAFFOLD_PATHS.toSorted());

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.files).toEqual({ written: PROJECT_FILE_PATHS, kept: [] });
    expect(result.installError).toBeNull();
    expect(await listSpecProjectFiles(folderPath)).toEqual([...SCAFFOLD_PATHS, ...PROJECT_FILE_PATHS].toSorted());
  });
});

describe('bell init in a folder with sources', () =>
{
  it.each([
    { sourcePath: 'src/lib.rs', root: 'src/lib.rs' },
    { sourcePath: 'src/main.rt', root: 'src/main.rt' },
    { sourcePath: 'bins/serve/src/main.rt', root: 'src/lib.rt' },
  ])('writes the manifest with the root $root and the lockfile alone beside $sourcePath', async (sources) =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    await writeSpecFile(folderPath, sources.sourcePath, 'fn main() {}\n');

    const result = getSpecValue(await runSpecInit(await buildSpecContext(folderPath)));

    expect(result.root).toBe(sources.root);
    expect(result.files).toEqual({ written: PROJECT_FILE_PATHS, kept: [] });
    expect(getSpecValue(await loadManifest(folderPath)).root).toBe(sources.root);
    expect(await listSpecProjectFiles(folderPath)).toEqual([sources.sourcePath, ...PROJECT_FILE_PATHS].toSorted());
  });
});

describe('bell init', () =>
{
  it('answers manifest-exists before it asks the registry, and leaves rattlebell.json unchanged', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const text = '{ "not": "a manifest" ';
    const spec = await buildSpecContext(folderPath);

    await writeFile(manifestPath, text);

    const error = getSpecError(await runSpecInit(spec));

    expect(error.code).toBe('manifest-exists');
    expect(error.message).toContain(manifestPath);
    expect(await readFile(manifestPath, 'utf8')).toBe(text);
    expect(spec.requestedUrls).toEqual([]);
    expect(await readdir(folderPath)).toEqual(['rattlebell.json']);
  });

  it('writes no file beside a rattlebell.json that was written while the registry answered', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const spec = await buildCreatingSpecContext({
      cwd: folderPath,
      answerRequest: async () =>
      {
        await writeFile(manifestPath, 'by hand');

        return answerSpecToolchains();
      },
    });

    expect(getSpecError(await runSpecInit(spec)).code).toBe('manifest-exists');
    expect(await readFile(manifestPath, 'utf8')).toBe('by hand');
    expect(await readdir(folderPath)).toEqual(['rattlebell.json']);
  });

  it('answers manifest-exists for a rattlebell.json that appears right before its own', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    vi.mocked(createManifest).mockResolvedValueOnce({ success: true, value: 'exists' });

    expect(getSpecError(await runSpecInit(await buildSpecContext(folderPath))).code).toBe('manifest-exists');
  });

  it('answers invalid-package-name for a folder whose name is no crate name and writes nothing', async () =>
  {
    const folderPath = await createSpecProjectFolder('My-Thing');
    const error = getSpecError(await runSpecInit(await buildSpecContext(folderPath)));

    expect(error.code).toBe('invalid-package-name');
    expect(error.fix).toContain('my_thing');
    expect(await readdir(folderPath)).toEqual([]);
  });

  it('reports what it waits for through context.report and writes nothing to the terminal', async () =>
  {
    const spec = await buildSpecContext(await createSpecProjectFolder('my_thing'));

    expect(await countTerminalWrites(() => runSpecInit(spec))).toBe(0);
    expect(new Set(spec.reportedEvents.map((event) => event.kind))).toEqual(new Set(['activity']));
  });
});
