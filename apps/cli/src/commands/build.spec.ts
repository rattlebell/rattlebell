import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Manifest } from '@rattlebell/contract/manifest';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ToolchainStore } from '../lib/toolchain-store.ts';

import { chmod, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { integritySchema, integrityToHexDigest } from '@rattlebell/contract/versions';

import { createCredentialsStore } from '../lib/credentials.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadManifest, loadProject } from '../lib/project.ts';
import { buildRegistryClient } from '../lib/registry.ts';
import { createPackageStore } from '../lib/store.ts';
import { createToolchainStore } from '../lib/toolchain-store.ts';
import { planBuild } from '../resolve/build-plan.ts';
import { countTerminalWrites, SPEC_SUPPORTED_HOST } from '../testing/command-context.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildCommand } from './build.ts';

vi.mock('../lib/project.ts', () =>
{
  return { loadProject: vi.fn(), loadManifest: vi.fn() };
});

vi.mock('../lib/lockfile.ts', () =>
{
  return { loadInstalledLockfile: vi.fn() };
});

const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;
const SPEC_REGISTRY_URL = 'https://registry.example.com';
const SPEC_RATTLE = 'b'.repeat(40);

const buildSpecManifest = (params: {
  name: string;
  dependencies: Record<string, unknown>;
}): Manifest =>
{
  return manifestSchema.parse({
    name: params.name,
    version: '1.0.0',
    description: 'A crate of the spec.',
    license: 'MIT',
    dependencies: params.dependencies,
  });
};

const rootManifest = buildSpecManifest({ name: 'app', dependencies: { geometry: '^1.0.0' } });
const geometryManifest = buildSpecManifest({ name: 'geometry', dependencies: {} });

const lockfile = lockfileSchema.parse({
  formatVersion: 1,
  toolchain: { rattle: SPEC_RATTLE, target: 'x86_64-linux', integrity: SPEC_INTEGRITY },
  packages: {
    geometry: { source: 'registry', version: '1.0.0', integrity: SPEC_INTEGRITY, dependencies: [] },
  },
});

type SpecFixture = {
  projectFolderPath: string;
  rattleHome: string;
  callsPath: string;
  argumentsPath: string;
};

const buildFakeCompilerScript = (fixture: SpecFixture): string =>
{
  return `#!/bin/sh
echo run >> '${fixture.callsPath}'
: > '${fixture.argumentsPath}'
for argument in "$@"
do
  printf '%s\\n' "$argument" >> '${fixture.argumentsPath}'
done
echo 'compiling one'
echo 'warning one' >&2
echo 'compiling two'
echo 'warning two' >&2
exit "$SPEC_EXIT_CODE"
`;
};

const createSpecFixture = async (): Promise<SpecFixture> =>
{
  const projectFolderPath = await createTemporaryFolder();
  const rattleHome = await createTemporaryFolder();

  const fixture: SpecFixture = {
    projectFolderPath: projectFolderPath,
    rattleHome: rattleHome,
    callsPath: join(rattleHome, 'calls'),
    argumentsPath: join(rattleHome, 'arguments'),
  };

  await mkdir(join(rattleHome, 'build'));
  await writeFile(join(rattleHome, 'build', 'rattle'), buildFakeCompilerScript(fixture));
  await chmod(join(rattleHome, 'build', 'rattle'), 0o755);

  return fixture;
};

const pinnedRootManifest = manifestSchema.parse({ ...rootManifest, rattle: SPEC_RATTLE });

// A darwin machine without user ids, so no container can run the compiler as the user.
const SPEC_UNSUPPORTED_HOST: CommandContext['host'] = {
  platform: 'darwin',
  arch: 'arm64',
  loadCpuInfoText: () => Promise.resolve(null),
  user: null,
};

const SPEC_CONTAINER_HOST: CommandContext['host'] = {
  platform: 'darwin',
  arch: 'arm64',
  loadCpuInfoText: () => Promise.resolve(null),
  user: { userId: 501, groupId: 20 },
};

// A docker that answers the probe, records the arguments of a run, and adds SPEC_STDERR_LINE to its stderr.
const createSpecDocker = async (fixture: SpecFixture): Promise<string> =>
{
  const binFolderPath = await createTemporaryFolder();
  const compilerScript = buildFakeCompilerScript(fixture).replace(
    '#!/bin/sh\n',
    `#!/bin/sh
[ "$1" = version ] && exit 0
[ -n "$SPEC_STDERR_LINE" ] && echo "$SPEC_STDERR_LINE" >&2
`,
  );

  await writeFile(join(binFolderPath, 'docker'), compilerScript);
  await chmod(join(binFolderPath, 'docker'), 0o755);

  return binFolderPath;
};

const SPEC_NO_AVX2_HOST: CommandContext['host'] = {
  platform: 'linux',
  arch: 'x64',
  loadCpuInfoText: () => Promise.resolve('processor\t: 0\nflags\t\t: fpu sse2 avx\n'),
  user: { userId: 1000, groupId: 1000 },
};

// Puts the compiler into the store folder of the pinned toolchain, as bell toolchain install does.
const installSpecToolchain = async (
  fixture: SpecFixture,
  integrity: string = SPEC_INTEGRITY,
): Promise<{ toolchains: ToolchainStore; rattleHome: string; }> =>
{
  const storeFolderPath = await createTemporaryFolder();
  const rattleHome = join(
    storeFolderPath,
    'x86_64-linux',
    SPEC_RATTLE,
    integrityToHexDigest(integritySchema.parse(integrity)),
  );

  await mkdir(join(rattleHome, 'build'), { recursive: true });
  await writeFile(join(rattleHome, 'build', 'rattle'), buildFakeCompilerScript(fixture));
  await chmod(join(rattleHome, 'build', 'rattle'), 0o755);

  return { toolchains: createToolchainStore(storeFolderPath), rattleHome: rattleHome };
};

const arrangeInstalledProject = (fixture: SpecFixture, projectManifest: Manifest = rootManifest): void =>
{
  vi.mocked(loadProject).mockResolvedValue({
    success: true,
    value: { folderPath: fixture.projectFolderPath, manifest: projectManifest },
  });
  vi.mocked(loadInstalledLockfile).mockResolvedValue({ success: true, value: lockfile });
  vi.mocked(loadManifest).mockImplementation((folderPath) =>
  {
    if (folderPath === `${fixture.projectFolderPath}/.rattlebell/crates/geometry`)
    {
      return Promise.resolve({ success: true, value: geometryManifest });
    }

    return Promise.resolve({
      success: false,
      error: { code: 'manifest-not-found', message: `No manifest in ${folderPath}.`, fix: 'Run bell init.' },
    });
  });
};

const buildSpecContext = (params: {
  fixture: SpecFixture;
  env: Record<string, string>;
  toolchains: ToolchainStore;
  host: CommandContext['host'];
}): { context: CommandContext; events: CommandEvent[]; } =>
{
  const events: CommandEvent[] = [];

  const context: CommandContext = {
    cwd: params.fixture.projectFolderPath,
    env: params.env,
    registryUrl: SPEC_REGISTRY_URL,
    registry: buildRegistryClient({ registryUrl: SPEC_REGISTRY_URL, fetch: fetch }, null),
    token: null,
    fetch: fetch,
    credentials: createCredentialsStore('/nowhere/credentials.json'),
    store: createPackageStore('/nowhere/store'),
    toolchains: params.toolchains,
    host: params.host,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    report: (event) =>
    {
      events.push(event);
    },
  };

  return { context: context, events: events };
};

const planSpecCommand = (params: {
  fixture: SpecFixture;
  rattleHome: string;
}): string[] =>
{
  const plan = planBuild({
    lockfile: lockfile,
    rootManifest: rootManifest,
    crateManifests: { [geometryManifest.name]: geometryManifest },
    rattleHome: params.rattleHome,
    projectFolderPath: params.fixture.projectFolderPath,
    outputPath: `${params.fixture.projectFolderPath}/.rattlebell/build/app`,
  });

  if (!plan.success || plan.value.steps[0] === undefined)
  {
    throw new Error('The spec plan failed.');
  }

  return plan.value.steps[0].command;
};

const runSpecBuild = (params: {
  fixture: SpecFixture;
  env: Record<string, string>;
  print: boolean;
  toolchains?: ToolchainStore;
  host?: CommandContext['host'];
}): ReturnType<typeof buildCommand.run> =>
{
  const spec = buildSpecContext({
    fixture: params.fixture,
    env: params.env,
    toolchains: params.toolchains ?? createToolchainStore('/nowhere/toolchains'),
    host: params.host ?? SPEC_SUPPORTED_HOST,
  });

  return buildCommand.run({ options: { print: params.print }, positionals: [] }, spec.context);
};

describe('buildCommand', () =>
{
  let fixture: SpecFixture;

  beforeEach(async () =>
  {
    fixture = await createSpecFixture();
    arrangeInstalledProject(fixture);
  });

  afterEach(() =>
  {
    vi.restoreAllMocks();
  });

  it('answers the commands of the plan under --print and runs none', async () =>
  {
    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' },
      print: true,
    });

    expect(outcome).toEqual({
      success: true,
      value: { isPrintOnly: true, commands: [planSpecCommand({ fixture: fixture, rattleHome: fixture.rattleHome })] },
    });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
    expect(await isPathPresent(join(fixture.projectFolderPath, '.rattlebell', 'build'))).toBe(false);
  });

  it('prints the compiler under $RATTLE_HOME when RATTLE_HOME is not set', async () =>
  {
    const outcome = await runSpecBuild({ fixture: fixture, env: {}, print: true });

    expect(outcome).toEqual({
      success: true,
      value: { isPrintOnly: true, commands: [planSpecCommand({ fixture: fixture, rattleHome: '$RATTLE_HOME' })] },
    });

    if (!outcome.success || !outcome.value.isPrintOnly)
    {
      throw new Error('The build did not print.');
    }

    expect(outcome.value.commands[0]?.[0]).toBe('$RATTLE_HOME/build/rattle');
  });

  it('answers compiler-not-found when RATTLE_HOME holds no build/rattle', async () =>
  {
    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.projectFolderPath },
      print: false,
    });

    expect(outcome).toMatchObject({ success: false, error: { code: 'compiler-not-found' } });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it.each<{ title: string; env: Record<string, string>; }>([
    { title: 'is not set', env: {} },
    { title: 'is empty', env: { RATTLE_HOME: '' } },
  ])('answers toolchain-not-pinned when RATTLE_HOME $title and rattlebell.json pins no toolchain', async (testCase) =>
  {
    const outcome = await runSpecBuild({ fixture: fixture, env: testCase.env, print: false });

    expect(outcome).toMatchObject({ success: false, error: { code: 'toolchain-not-pinned' } });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('asks for the lockfile of the project with bell build as the command to run again, and passes on its failure', async () =>
  {
    const error = {
      code: 'not-installed',
      message: 'The project folder holds no rattlebell.lock.',
      fix: 'Run bell install.',
    } as const;
    vi.mocked(loadInstalledLockfile).mockResolvedValue({ success: false, error: error });

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' },
      print: false,
    });

    expect(outcome).toEqual({ success: false, error: error });
    expect(loadInstalledLockfile).toHaveBeenCalledWith(fixture.projectFolderPath, 'bell build');
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('answers not-installed when the link of a crate holds no manifest', async () =>
  {
    vi.mocked(loadManifest).mockResolvedValue({
      success: false,
      error: { code: 'manifest-not-found', message: 'No manifest.', fix: 'Run bell init.' },
    });

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' },
      print: false,
    });

    if (outcome.success)
    {
      throw new Error('The build succeeded.');
    }

    expect(outcome.error.code).toBe('not-installed');
    expect(outcome.error.message).toContain('.rattlebell/crates/geometry');
  });

  it('runs the compiler with the arguments of the plan and reports each line it writes', async () =>
  {
    const spec = buildSpecContext({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' },
      toolchains: createToolchainStore('/nowhere/toolchains'),
      host: SPEC_SUPPORTED_HOST,
    });

    const outcome = await buildCommand.run({ options: { print: false }, positionals: [] }, spec.context);

    const linesOf = (stream: 'stdout' | 'stderr'): string[] =>
    {
      return spec.events.flatMap((event) =>
      {
        return event.kind === 'compiler-output' && event.stream === stream ? [event.line] : [];
      });
    };

    expect(outcome).toEqual({
      success: true,
      value: {
        isPrintOnly: false,
        outputPath: `${fixture.projectFolderPath}/.rattlebell/build/app`,
        isRunnableOnHost: true,
      },
    });
    expect(spec.events).toHaveLength(5);
    expect(spec.events[0]).toEqual({ kind: 'activity', label: 'Compiling app', progress: null });
    expect(linesOf('stdout')).toEqual(['compiling one', 'compiling two']);
    expect(linesOf('stderr')).toEqual(['warning one', 'warning two']);
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(
      `${planSpecCommand({ fixture: fixture, rattleHome: fixture.rattleHome }).slice(1).join('\n')}\n`,
    );
    expect(await isPathPresent(join(fixture.projectFolderPath, '.rattlebell', 'build'))).toBe(true);
  });

  it('answers build-failed with the exit code of the compiler', async () =>
  {
    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '3' },
      print: false,
    });

    if (outcome.success)
    {
      throw new Error('The build succeeded.');
    }

    expect(outcome.error.code).toBe('build-failed');
    expect(outcome.error.message).toContain('app');
    expect(outcome.error.message).toContain('3');
    expect(await readFile(fixture.callsPath, 'utf8')).toBe('run\n');
  });

  it('answers file-system-failed when the output folder cannot be created, and runs no compiler', async () =>
  {
    await writeFile(join(fixture.projectFolderPath, '.rattlebell'), 'a file where the folder belongs');

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' },
      print: false,
    });

    if (outcome.success)
    {
      throw new Error('The build succeeded.');
    }

    expect(outcome.error.code).toBe('file-system-failed');
    expect(outcome.error.message).toContain(`${fixture.projectFolderPath}/.rattlebell/build`);
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('writes nothing to the terminal under --print and in a build', async () =>
  {
    const env = { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' };

    const writeCount = await countTerminalWrites(async () =>
    {
      const printed = await runSpecBuild({ fixture: fixture, env: env, print: true });
      const built = await runSpecBuild({ fixture: fixture, env: env, print: false });

      expect(printed.success).toBe(true);
      expect(built.success).toBe(true);
    });

    expect(writeCount).toBe(0);
  });

  it.each<{ title: string; host: CommandContext['host']; }>([
    { title: 'a darwin arm64 machine without user ids', host: SPEC_UNSUPPORTED_HOST },
    { title: 'x86-64 Linux without AVX2', host: SPEC_NO_AVX2_HOST },
  ])('answers host-unsupported on $title before the toolchain lookup, and runs no compiler', async (testCase) =>
  {
    const outcome = await runSpecBuild({ fixture: fixture, env: {}, print: false, host: testCase.host });

    expect(outcome).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('answers host-unsupported for the compiler of RATTLE_HOME on a darwin machine without user ids', async () =>
  {
    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' },
      print: false,
      host: SPEC_UNSUPPORTED_HOST,
    });

    expect(outcome).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('runs the compiler of RATTLE_HOME on x86-64 Linux without AVX2 as before, with no CPU check', async () =>
  {
    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: fixture.rattleHome, SPEC_EXIT_CODE: '0' },
      print: false,
      host: SPEC_NO_AVX2_HOST,
    });

    expect(outcome).toEqual({
      success: true,
      value: {
        isPrintOnly: false,
        outputPath: `${fixture.projectFolderPath}/.rattlebell/build/app`,
        isRunnableOnHost: true,
      },
    });
    expect(await readFile(fixture.callsPath, 'utf8')).toBe('run\n');
  });

  it('answers toolchain-not-installed when rattlebell.json pins a toolchain the store does not hold', async () =>
  {
    arrangeInstalledProject(fixture, pinnedRootManifest);

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: {},
      print: false,
      toolchains: createToolchainStore(await createTemporaryFolder()),
    });

    expect(outcome).toMatchObject({ success: false, error: { code: 'toolchain-not-installed' } });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('answers toolchain-not-installed when the store holds the pinned commit only under another integrity', async () =>
  {
    arrangeInstalledProject(fixture, pinnedRootManifest);
    const installed = await installSpecToolchain(fixture, `sha256-${'B'.repeat(43)}=`);

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { SPEC_EXIT_CODE: '0' },
      print: false,
      toolchains: installed.toolchains,
    });

    expect(outcome).toMatchObject({ success: false, error: { code: 'toolchain-not-installed' } });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('answers toolchain-not-installed when rattlebell.lock locks no toolchain for the pin', async () =>
  {
    arrangeInstalledProject(fixture, pinnedRootManifest);
    vi.mocked(loadInstalledLockfile).mockResolvedValue({
      success: true,
      value: lockfileSchema.parse({ formatVersion: 1, packages: lockfile.packages }),
    });
    const installed = await installSpecToolchain(fixture);

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { SPEC_EXIT_CODE: '0' },
      print: false,
      toolchains: installed.toolchains,
    });

    expect(outcome).toMatchObject({ success: false, error: { code: 'toolchain-not-installed' } });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('runs the compiler of the store folder of the pinned and installed toolchain', async () =>
  {
    arrangeInstalledProject(fixture, pinnedRootManifest);
    const installed = await installSpecToolchain(fixture);

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { SPEC_EXIT_CODE: '0' },
      print: false,
      toolchains: installed.toolchains,
    });

    expect(outcome).toEqual({
      success: true,
      value: {
        isPrintOnly: false,
        outputPath: `${fixture.projectFolderPath}/.rattlebell/build/app`,
        isRunnableOnHost: true,
      },
    });
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(
      `${planSpecCommand({ fixture: fixture, rattleHome: installed.rattleHome }).slice(1).join('\n')}\n`,
    );
  });

  it('prints the compiler of the store folder under --print on an unsupported host with an installed pin', async () =>
  {
    arrangeInstalledProject(fixture, pinnedRootManifest);
    const installed = await installSpecToolchain(fixture);

    const outcome = await runSpecBuild({
      fixture: fixture,
      env: {},
      print: true,
      toolchains: installed.toolchains,
      host: SPEC_UNSUPPORTED_HOST,
    });

    expect(outcome).toEqual({
      success: true,
      value: {
        isPrintOnly: true,
        commands: [planSpecCommand({ fixture: fixture, rattleHome: installed.rattleHome })],
      },
    });
    expect(await isPathPresent(fixture.callsPath)).toBe(false);
  });

  it('prints the compiler under $RATTLE_HOME on an unsupported host without a pin', async () =>
  {
    const outcome = await runSpecBuild({ fixture: fixture, env: {}, print: true, host: SPEC_UNSUPPORTED_HOST });

    expect(outcome).toEqual({
      success: true,
      value: { isPrintOnly: true, commands: [planSpecCommand({ fixture: fixture, rattleHome: '$RATTLE_HOME' })] },
    });
  });

  describe('on a host that runs the compiler in a container', () =>
  {
    const runContainerBuild = async (env: Record<string, string>): ReturnType<typeof buildCommand.run> =>
    {
      const dockerFolderPath = await createSpecDocker(fixture);

      return runSpecBuild({
        fixture: fixture,
        env: { RATTLE_HOME: fixture.rattleHome, PATH: `${dockerFolderPath}:/usr/bin:/bin`, ...env },
        print: false,
        host: SPEC_CONTAINER_HOST,
      });
    };

    it('answers docker-not-found when no docker is on the PATH', async () =>
    {
      const outcome = await runSpecBuild({
        fixture: fixture,
        env: { RATTLE_HOME: fixture.rattleHome, PATH: '/nowhere', SPEC_EXIT_CODE: '0' },
        print: false,
        host: SPEC_CONTAINER_HOST,
      });

      expect(outcome).toMatchObject({ success: false, error: { code: 'docker-not-found' } });
    });

    it('runs the compiler of RATTLE_HOME in docker with the mounts of the plan', async () =>
    {
      const crateFolderPath = await createTemporaryFolder();

      await mkdir(join(fixture.projectFolderPath, '.rattlebell', 'crates'), { recursive: true });
      await symlink(crateFolderPath, join(fixture.projectFolderPath, '.rattlebell', 'crates', 'geometry'));

      const outcome = await runContainerBuild({ SPEC_EXIT_CODE: '0' });
      const dockerArguments = (await readFile(fixture.argumentsPath, 'utf8')).trimEnd().split('\n');
      const outputFolderPath = `${fixture.projectFolderPath}/.rattlebell/build`;
      const compilerCommand = planSpecCommand({ fixture: fixture, rattleHome: fixture.rattleHome });

      expect(outcome).toEqual({
        success: true,
        value: {
          isPrintOnly: false,
          outputPath: `${outputFolderPath}/app`,
          isRunnableOnHost: false,
        },
      });
      expect(dockerArguments[0]).toBe('run');
      expect(dockerArguments).toContain(
        `type=bind,source=${await realpath(fixture.rattleHome)},target=${fixture.rattleHome},readonly`,
      );
      expect(dockerArguments).toContain(
        `type=bind,source=${await realpath(fixture.projectFolderPath)},target=${fixture.projectFolderPath},readonly`,
      );
      expect(dockerArguments).toContain(
        `type=bind,source=${await realpath(crateFolderPath)},target=${crateFolderPath},readonly`,
      );
      expect(dockerArguments).toContain(
        `type=bind,source=${await realpath(outputFolderPath)},target=${outputFolderPath}`,
      );
      expect(dockerArguments.slice(-compilerCommand.length)).toEqual(compilerCommand);
      expect(buildCommand.text(outcome.success ? outcome.value : { isPrintOnly: true, commands: [] })).toContain(
        'x86-64 Linux',
      );
    });

    it('answers host-unsupported when the container exits with 132', async () =>
    {
      const outcome = await runContainerBuild({ SPEC_EXIT_CODE: '132' });

      expect(outcome).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    });

    it('answers host-unsupported when the container exits with 255 after an exec format error', async () =>
    {
      const outcome = await runContainerBuild({
        SPEC_EXIT_CODE: '255',
        SPEC_STDERR_LINE: 'exec /x: exec format error',
      });

      expect(outcome).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    });

    it('prints the rattle build command under --print', async () =>
    {
      const outcome = await runSpecBuild({
        fixture: fixture,
        env: { RATTLE_HOME: fixture.rattleHome },
        print: true,
        host: SPEC_CONTAINER_HOST,
      });

      expect(outcome).toEqual({
        success: true,
        value: { isPrintOnly: true, commands: [planSpecCommand({ fixture: fixture, rattleHome: fixture.rattleHome })] },
      });
    });
  });
});
