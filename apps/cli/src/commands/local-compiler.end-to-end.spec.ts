import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { answerBytes } from '@rattlebell/child-process/spec-registry.fixtures';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildSpecProgramCheck, buildSpecServedProgram } from '@rattlebell/contract/package-document.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import type { SpecBellProject } from '../testing/bell-process.ts';

import { openSpecBellProject } from '../testing/bell-process.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { answerSpecPackage } from '../testing/published-programs.ts';
import { buildSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';

// Runs an unpacked compiler from RATTLE_MAC_PATH on Apple silicon. No registry has to serve it.
const compiler = process.env['RATTLE_MAC_PATH'] ?? '';
const isMac = process.platform === 'darwin' && process.arch === 'arm64';
const target = 'aarch64-darwin';

const installProject = async (): Promise<SpecBellProject> =>
{
  const project = await openSpecBellProject({
    folderPath: await realpath(
      await createTemporaryFolderOfFiles({
        [MANIFEST_FILE_NAME]: JSON.stringify(buildSpecCrateManifest({ name: 'hello_mac', root: 'src/main.rt' })),
        'src/main.rt': `fn main() -> u8 {
    println!("Hello from rattlebell");
    17
}
`,
      }),
    ),
    homeFolderPath: await createTemporaryFolder(),
    answers: {},
  });

  expect(await project.runBell(['install'])).toMatchObject({ exitStatus: 0, outcome: { result: { downloaded: [] } } });
  return project;
};

it.skipIf(isMac)('refuses this host before it looks for the compiler', { timeout: 60_000 }, async () =>
{
  const project = await installProject();

  for (const command of ['build', 'run'])
  {
    expect(await project.runBell([command, '--target', target, '--compiler', 'absent'])).toMatchObject({
      exitStatus: 1,
      outcome: { ok: false, error: { code: 'host-unsupported' } },
    });
  }

  expect(await project.runBell(['x', '--target', target, '--compiler', 'absent', '@acme/hello'])).toMatchObject({
    exitStatus: 1,
    outcome: { ok: false, error: { code: 'host-unsupported' } },
  });
  expect(project.requestPaths()).toEqual([]);
});

it.runIf(isMac && compiler !== '')(
  'builds and runs both modes without a pin or download',
  { timeout: 240_000 },
  async () =>
  {
    const compilerFolderPath = await realpath(compiler);
    const project = await installProject();
    const readProjectFiles = () =>
    {
      return Promise.all(
        [MANIFEST_FILE_NAME, LOCKFILE_FILE_NAME].map((name) => readFile(join(project.folderPath, name))),
      );
    };
    const installed = await readProjectFiles();

    expect(await project.runBell(['doctor', '--project', '--target', target, '--compiler', compilerFolderPath]))
      .toMatchObject({
        exitStatus: 0,
        outcome: {
          ok: true,
          result: {
            isHealthy: true,
            compiler: { state: 'ok', route: 'native' },
            localCompiler: { state: 'ok', folderPath: compilerFolderPath, compiler: { target: target } },
            project: { state: 'ok', isPackagesOnly: true, missing: [] },
          },
        },
      });
    expect(await readProjectFiles()).toEqual(installed);

    for (const mode of ['development', 'release'])
    {
      const folder = mode === 'development' ? 'build' : 'release';
      const options = ['--target', target, '--compiler', compilerFolderPath];

      if (mode === 'release')
      {
        options.push('--release');
      }

      expect(await project.runBell(['build', ...options])).toMatchObject({
        exitStatus: 0,
        outcome: {
          ok: true,
          result: {
            target: target,
            mode: mode,
            outputPath: join(project.folderPath, '.rattlebell', folder, target, 'hello_mac'),
            compilerFolderPath: compilerFolderPath,
            assurance: 'tested-not-proved',
            isRunnableOnHost: true,
          },
        },
      });

      const run = await project.runBell(['run', ...options]);

      expect(run.exitStatus).toBe(17);
      expect(run.events).toContainEqual({ kind: 'program-output', stream: 'stdout', line: 'Hello from rattlebell' });
      expect(await readProjectFiles()).toEqual(installed);
    }

    expect(project.requestPaths()).toEqual([]);
  },
);

it.runIf(isMac && compiler !== '')(
  'runs a published program twice with a local compiler and downloads only the document and source',
  { timeout: 240_000 },
  async () =>
  {
    const compilerFolderPath = await realpath(compiler);
    const tarball = buildSpecTarball({
      manifest: buildSpecCrateManifest({ name: 'acme__hello', version: '1.2.0', root: 'src/main.rt' }),
      files: { 'src/main.rt': 'fn main() -> u8 { println!("built from source"); 17 }\n' },
    });
    const { name, version, integrity } = tarball.version;
    const tarballPath = buildTarballPath(name, version);
    const program = buildSpecServedProgram({ name: 'hello' });
    const published = await openSpecBellProject({
      folderPath: await createTemporaryFolder(),
      homeFolderPath: await createTemporaryFolder(),
      answers: {
        ...answerSpecPackage(name, [{
          version: version,
          integrity: integrity,
          platform: [buildSpecProgramCheck([{ dependencies: {}, programs: [program] }])],
        }]),
        [tarballPath]: answerBytes(tarball.bytes),
      },
    });

    for (const options of [[], ['--offline']])
    {
      const run = await published.runBell([
        'x',
        ...options,
        '--target',
        target,
        '--compiler',
        compilerFolderPath,
        '--yes',
        '@acme/hello',
      ]);

      expect(run).toMatchObject({
        exitStatus: 17,
        outcome: {
          ok: true,
          result: { origin: 'built', route: 'native', target: target, compilerFolderPath: compilerFolderPath },
        },
      });
      expect(run.events).toContainEqual({ kind: 'program-output', stream: 'stdout', line: 'built from source' });
      expect(published.requestPaths()).toEqual([`/api/v1/packages/${name}/document`, tarballPath]);
    }
  },
);
