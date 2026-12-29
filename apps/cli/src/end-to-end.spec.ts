import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { answerBytes } from '@rattlebell/child-process/spec-registry.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import type { SpecBellProject } from './testing/bell-process.ts';

import { openSpecBellProject } from './testing/bell-process.ts';
import { specListedRelease } from './testing/compiler-release.ts';
import { buildSpecCrateManifest } from './testing/project-crates.ts';
import { answerSpecReleases } from './testing/published-programs.ts';
import { createTemporaryFolder } from './testing/temporary-folder.ts';

// Each case starts several processes, and a runner of Windows takes a while for each.
const CASE_TIMEOUT_MS = 120_000;

// A project in a folder with a space, and a registry with geometry, which depends on algebra.
const setUpSpecProject = async (
  manifest: Omit<Parameters<typeof buildSpecCrateManifest>[0], 'name'> = {},
): Promise<SpecBellProject> =>
{
  const folderPath = join(await createTemporaryFolder(), 'my app');

  await writeFolderFiles(folderPath, {
    [MANIFEST_FILE_NAME]: JSON.stringify(buildSpecCrateManifest({ name: 'app', root: 'src/lib.rt', ...manifest })),
    'src/lib.rt': '// app\n',
  });

  return openSpecBellProject({
    folderPath: folderPath,
    homeFolderPath: await createTemporaryFolder(),
    answers: {
      ...answerSpecReleases('algebra', [{ version: '1.0.0' }]),
      ...answerSpecReleases('geometry', [
        { version: '1.0.0', dependencies: { algebra: '^1.0.0' } },
        { version: '1.2.0', dependencies: { algebra: '^1.0.0' } },
        { version: '2.0.0' },
      ]),
    },
  });
};

const loadInstalledSource = (project: SpecBellProject, name: string): Promise<string> =>
{
  return readFile(join(project.folderPath, '.rattlebell/crates', name, 'src/lib.rt'), 'utf8');
};

const listInstalledNames = async (project: SpecBellProject): Promise<string[]> =>
{
  return (await readdir(join(project.folderPath, '.rattlebell/crates'))).toSorted();
};

const loadWrittenManifest = async (project: SpecBellProject): Promise<unknown> =>
{
  return JSON.parse(await readFile(join(project.folderPath, MANIFEST_FILE_NAME), 'utf8'));
};

describe('bell as a process of its own', { timeout: CASE_TIMEOUT_MS }, () =>
{
  it('adds a package with the one it depends on, in the newest version of the range', async () =>
  {
    const project = await setUpSpecProject();

    const added = await project.runBell(['add', 'geometry@^1.0.0']);

    expect(added).toMatchObject({
      exitStatus: 0,
      outcome: { ok: true, result: { added: [{ name: 'geometry', range: '^1.0.0' }] } },
    });
    expect(await loadWrittenManifest(project)).toHaveProperty('dependencies', { geometry: '^1.0.0' });
    expect(await listInstalledNames(project)).toEqual(['algebra', 'geometry']);
    expect(await loadInstalledSource(project, 'geometry')).toBe('// geometry 1.2.0\n');
    expect(await loadInstalledSource(project, 'algebra')).toBe('// algebra 1.0.0\n');
  });

  it('keeps both additions when two processes change the project together', async () =>
  {
    const project = await setUpSpecProject();

    const additions = await Promise.all([
      project.runBell(['add', 'algebra@^1.0.0']),
      project.runBell(['add', 'geometry@^2.0.0']),
    ]);

    for (const added of additions)
    {
      expect(added).toMatchObject({ exitStatus: 0, outcome: { ok: true } });
    }

    expect(await loadWrittenManifest(project)).toHaveProperty('dependencies', {
      algebra: '^1.0.0',
      geometry: '^2.0.0',
    });
    expect(await loadInstalledSource(project, 'algebra')).toBe('// algebra 1.0.0\n');
    expect(await loadInstalledSource(project, 'geometry')).toBe('// geometry 2.0.0\n');
    expect(await project.runBell(['install', '--frozen-lockfile'])).toMatchObject({
      exitStatus: 0,
      outcome: { result: { lockfileChanged: false, links: { added: [], replaced: [], removed: [] } } },
    });
  });

  it('installs what the manifest names, and changes nothing the second time', async () =>
  {
    const project = await setUpSpecProject({ dependencies: { geometry: '^1.0.0' } });

    const first = await project.runBell(['install']);
    const lockfileText = await readFile(join(project.folderPath, 'rattlebell.lock'), 'utf8');
    const second = await project.runBell(['install']);

    expect(first).toMatchObject({
      exitStatus: 0,
      outcome: { result: { lockfileChanged: true, links: { added: ['algebra', 'geometry'] } } },
    });
    expect(second).toMatchObject({
      exitStatus: 0,
      outcome: { result: { lockfileChanged: false, downloaded: [], links: { added: [], replaced: [], removed: [] } } },
    });
    expect(await readFile(join(project.folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfileText);
    expect(await loadInstalledSource(project, 'geometry')).toBe('// geometry 1.2.0\n');
  });

  it('names the newer version of a package and moves its link there', async () =>
  {
    const project = await setUpSpecProject({ dependencies: { algebra: '^1.0.0' } });

    expect((await project.runBell(['install'])).exitStatus).toBe(0);
    project.publish(answerSpecReleases('algebra', [{ version: '1.0.0' }, { version: '1.1.0' }]));

    const outdated = await project.runBell(['outdated']);
    const sourceBefore = await loadInstalledSource(project, 'algebra');
    const updated = await project.runBell(['update']);

    expect(outdated).toMatchObject({
      exitStatus: 0,
      outcome: {
        result: {
          packages: [{ name: 'algebra', lockedVersion: '1.0.0', updateVersion: '1.1.0', newestVersion: '1.1.0' }],
        },
      },
    });
    expect(sourceBefore).toBe('// algebra 1.0.0\n');
    expect(updated).toMatchObject({ exitStatus: 0, outcome: { result: { lockfileChanged: true } } });
    expect(await loadInstalledSource(project, 'algebra')).toBe('// algebra 1.1.0\n');
  });

  it('names the chain to a package, and removes it with the dependency that brought it', async () =>
  {
    const project = await setUpSpecProject({ dependencies: { geometry: '^1.0.0' } });

    expect((await project.runBell(['install'])).exitStatus).toBe(0);

    const why = await project.runBell(['why', 'algebra']);
    const removed = await project.runBell(['remove', 'geometry']);

    expect(why).toMatchObject({
      exitStatus: 0,
      outcome: { result: { name: 'algebra', chains: [[{ name: 'geometry' }, { name: 'algebra' }]] } },
    });
    expect(removed).toMatchObject({ exitStatus: 0, outcome: { result: { removed: ['geometry'] } } });
    expect(await loadWrittenManifest(project)).not.toHaveProperty('dependencies');
    expect(await listInstalledNames(project)).toEqual([]);
  });

  it('packs the project as a dry run without a login and without a request', async () =>
  {
    const project = await setUpSpecProject();

    expect(await project.runBell(['publish', '--dry-run'])).toMatchObject({
      exitStatus: 0,
      outcome: {
        result: { isDryRun: true, name: 'app', version: '1.0.0', entryPaths: ['rattlebell.json', 'src/lib.rt'] },
      },
    });
    expect(project.requestPaths()).toEqual([]);
  });

  it('hands a script its arguments as they were typed, and answers its exit status', async () =>
  {
    const project = await setUpSpecProject({ scripts: { show: `printf '<%s>\\n'`, fail: 'exit 3' } });
    const scriptArguments = ['a b', `it's`, 'say "hi"', '*', '^1.0.0', '%PATH%', '$HOME', String.raw`C:\new\\`, ''];

    const shown = await project.runBell(['run', 'show', ...scriptArguments]);

    expect(shown).toMatchObject({ exitStatus: 0, outcome: { result: { kind: 'script', name: 'show' } } });
    expect(shown.events).toEqual(scriptArguments.map((argument) =>
    {
      return { kind: 'program-output', stream: 'stdout', line: `<${argument}>` };
    }));
    expect((await project.runBell(['run', 'fail'])).exitStatus).toBe(3);
  });

  // The Docker of a hosted runner has an engine for Windows containers alone, and the engine may not be up.
  it.runIf(process.platform === 'win32')('asks for a Docker that runs the compiler', async () =>
  {
    const project = await setUpSpecProject({ rattle: SPEC_PIN });

    project.publish({
      '/api/v1/toolchain-list': answerBytes(Buffer.from(JSON.stringify({ toolchains: [specListedRelease] }))),
    });

    expect((await project.runBell(['install'])).exitStatus).toBe(0);
    expect(await project.runBell(['check'])).toMatchObject({
      exitStatus: 1,
      outcome: { ok: false, error: { code: expect.stringMatching(/^docker-not-(?:running|found)$/u) as unknown } },
    });
  });

  it.runIf(process.platform === 'win32')('changes a slash of an argument, unless MSYS_NO_PATHCONV is set', async () =>
  {
    const printFirstArgument = `'${process.execPath}' -p 'process.argv[1]'`;
    const project = await setUpSpecProject({
      scripts: { convert: printFirstArgument, keep: `MSYS_NO_PATHCONV=1 ${printFirstArgument}` },
    });

    const converted = await project.runBell(['run', 'convert', '/api']);
    const kept = await project.runBell(['run', 'keep', '/api']);

    expect(converted).toMatchObject({ exitStatus: 0, outcome: { result: { kind: 'script', name: 'convert' } } });
    expect(converted.events).toEqual([
      { kind: 'program-output', stream: 'stdout', line: expect.stringMatching(/^[A-Za-z]:.*\/api$/u) as unknown },
    ]);
    expect(kept).toMatchObject({ exitStatus: 0, outcome: { result: { kind: 'script', name: 'keep' } } });
    expect(kept.events).toEqual([{ kind: 'program-output', stream: 'stdout', line: '/api' }]);
  });
});
