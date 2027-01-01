import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { packPackageFolder } from '@rattlebell/archive/pack';
import { gatherChildProcess } from '@rattlebell/child-process/child-process';
import { answerBytes } from '@rattlebell/child-process/spec-registry.fixtures';
import { checkedBuildJsonDocumentSchema } from '@rattlebell/contract/build-command';
import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildSpecProgramCheck, buildSpecServedProgram } from '@rattlebell/contract/package-document.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import type { SpecBellProject } from '../testing/bell-process.ts';

import { openSpecBellProject, runSpecBellProcess } from '../testing/bell-process.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { answerSpecPackage } from '../testing/published-programs.ts';
import { serveSpecVersions } from '../testing/served-answers.ts';
import { buildSpecTarball, serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import { installCommand } from './install.ts';

// Runs an unpacked compiler from RATTLE_MAC_PATH on Apple silicon. No registry has to serve it.
const compiler = process.env['RATTLE_MAC_PATH'] ?? '';
const isMac = process.platform === 'darwin' && process.arch === 'arm64';
const target = 'aarch64-darwin';

const installProject = async (extra: Record<string, string> = {}): Promise<SpecBellProject> =>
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
        ...extra,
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

  expect(await project.runBell(['build', '--check', '--offline', '--target', target, '--compiler', 'absent']))
    .toMatchObject({
      exitStatus: 1,
      outcome: { ok: false, error: { code: 'host-unsupported' } },
    });

  expect(await project.runBell(['x', '--target', target, '--compiler', 'absent', '@acme/hello'])).toMatchObject({
    exitStatus: 1,
    outcome: { ok: false, error: { code: 'host-unsupported' } },
  });
  for (const command of ['add', 'update', 'outdated'])
  {
    expect(await project.runBell([command, '-g', '--compiler', 'absent', '@acme/hello'])).toMatchObject({
      exitStatus: 1,
      outcome: { ok: false, error: { code: 'host-unsupported' } },
    });
  }
  expect(project.requestPaths()).toEqual([]);
});

it.runIf(isMac && compiler !== '')(
  'checks just one Mac program offline and leaves the previous programs alone after an error',
  { timeout: 360_000 },
  async () =>
  {
    const compilerFolderPath = await realpath(compiler);
    const sibling = 'bins/2048/src/main.rt';
    const project = await installProject({ [sibling]: 'fn main() -> u8 { false }\n' });
    const check = (...options: string[]) =>
    {
      return project.runBell([
        'build',
        '--check',
        '--offline',
        '--target',
        target,
        '--compiler',
        compilerFolderPath,
        ...options,
      ]);
    };

    // The Mac driver may build a program as part of a check. None of its files belong in the project.
    await writeFolderFiles(project.folderPath, {
      [`.rattlebell/release/${target}/hello_mac`]: 'earlier program',
      [`.rattlebell/build/${target}/2048`]: 'earlier sibling',
    });

    const installed = await loadSpecFolderContents(project.folderPath);
    const release = await check('--release', '--bin', 'hello_mac');

    expect(release.exitStatus).toBe(0);
    expect(checkedBuildJsonDocumentSchema.parse(release.outcome)).toMatchObject({
      ok: true,
      result: {
        checkOnly: true,
        name: 'hello_mac',
        target: target,
        mode: 'release',
        compilerFolderPath: compilerFolderPath,
        selectedProgram: 'hello_mac',
        outputPath: null,
        programs: [],
      },
    });
    expect(release.outcome).not.toHaveProperty('result.assurance');
    expect(release.outcome).not.toHaveProperty('result.isRunnableOnHost');
    expect(await loadSpecFolderContents(project.folderPath)).toEqual(installed);

    // The driver uses a different crate name for this program. Its diagnostic must lead back to the source.
    expect(await check('--bin', '2048')).toMatchObject({
      exitStatus: 1,
      outcome: {
        ok: false,
        error: {
          code: 'build-failed',
          rejectedSources: {
            projectName: 'hello_mac',
            errors: [{ crateName: 'hello_mac', place: { path: sibling, line: 1 } }],
          },
        },
      },
    });
    expect(await loadSpecFolderContents(project.folderPath)).toEqual(installed);

    await writeFile(join(project.folderPath, sibling), 'fn main() -> u8 { 4 }\n');

    const edited = await loadSpecFolderContents(project.folderPath);
    const whole = await check();

    expect(whole.exitStatus).toBe(0);
    expect(checkedBuildJsonDocumentSchema.parse(whole.outcome)).toMatchObject({
      ok: true,
      result: { checkOnly: true, mode: 'development', target: target, outputPath: null, programs: [] },
    });
    expect(whole.outcome).not.toHaveProperty('result.selectedProgram');
    expect(await loadSpecFolderContents(project.folderPath)).toEqual(edited);
    expect(project.requestPaths()).toEqual([]);
  },
);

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
  'links the offline example with a library and its dependency in both Mac build modes',
  { timeout: 360_000 },
  async () =>
  {
    // Prime the store in this process. The child processes have only the store, with no server listening.
    const examples = join(import.meta.dirname, '../../../../examples');
    const libraries = ['bell_example_greeting', 'bell_example_shout'];
    fakeRegistry.reset();

    for (const name of libraries)
    {
      const packed = getSpecValue(await packPackageFolder(join(examples, name)));
      const served = serveSpecTarball({
        version: { name: packed.manifest.name, version: packed.manifest.version, integrity: packed.integrity },
        bytes: Buffer.from(packed.bytes),
      });

      serveSpecVersions([{ ...served, dependencies: packed.manifest.dependencies }]);
    }

    const app = join(examples, 'bell_example_app');
    const folderPath = await createTemporaryFolderOfFiles({
      [MANIFEST_FILE_NAME]: await readFile(join(app, MANIFEST_FILE_NAME)),
      'src/main.rt': await readFile(join(app, 'src/main.rt')),
    });
    const machine = await createSpecMachine({ cwd: folderPath });
    getSpecValue(
      await installCommand.run(
        { options: { 'frozen-lockfile': null }, positionals: [] },
        machine.buildContext({ isOffline: false }),
      ),
    );

    const bell = (...argv: string[]) =>
    {
      return runSpecBellProcess({
        folderPath: folderPath,
        homeFolderPath: machine.homeFolderPath,
        registryUrl: SPEC_REGISTRY_URL,
        argv: [...argv, '--offline'],
      });
    };
    const lockfile = join(folderPath, LOCKFILE_FILE_NAME);
    const locked = await readFile(lockfile);
    await rm(join(folderPath, '.rattlebell'), { recursive: true });

    expect(await bell('install', '--frozen-lockfile')).toMatchObject({
      exitStatus: 0,
      outcome: { ok: true, result: { lockfileChanged: false, downloaded: [], links: { added: libraries } } },
    });

    const options = ['--target', target, '--compiler', await realpath(compiler)];
    const installed = await loadSpecFolderContents(folderPath);
    expect(await bell('build', '--check', ...options)).toMatchObject({ exitStatus: 0, outcome: { ok: true } });
    expect(await loadSpecFolderContents(folderPath)).toEqual(installed);

    // The example exits with the volume from greeting multiplied by ten in shout.
    for (const mode of [[], ['--release']])
    {
      expect(await bell('run', ...options, ...mode)).toMatchObject({ exitStatus: 10, outcome: { ok: true } });
      expect(await readFile(lockfile)).toEqual(locked);
    }
  },
);

it.runIf(isMac && compiler !== '')(
  'runs and keeps a published program with a local compiler and downloads only the document and source',
  { timeout: 360_000 },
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
    const home = await createTemporaryFolder();
    const published = await openSpecBellProject({
      folderPath: await createTemporaryFolder(),
      homeFolderPath: home,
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

    const commandFolder = join(home, 'bin');
    const command = join(commandFolder, 'hello');
    const options = ['-g', '--offline', '--compiler', compilerFolderPath, '@acme/hello'];

    expect(await published.runBell(['add', '--yes', ...options])).toMatchObject({
      exitStatus: 0,
      outcome: {
        ok: true,
        result: {
          outcome: 'added',
          compilerFolderPath: compilerFolderPath,
          commandFolder: commandFolder,
          commands: [{ name: 'hello', origin: 'built', path: command }],
        },
      },
    });
    const kept = await gatherChildProcess({
      command: [command],
      folderPath: published.folderPath,
      env: {},
      timeout: null,
    });

    expect(kept.outcome).toEqual({ kind: 'exited', exitCode: 17 });
    expect(kept.outputText.trim()).toBe('built from source');
    expect(await published.runBell(['update', '--dry-run', ...options])).toMatchObject({
      exitStatus: 0,
      outcome: { ok: true, result: { isDryRun: true, packages: [{ outcome: 'unchanged' }] } },
    });

    const exported = await published.runBell(['ls', '-g', '--export']);

    expect(exported).toMatchObject({ exitStatus: 0, outcome: { ok: true, result: { packages: [{ name: name }] } } });
    expect(JSON.stringify(exported.outcome)).not.toContain(compilerFolderPath);
    expect(published.requestPaths()).toEqual([`/api/v1/packages/${name}/document`, tarballPath]);
  },
);
