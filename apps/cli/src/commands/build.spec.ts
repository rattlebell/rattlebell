import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { TestedToolchainStore, ToolchainStore } from '../lib/toolchain-store.ts';

import { chmod, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';
import { integritySchema } from '@rattlebell/contract/versions';

import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { createTestedToolchainStore, createToolchainStore } from '../lib/toolchain-store.ts';
import { planBuild } from '../resolve/build-plan.ts';
import {
  buildSpecCommandContextFromFetch,
  countTerminalWrites,
  SPEC_CONTAINER_HOST,
  SPEC_SUPPORTED_HOST,
  SPEC_UNSUPPORTED_HOST,
} from '../testing/command-context.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import {
  arrangeSpecInstalledProject,
  SPEC_LOCKED_TOOLCHAIN,
  specAppLockfile,
  specAppManifest,
  specGeometryManifest,
  specPinnedAppManifest,
} from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { specLockedTestedToolchain } from '../testing/tested-toolchain.ts';
import { buildCommand } from './build.ts';

vi.mock('../lib/project.ts', () =>
{
  return { loadProject: vi.fn(), loadManifest: vi.fn() };
});

vi.mock('../lib/lockfile.ts', () =>
{
  return { loadInstalledLockfile: vi.fn() };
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

const SPEC_NO_AVX2_HOST: CommandContext['host'] = {
  platform: 'linux',
  arch: 'x64',
  loadCpuInfoText: () => Promise.resolve('processor\t: 0\nflags\t\t: fpu sse2 avx\n'),
  user: { userId: 1000, groupId: 1000 },
};

// Puts the compiler into the store folder of the pinned toolchain, as bell toolchain install does.
const installSpecToolchain = async (
  fixture: SpecFixture,
  integrity: string = SPEC_LOCKED_TOOLCHAIN.integrity,
): Promise<{ toolchains: ToolchainStore; rattleHome: string; }> =>
{
  const toolchains = createToolchainStore(await createTemporaryFolder());
  const rattleHome = toolchains.getFolderPath({
    ...SPEC_LOCKED_TOOLCHAIN,
    integrity: integritySchema.parse(integrity),
  });

  await mkdir(join(rattleHome, 'build'), { recursive: true });
  await writeFile(join(rattleHome, 'build', 'rattle'), buildFakeCompilerScript(fixture));
  await chmod(join(rattleHome, 'build', 'rattle'), 0o755);

  return { toolchains: toolchains, rattleHome: rattleHome };
};

const buildSpecContext = (params: {
  fixture: SpecFixture;
  env: Record<string, string>;
  toolchains: ToolchainStore;
  host: CommandContext['host'];
}): { context: CommandContext; events: CommandEvent[]; } =>
{
  const events: CommandEvent[] = [];

  const context = buildSpecCommandContextFromFetch({
    cwd: params.fixture.projectFolderPath,
    env: params.env,
    fetch: fetch,
    store: createPackageStore('/nowhere/store'),
    toolchains: params.toolchains,
    host: params.host,
    report: (event) =>
    {
      events.push(event);
    },
  });

  return { context: context, events: events };
};

const planSpecCommand = (params: {
  fixture: SpecFixture;
  rattleHome: string;
}): string[] =>
{
  const plan = planBuild({
    lockfile: specAppLockfile,
    rootManifest: specAppManifest,
    crateManifests: { [specGeometryManifest.name]: specGeometryManifest },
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

  return buildCommand.run({ options: { print: params.print, target: null }, positionals: [] }, spec.context);
};

describe('buildCommand', () =>
{
  let fixture: SpecFixture;

  beforeEach(async () =>
  {
    fixture = await createSpecFixture();
    arrangeSpecInstalledProject({ projectFolderPath: fixture.projectFolderPath, projectManifest: specAppManifest });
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

  it('runs the compiler of a RATTLE_HOME relative to the folder bell runs in', async () =>
  {
    const outcome = await runSpecBuild({
      fixture: fixture,
      env: { RATTLE_HOME: relative(fixture.projectFolderPath, fixture.rattleHome), SPEC_EXIT_CODE: '0' },
      print: false,
    });

    expect(outcome).toMatchObject({ success: true });
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(
      `${planSpecCommand({ fixture: fixture, rattleHome: fixture.rattleHome }).slice(1).join('\n')}\n`,
    );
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

    const outcome = await buildCommand.run({ options: { print: false, target: null }, positionals: [] }, spec.context);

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
    arrangeSpecInstalledProject({
      projectFolderPath: fixture.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });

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
    arrangeSpecInstalledProject({
      projectFolderPath: fixture.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });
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
    arrangeSpecInstalledProject({
      projectFolderPath: fixture.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });
    vi.mocked(loadInstalledLockfile).mockResolvedValue({
      success: true,
      value: lockfileSchema.parse({ formatVersion: 1, packages: specAppLockfile.packages }),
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
    arrangeSpecInstalledProject({
      projectFolderPath: fixture.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });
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
    arrangeSpecInstalledProject({
      projectFolderPath: fixture.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });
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

  describe('--target', () =>
  {
    // An Apple silicon Mac without user ids and without docker, so a build that falls back to the container fails.
    const MAC_HOST = SPEC_UNSUPPORTED_HOST;

    const runTargetBuild = async (params: {
      target: string;
      host?: CommandContext['host'];
      env?: Record<string, string>;
      print?: boolean;
      isInstalled?: boolean;
    }): Promise<{
      outcome: Awaited<ReturnType<typeof buildCommand.run>>;
      events: CommandEvent[];
      rattleHome: string;
    }> =>
    {
      const testedToolchains: TestedToolchainStore = createTestedToolchainStore(await createTemporaryFolder());
      const rattleHome = testedToolchains.getFolderPath(specLockedTestedToolchain);

      if (params.isInstalled ?? true)
      {
        await mkdir(join(rattleHome, 'build'), { recursive: true });
        await writeFile(join(rattleHome, 'build', 'rattle'), buildFakeCompilerScript(fixture), { mode: 0o755 });
      }

      const events: CommandEvent[] = [];
      const context = buildSpecCommandContextFromFetch({
        cwd: fixture.projectFolderPath,
        env: { SPEC_EXIT_CODE: '0', ...params.env },
        fetch: fetch,
        store: createPackageStore('/nowhere/store'),
        testedToolchains: testedToolchains,
        host: params.host ?? MAC_HOST,
        report: (event) =>
        {
          events.push(event);
        },
      });
      const outcome = await buildCommand.run(
        { options: { print: params.print ?? false, target: params.target }, positionals: [] },
        context,
      );

      return { outcome: outcome, events: events, rattleHome: rattleHome };
    };

    const lockTestedToolchain = (): void =>
    {
      vi.mocked(loadInstalledLockfile).mockResolvedValue({
        success: true,
        value: { ...specAppLockfile, testedToolchain: specLockedTestedToolchain },
      });
    };

    beforeEach(() =>
    {
      arrangeSpecInstalledProject({
        projectFolderPath: fixture.projectFolderPath,
        projectManifest: specPinnedAppManifest,
      });
      lockTestedToolchain();
    });

    it('builds natively on an Apple silicon Mac with the tested toolchain, into a folder of its own', async () =>
    {
      const build = await runTargetBuild({ target: 'aarch64-darwin' });
      const outputPath = `${fixture.projectFolderPath}/.rattlebell/build/aarch64-darwin/app`;
      const compilerArguments = (await readFile(fixture.argumentsPath, 'utf8')).trimEnd().split('\n');

      expect(build.outcome).toEqual({
        success: true,
        value: {
          isPrintOnly: false,
          outputPath: outputPath,
          isRunnableOnHost: true,
          assurance: 'tested-not-proved',
          testedToolchain: specLockedTestedToolchain,
        },
      });
      expect(compilerArguments.slice(0, 2)).toEqual(['build', '--unproved']);
      expect(compilerArguments[compilerArguments.indexOf('--output') + 1]).toBe(outputPath);
      expect(compilerArguments).toContain(`core=${build.rattleHome}/library/core/src/lib.rt`);
      expect(await isPathPresent(join(fixture.projectFolderPath, '.rattlebell/build/aarch64-darwin'))).toBe(true);
    });

    it('says that the executable is tested, not proved, and names the port and the license it puts into it', async () =>
    {
      const build = await runTargetBuild({ target: 'aarch64-darwin' });

      if (!build.outcome.success)
      {
        throw new Error('The build failed.');
      }

      const text = buildCommand.text(build.outcome.value);

      expect(text).toContain('It is tested, not proved');
      expect(text).toContain('never counts as accepted');
      expect(text).toContain(
        `${specLockedTestedToolchain.port.repository} at ${specLockedTestedToolchain.port.commit}`,
      );
      expect(text).toContain('The program holds code of the port under GPL-3.0-only');
    });

    it('says nothing of a license when the port puts no code into the program', () =>
    {
      const text = buildCommand.text({
        isPrintOnly: false,
        outputPath: '/app',
        isRunnableOnHost: true,
        assurance: 'tested-not-proved',
        testedToolchain: {
          ...specLockedTestedToolchain,
          port: { ...specLockedTestedToolchain.port, programLicense: null },
        },
      });

      expect(text).toContain('It is tested, not proved');
      expect(text).not.toContain('The program holds code');
    });

    it('takes the tested toolchain though RATTLE_HOME is set, and says so', async () =>
    {
      const build = await runTargetBuild({ target: 'aarch64-darwin', env: { RATTLE_HOME: '/nowhere/rattle' } });

      expect(build.outcome.success).toBe(true);
      expect(build.events[0]).toMatchObject({ kind: 'notice' });
      expect(JSON.stringify(build.events[0])).toContain('RATTLE_HOME is set');
    });

    it('answers build-failed when the compiler of the port fails', async () =>
    {
      const build = await runTargetBuild({ target: 'aarch64-darwin', env: { SPEC_EXIT_CODE: '3' } });

      expect(build.outcome).toMatchObject({ success: false, error: { code: 'build-failed' } });
    });

    it.each([
      { title: 'x86-64 Linux', host: SPEC_SUPPORTED_HOST },
      { title: 'an Intel Mac', host: { ...SPEC_CONTAINER_HOST, arch: 'x64' } },
    ])('answers host-unsupported on $title and runs nothing', async (testCase) =>
    {
      const build = await runTargetBuild({ target: 'aarch64-darwin', host: testCase.host });

      expect(build.outcome).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
      expect(await isPathPresent(fixture.callsPath)).toBe(false);
    });

    it('prints the command on any host with the toolchain installed', async () =>
    {
      const build = await runTargetBuild({ target: 'aarch64-darwin', print: true, host: SPEC_SUPPORTED_HOST });

      if (!build.outcome.success || !build.outcome.value.isPrintOnly)
      {
        throw new Error('The build did not print.');
      }

      expect(build.outcome.value.commands[0]?.[0]).toBe(`${build.rattleHome}/build/rattle`);
      expect(await isPathPresent(fixture.callsPath)).toBe(false);
    });

    it('answers toolchain-not-installed when the store does not hold the toolchain, and builds in no container', async () =>
    {
      const build = await runTargetBuild({ target: 'aarch64-darwin', isInstalled: false });

      expect(build.outcome).toMatchObject({ success: false, error: { code: 'toolchain-not-installed' } });
      expect(build.outcome.success ? '' : build.outcome.error.fix).toContain(
        'bell toolchain install --target aarch64-darwin',
      );
    });

    it('answers toolchain-not-installed when the lockfile locks no tested toolchain', async () =>
    {
      vi.mocked(loadInstalledLockfile).mockResolvedValue({ success: true, value: specAppLockfile });

      const build = await runTargetBuild({ target: 'aarch64-darwin' });

      expect(build.outcome).toMatchObject({ success: false, error: { code: 'toolchain-not-installed' } });
    });

    it('answers toolchain-not-installed when rattlebell.json pins another commit than the tested toolchain', async () =>
    {
      arrangeSpecInstalledProject({
        projectFolderPath: fixture.projectFolderPath,
        projectManifest: { ...specPinnedAppManifest, rattle: rattleRevisionSchema.parse('d'.repeat(40)) },
      });
      lockTestedToolchain();

      const build = await runTargetBuild({ target: 'aarch64-darwin' });

      expect(build.outcome).toMatchObject({ success: false, error: { code: 'toolchain-not-installed' } });
      expect(await isPathPresent(fixture.callsPath)).toBe(false);
    });

    it('takes the Docker route on a Mac without --target, though the lockfile locks a tested toolchain', async () =>
    {
      const outcome = await runSpecBuild({
        fixture: fixture,
        env: { RATTLE_HOME: fixture.rattleHome, PATH: '/nowhere', SPEC_EXIT_CODE: '0' },
        print: false,
        host: SPEC_CONTAINER_HOST,
      });

      expect(outcome).toMatchObject({ success: false, error: { code: 'docker-not-found' } });
    });

    it('builds as without the option for x86_64-linux', async () =>
    {
      const build = await runTargetBuild({
        target: 'x86_64-linux',
        host: SPEC_SUPPORTED_HOST,
        env: { RATTLE_HOME: fixture.rattleHome },
      });

      expect(build.outcome).toEqual({
        success: true,
        value: {
          isPrintOnly: false,
          outputPath: `${fixture.projectFolderPath}/.rattlebell/build/app`,
          isRunnableOnHost: true,
        },
      });
    });

    it('answers invalid-request for a target bell does not know', async () =>
    {
      const build = await runTargetBuild({ target: 'aarch64-linux' });

      expect(build.outcome).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    });
  });

  describe('on a host that runs the compiler in a container', () =>
  {
    // The run of the fake docker is the fake compiler, which adds SPEC_STDERR_LINE to its stderr.
    const runContainerBuild = async (env: Record<string, string>): ReturnType<typeof buildCommand.run> =>
    {
      const docker = await createSpecDocker(`[ -n "$SPEC_STDERR_LINE" ] && echo "$SPEC_STDERR_LINE" >&2
${buildFakeCompilerScript(fixture)}`);

      return runSpecBuild({
        fixture: fixture,
        env: { RATTLE_HOME: fixture.rattleHome, PATH: `${docker.folderPath}:/usr/bin:/bin`, ...env },
        print: false,
        host: SPEC_CONTAINER_HOST,
      });
    };

    const loadDockerArguments = async (): Promise<string[]> =>
    {
      return (await readFile(fixture.argumentsPath, 'utf8')).trimEnd().split('\n');
    };

    const getOptionValues = (dockerArguments: string[], option: string): string[] =>
    {
      return dockerArguments.filter((_, i) => dockerArguments[i - 1] === option);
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
      const dockerArguments = await loadDockerArguments();
      const outputFolderPath = `${fixture.projectFolderPath}/.rattlebell/build`;
      const [compilerPath, ...compilerArguments] = planSpecCommand({
        fixture: fixture,
        rattleHome: fixture.rattleHome,
      });

      expect(outcome).toEqual({
        success: true,
        value: {
          isPrintOnly: false,
          outputPath: `${outputFolderPath}/app`,
          isRunnableOnHost: false,
        },
      });
      expect(dockerArguments[0]).toBe('run');
      // The output lies inside the read-only mount of the project, so its writable mount comes last.
      expect(getOptionValues(dockerArguments, '--mount')).toEqual([
        `type=bind,source=${await realpath(fixture.rattleHome)},target=${fixture.rattleHome},readonly`,
        `type=bind,source=${await realpath(fixture.projectFolderPath)},target=${fixture.projectFolderPath},readonly`,
        `type=bind,source=${await realpath(crateFolderPath)},target=${crateFolderPath},readonly`,
        `type=bind,source=${await realpath(outputFolderPath)},target=${outputFolderPath}`,
      ]);
      expect(dockerArguments[dockerArguments.indexOf('--entrypoint') + 1]).toBe(compilerPath);
      expect(dockerArguments.slice(-compilerArguments.length)).toEqual(compilerArguments);
      expect(buildCommand.text(outcome.success ? outcome.value : { isPrintOnly: true, commands: [] })).toContain(
        'x86-64 Linux',
      );
    });

    it('runs the compiler under the init of Docker without a name, a network, or a variable of its own', async () =>
    {
      await runContainerBuild({ SPEC_EXIT_CODE: '0' });
      const dockerArguments = await loadDockerArguments();

      expect(dockerArguments).toContain('--init');
      expect(getOptionValues(dockerArguments, '--env')).toEqual(['TINI_KILL_PROCESS_GROUP=1']);
      expect(getOptionValues(dockerArguments, '--network')).toEqual(['none']);
      expect(getOptionValues(dockerArguments, '--user')).toEqual(['501:20']);
      expect(dockerArguments).not.toContain('--name');
    });

    it('builds with a crate whose link leads to a path that holds a comma', async () =>
    {
      const crateFolderPath = join(await createTemporaryFolder(), 'my,geometry');

      await mkdir(crateFolderPath);
      await mkdir(join(fixture.projectFolderPath, '.rattlebell', 'crates'), { recursive: true });
      await symlink(crateFolderPath, join(fixture.projectFolderPath, '.rattlebell', 'crates', 'geometry'));

      const outcome = await runContainerBuild({ SPEC_EXIT_CODE: '0' });

      expect(outcome).toMatchObject({ success: true });
      expect(getOptionValues(await loadDockerArguments(), '--mount')).toContain(
        `type=bind,"source=${await realpath(crateFolderPath)}","target=${crateFolderPath}",readonly`,
      );
    });

    it('answers build-failed with the code of docker run when Docker refuses the run', async () =>
    {
      const outcome = await runContainerBuild({ SPEC_EXIT_CODE: '125' });

      expect(outcome).toMatchObject({ success: false, error: { code: 'build-failed' } });
      expect(outcome.success ? '' : outcome.error.message).toBe(
        'Docker could not run the compiler of the crate app in the container: docker run exited with the code 125.',
      );
    });

    it('answers host-unsupported when the container exits with 132', async () =>
    {
      const outcome = await runContainerBuild({ SPEC_EXIT_CODE: '132' });

      expect(outcome).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    });

    it.each([
      { exitCode: '255', line: 'exec /x: exec format error' },
      { exitCode: '1', line: '[FATAL tini (7)] exec /x failed: Exec format error' },
    ])('answers host-unsupported when the container exits with $exitCode after "$line"', async (testCase) =>
    {
      const outcome = await runContainerBuild({
        SPEC_EXIT_CODE: testCase.exitCode,
        SPEC_STDERR_LINE: testCase.line,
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
