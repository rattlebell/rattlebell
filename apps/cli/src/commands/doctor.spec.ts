import { chmod, mkdir, readdir, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { describe, expect, it, onTestFinished } from 'vitest';

import type { CommandContext } from '../command.ts';
import type { DoctorResult } from './doctor.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildRecordingSpecContext,
  buildSpecPerson,
  SPEC_CONTAINER_HOST,
  SPEC_MAC_HOST,
  SPEC_SUPPORTED_HOST,
} from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { SPEC_NO_AVX2_CPU_INFO_TEXT } from '../testing/compiler-host.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
  buildSpecVersionFile,
  getSpecCommandPath,
  getSpecRecordPath,
  setUpSpecProgramFiles,
} from '../testing/kept-programs.ts';
import { createSpecLocalCompiler, SPEC_LOCAL_COMMIT } from '../testing/local-compiler.ts';
import { createSpecProgramHome } from '../testing/published-programs.ts';
import { buildDoctorCommand } from './doctor.ts';

const MACOS_15_RELEASE = '24.0.0';
const MACOS_14_RELEASE = '23.6.0';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const migrateFile = buildSpecVersionFile('migrate', '1.2.0');

const examine = async (context: CommandContext, systemRelease = MACOS_15_RELEASE): Promise<{
  result: DoctorResult;
  exitStatus: number | undefined;
  plain: string;
}> =>
{
  const command = buildDoctorCommand(systemRelease);
  const result = getSpecValue(
    await command.run({
      options: { 'compiler': null, 'project': false, 'packages-only': false, 'build-only': false, 'target': null },
      positionals: [],
    }, context),
  );

  expect(result).not.toHaveProperty('project');

  return {
    result: result,
    exitStatus: command.exitStatus?.(result),
    plain: drawSpecResult(command, result).plain,
  };
};

// The PATH of the context gets these folders in place of the ones it has.
const withPath = (context: CommandContext, ...folderPaths: string[]): CommandContext =>
{
  return { ...context, env: { ...context.env, PATH: folderPaths.join(delimiter) } };
};

// @acme/http with its two programs, kept in a folder the PATH holds.
const setUpKeptPrograms = async (): Promise<{ context: CommandContext; programsFolderPath: string; }> =>
{
  const { context, programsFolderPath, registry } = await setUpSpecProgramFiles([httpFile, migrateFile]);

  getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
  registry.reset();

  onTestFinished(() =>
  {
    expect(registry.requests).toEqual([]);
  });

  return { context: withPath(context, context.commandFolderPath), programsFolderPath: programsFolderPath };
};

const setUpHost = async (host: Partial<CommandContext['host']>, pathFolder: string): Promise<CommandContext> =>
{
  const home = await createSpecProgramHome();
  const { context, requestedUrls } = buildRecordingSpecContext({ cwd: home.options.cwd, answers: [] });

  onTestFinished(() =>
  {
    expect(requestedUrls).toEqual([]);
  });

  return withPath({ ...context, ...home.options, host: { ...SPEC_SUPPORTED_HOST, ...host } }, pathFolder);
};

describe('bell doctor', () =>
{
  it.skipIf(process.platform === 'win32')('finds executable links, asks no registry, and writes nothing', async () =>
  {
    const { context, programsFolderPath } = await setUpKeptPrograms();
    const homeFolderPath = dirname(programsFolderPath);
    const entriesBefore = await readdir(homeFolderPath, { recursive: true });
    const { result, exitStatus, plain } = await examine(context);

    expect(result).toMatchObject({
      isHealthy: true,
      machine: { platform: 'linux', arch: 'x64' },
      compiler: { state: 'ok', route: 'native', note: null },
      nativePrograms: { state: 'ok', target: 'x86_64-linux', origin: 'proved' },
      keptPrograms: {
        state: 'ok',
        commandFolder: context.commandFolderPath,
        packages: [{ kind: 'kept', name: 'acme__http' }],
        pathFaults: [],
        unrecordedLinks: [],
      },
    });
    expect(exitStatus).toBe(0);
    expect(plain).toBe(
      'bell 0.4.0 on linux/x64\nThis machine runs the Rattle compiler\nThis machine runs published programs\n'
        + 'Your PATH finds 2 kept commands, each with its whole file\n',
    );
    expect(await readdir(homeFolderPath, { recursive: true })).toEqual(entriesBefore);
  });

  it('leaves an empty home empty', async () =>
  {
    const context = await setUpHost(SPEC_SUPPORTED_HOST, '/nowhere');
    const { result, plain } = await examine(context);

    expect(result.isHealthy).toBe(true);
    expect(plain).toContain('No programs are kept');
    expect(await readdir(dirname(context.cwd))).toEqual(['work']);
  });

  it('prints the whole result as JSON and exits with 1 for a problem', async () =>
  {
    const { context } = await setUpKeptPrograms();

    await rm(getSpecCommandPath(context, 'http'));

    const run = await runSpecBellInContext(context, ['--json', 'doctor']);

    expect(run.exitStatus).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      ok: true,
      result: { isHealthy: false, keptPrograms: { state: 'problem' } },
    });
  });
});

describe('the compiler in bell doctor', () =>
{
  it('names a Python that would spare a machine Docker, which is no problem', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const context = await setUpHost({
      loadPythonProbe: () => Promise.resolve({ kind: 'too-old', versionText: '3.10.12' }),
    }, docker.folderPath);
    const { result, plain } = await examine(context);

    expect(result).toMatchObject({ isHealthy: true, compiler: { state: 'ok', route: 'container' } });
    expect(plain).toContain('This machine runs the Rattle compiler in Docker\n');
    expect(plain).toContain('is Python 3.10.12');
  });

  it('never offers to open Docker where its engine does not answer', async () =>
  {
    const dockerFolderPath = await createSpecProgram('docker', 'exit 1');
    const context = await setUpHost(SPEC_MAC_HOST, dockerFolderPath);
    const person = buildSpecPerson('');
    const env = {
      ...context.env,
      HOME: dockerFolderPath,
      DOCKER_HOST: `unix://${dockerFolderPath}/.orbstack/run/docker.sock`,
    };
    const { result, exitStatus, plain } = await examine({ ...context, env: env, askPerson: person.askPerson });

    expect(result.compiler).toMatchObject({ state: 'problem', error: { code: 'docker-not-running' } });
    expect(plain).toContain('orb start');
    expect(result.nativePrograms?.state).toBe('ok');
    expect(exitStatus).toBe(1);
    expect(person.questions).toEqual([]);
  });

  it('reports the lack of native programs on Windows separately from the compiler route', async () =>
  {
    const context = await setUpHost({ platform: 'win32', arch: 'arm64', user: null }, '/nowhere');
    const { result, plain } = await examine(context);

    expect(result.nativePrograms).toMatchObject({ state: 'unsupported', fix: null });
    expect(result.compiler).toMatchObject({ state: 'problem', error: { code: 'host-unsupported' } });
    expect(plain).toContain('This machine cannot run published programs natively');
    expect(plain).toContain('this machine is Windows');
  });

  it('refuses x86-64 Linux without AVX2, which runs no published program either', async () =>
  {
    const context = await setUpHost({
      loadCpuInfoText: () => Promise.resolve(SPEC_NO_AVX2_CPU_INFO_TEXT),
    }, '/nowhere');
    const { result } = await examine(context);

    expect(result.compiler).toMatchObject({ state: 'problem', error: { code: 'host-unsupported' } });
    expect(result.nativePrograms).toMatchObject({ state: 'unsupported', fix: null });
  });
});

describe('bell doctor --target', () =>
{
  const examineTarget = async (context: CommandContext, target: string, release = MACOS_15_RELEASE) =>
  {
    const command = buildDoctorCommand(release);
    const result = getSpecValue(
      await command.run({
        options: { 'target': target, 'compiler': null, 'project': false, 'packages-only': false, 'build-only': false },
        positionals: [],
      }, context),
    );

    return { result: result, status: command.exitStatus?.(result), ...drawSpecResult(command, result) };
  };

  const examineFolder = async (context: CommandContext, compiler: string) =>
  {
    const command = buildDoctorCommand(MACOS_15_RELEASE);
    const result = getSpecValue(
      await command.run({
        options: {
          'target': 'aarch64-darwin',
          'compiler': compiler,
          'project': false,
          'packages-only': false,
          'build-only': false,
        },
        positionals: [],
      }, context),
    );

    return { result: result, status: command.exitStatus?.(result), ...drawSpecResult(command, result) };
  };

  it('reads an unpacked Mac compiler relative to the working folder without running it', async () =>
  {
    const folder = await createSpecLocalCompiler();
    const context = await setUpHost(SPEC_MAC_HOST, '/nowhere');
    const before = await readdir(folder, { recursive: true });
    const { result, status, plain } = await examineFolder({ ...context, cwd: dirname(folder) }, basename(folder));

    expect(result).toMatchObject({
      target: 'aarch64-darwin',
      isHealthy: true,
      compiler: { state: 'ok', route: 'native' },
      localCompiler: {
        state: 'ok',
        folderPath: folder,
        compiler: { target: 'aarch64-darwin', version: '0.1.0-ci', commit: SPEC_LOCAL_COMMIT },
      },
    });
    expect(result).not.toHaveProperty('project');
    expect(status).toBe(0);
    expect(plain).toContain(folder);
    expect(plain).toContain('VERSION');
    expect(plain).toContain(SPEC_LOCAL_COMMIT);
    expect(plain).toContain('registry');
    expect(plain).not.toContain('Docker');
    expect(await readdir(folder, { recursive: true })).toEqual(before);
  });

  it.each([
    { missing: 'cargo-rattle' },
    { missing: 'VERSION' },
    { missing: 'library/core/src/lib.rt' },
    { missing: 'library/os/src/lib.rt' },
    { missing: 'library/global/src/lib.rt' },
    { missing: 'library/access/src/lib.rt' },
    { missing: 'library/alloc/src/lib.rt' },
    { missing: 'library/heap/src/lib.rt' },
    { missing: 'library/std/src/lib.rt' },
  ])('reports missing $missing separately from the native host', async ({ missing }) =>
  {
    const folder = await createSpecLocalCompiler({ [missing]: null });
    const context = await setUpHost(SPEC_MAC_HOST, '/nowhere');
    const { result, status, plain } = await examineFolder(context, folder);

    expect(result).toMatchObject({
      isHealthy: false,
      compiler: { state: 'ok' },
      localCompiler: { state: 'problem', error: { code: 'invalid-request' } },
    });
    expect(plain).toContain(missing);
    expect(status).toBe(1);
  });

  it.skipIf(process.platform === 'win32')('reports a Mac compiler that lost its execute bits', async () =>
  {
    const folder = await createSpecLocalCompiler();
    const context = await setUpHost(SPEC_MAC_HOST, '/nowhere');
    await chmod(join(folder, 'rattle'), 0o644);
    const { result, status, plain } = await examineFolder(context, folder);

    expect(result).toMatchObject({
      isHealthy: false,
      compiler: { state: 'ok', route: 'native' },
      localCompiler: { state: 'problem', error: { code: 'invalid-request' } },
    });
    expect(plain).toContain('rattle is not executable');
    expect(status).toBe(1);
  });

  it('can read the folder even on a host that cannot run it', async () =>
  {
    const folder = await createSpecLocalCompiler();
    const context = await setUpHost(SPEC_SUPPORTED_HOST, '/nowhere');
    const { result, status } = await examineFolder(context, folder);

    expect(result).toMatchObject({
      isHealthy: false,
      compiler: { state: 'problem', error: { code: 'host-unsupported' } },
      localCompiler: { state: 'ok', folderPath: folder },
    });
    expect(status).toBe(1);
  });

  it.each([
    { target: null, folder: 'rattle', packages: false },
    { target: 'x86_64-linux', folder: 'rattle', packages: false },
    { target: 'aarch64-darwin', folder: '', packages: false },
    { target: null, folder: 'rattle', packages: true },
  ])(
    'rejects a compiler option with target $target, folder "$folder", packages $packages',
    async ({ target, folder, packages }) =>
    {
      const context = await setUpHost(SPEC_MAC_HOST, '/nowhere');
      const answer = await buildDoctorCommand(MACOS_15_RELEASE).run({
        options: {
          'compiler': folder,
          'target': target,
          'project': packages,
          'packages-only': packages,
          'build-only': false,
        },
        positionals: [],
      }, context);

      const error = getSpecError(answer);

      expect(error.code).toBe('invalid-request');
      expect(error.message).toContain('--compiler');
    },
  );

  it('checks a native Mac build without a project, Docker or a scan of kept programs', async () =>
  {
    const context = await setUpHost(SPEC_MAC_HOST, '/nowhere');
    const { result, status, plain } = await examineTarget(context, 'aarch64-darwin');

    expect(result).toMatchObject({
      target: 'aarch64-darwin',
      isHealthy: true,
      compiler: { state: 'ok', route: 'native', note: null },
    });
    expect(result).not.toHaveProperty('nativePrograms');
    expect(result).not.toHaveProperty('keptPrograms');
    expect(result).not.toHaveProperty('localCompiler');
    expect(result).not.toHaveProperty('project');
    expect(status).toBe(0);
    expect(plain).toContain('aarch64-darwin');
    expect(plain).not.toContain('Docker');
  });

  it.each<{ host: Partial<CommandContext['host']>; release: string; message: string; }>([
    { host: { arch: 'x64' }, release: MACOS_15_RELEASE, message: 'Node.js for arm64' },
    { host: { platform: 'linux', arch: 'x64' }, release: '6.12.0', message: 'linux/x64' },
    { host: {}, release: MACOS_14_RELEASE, message: 'needs macOS 15 or later' },
    {
      host: { loadPythonProbe: () => Promise.resolve({ kind: 'missing' }) },
      release: MACOS_15_RELEASE,
      message: 'python3',
    },
    {
      host: { loadPythonProbe: () => Promise.resolve({ kind: 'too-old', versionText: '3.10.12' }) },
      release: MACOS_15_RELEASE,
      message: '3.10.12',
    },
  ])('reports a Mac prerequisite with $message', async ({ host, release, message }) =>
  {
    const context = await setUpHost({ ...SPEC_MAC_HOST, ...host }, '/nowhere');
    const { result, status, plain } = await examineTarget(context, 'aarch64-darwin', release);

    expect(result).toMatchObject({
      target: 'aarch64-darwin',
      isHealthy: false,
      compiler: { state: 'problem', error: { code: 'host-unsupported' } },
    });
    expect(status).toBe(1);
    expect(plain).toContain(message);
    expect(plain).not.toContain('docker-not-found');
  });

  it('checks the Linux compiler in Docker without requiring a Python on the Mac', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const context = await setUpHost(SPEC_CONTAINER_HOST, docker.folderPath);
    const { result, status } = await examineTarget(context, 'x86_64-linux');

    expect(result).toMatchObject({ target: 'x86_64-linux', compiler: { state: 'ok', route: 'container' } });
    expect(status).toBe(0);
  });

  it('rejects an unknown target before probing this machine', async () =>
  {
    const context = await setUpHost(SPEC_CONTAINER_HOST, '/nowhere');
    const answer = await buildDoctorCommand(MACOS_15_RELEASE).run({
      options: { 'target': 'unknown', 'compiler': null, 'project': false, 'packages-only': false, 'build-only': false },
      positionals: [],
    }, context);

    expect(answer).toMatchObject({ success: false, error: { code: 'invalid-request' } });
  });
});

describe('a Mac in bell doctor', () =>
{
  const examineMac = async (
    host: Partial<CommandContext['host']>,
    systemRelease: string,
  ): ReturnType<typeof examine> =>
  {
    const docker = await createSpecDocker('exit 1');

    return examine(await setUpHost({ ...SPEC_MAC_HOST, ...host }, docker.folderPath), systemRelease);
  };

  it('builds natively with Apple silicon, macOS 15, and a Python', async () =>
  {
    const { result, plain } = await examineMac({}, MACOS_15_RELEASE);

    expect(result.nativePrograms).toEqual({ state: 'ok', target: 'aarch64-darwin', origin: 'built' });
    expect(result.isHealthy).toBe(true);
    expect(plain).toContain('tested, not proved');
  });

  it.each<{ title: string; host: Partial<CommandContext['host']>; release: string; message: string; }>([
    { title: 'an older macOS', host: {}, release: MACOS_14_RELEASE, message: 'needs macOS 15 or later' },
    {
      title: 'no Python',
      host: { loadPythonProbe: () => Promise.resolve({ kind: 'missing' }) },
      release: MACOS_15_RELEASE,
      message: 'holds no `python3`',
    },
  ])('has a problem with $title', async ({ host, release, message }) =>
  {
    const { result, exitStatus, plain } = await examineMac(host, release);

    expect(result.nativePrograms).toMatchObject({
      state: 'problem',
      error: { code: 'host-unsupported' },
    });
    expect(plain).toContain(message);
    expect(result.compiler?.state).toBe('ok');
    expect(exitStatus).toBe(1);
  });

  it('is named as unsupported under a Node.js for Intel, with the way to one for arm64', async () =>
  {
    const { result, exitStatus, plain } = await examineMac({ arch: 'x64' }, MACOS_15_RELEASE);

    expect(result.nativePrograms?.state).toBe('unsupported');
    expect(plain).toContain('This machine cannot run published programs natively');
    expect(plain).toContain('with a Node.js for arm64');
    expect(exitStatus).toBe(0);
  });
});

describe('the kept programs in bell doctor', () =>
{
  it.skipIf(process.platform === 'win32')('shows a package as bell ls -g does, where a link is gone', async () =>
  {
    const { context } = await setUpKeptPrograms();

    await rm(getSpecCommandPath(context, 'http'));

    const { result, plain } = await examine(context);

    expect(result.keptPrograms).toMatchObject({ state: 'problem', pathFaults: [], unrecordedLinks: [] });
    expect(plain).toContain(`\`bell update -g --registry ${context.registryUrl} @acme/http\` brings the commands back`);
  });

  it('names a folder the PATH lacks once, with the line that adds it', async () =>
  {
    const { context } = await setUpKeptPrograms();
    const { result, plain } = await examine(withPath(context, '/nowhere'));

    expect(result.keptPrograms).toMatchObject({
      pathFaults: [{ kind: 'folder-not-on-path', name: 'http' }, { kind: 'folder-not-on-path', name: 'migrate' }],
    });
    expect(plain.split(`export PATH='${context.commandFolderPath}':"$PATH"`)).toHaveLength(2);
  });

  it('names another command the PATH finds first', async () =>
  {
    const { context } = await setUpKeptPrograms();
    const otherFolderPath = await createSpecProgram('http', 'exit 0');
    const { result, plain } = await examine(withPath(context, otherFolderPath, context.commandFolderPath));

    expect(result.keptPrograms).toMatchObject({
      pathFaults: [{
        kind: 'shadowed',
        name: 'http',
        path: getSpecCommandPath(context, 'http'),
        foundPath: join(otherFolderPath, 'http'),
      }],
    });
    expect(plain).toContain(`http starts ${join(otherFolderPath, 'http')}, not the kept`);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'passes over a command only its group can execute and reports the same fault on a kept file',
    async () =>
    {
      const { context } = await setUpKeptPrograms();
      const other = join(context.cwd, 'http');
      await writeFile(other, '#!/bin/sh\n');
      await chmod(other, 0o654);
      const path = withPath(context, context.cwd, context.commandFolderPath);

      expect((await examine(path)).result.keptPrograms).toMatchObject({ state: 'ok', pathFaults: [] });

      const commandPath = getSpecCommandPath(context, 'http');
      await chmod(await readlink(commandPath), 0o654);

      expect((await examine(path)).result.keptPrograms).toMatchObject({
        pathFaults: [{ kind: 'not-executable', name: 'http', path: commandPath }],
      });
    },
  );

  it.skipIf(process.platform === 'win32')('takes a linked folder on the PATH for the one it leads to', async () =>
  {
    const { context } = await setUpKeptPrograms();
    const linkedFolderPath = join(context.cwd, 'linked-bin');

    await symlink(context.commandFolderPath, linkedFolderPath, 'dir');

    const { result } = await examine({ ...withPath(context, linkedFolderPath), commandFolderPath: linkedFolderPath });

    expect(result.keptPrograms).toMatchObject({ state: 'ok', pathFaults: [], unrecordedLinks: [] });
  });

  it.skipIf(process.platform === 'win32')('names a file that lost its right to execute', async () =>
  {
    const { context } = await setUpKeptPrograms();
    const commandPath = getSpecCommandPath(context, 'http');

    await chmod(await readlink(commandPath), 0o444);

    const { result, plain } = await examine(context);

    expect(result.keptPrograms).toMatchObject({ pathFaults: [{ kind: 'not-executable', name: 'http' }] });
    expect(plain).toContain(`chmod a+x '${commandPath}'`);
  });

  it('names the links of a lost record, and no link of others', async () =>
  {
    const published = await setUpKeptPrograms();
    const { context } = published;

    await rm(getSpecRecordPath(published, 'acme__http'));
    await symlink(process.execPath, getSpecCommandPath(context, 'other'));
    await writeFile(getSpecCommandPath(context, 'script'), 'of the person');

    const { result, exitStatus, plain } = await examine(context);

    expect(result.keptPrograms).toMatchObject({
      state: 'problem',
      packages: [],
      unrecordedLinks: [getSpecCommandPath(context, 'http'), getSpecCommandPath(context, 'migrate')],
    });
    expect(exitStatus).toBe(1);
    expect(plain).toContain('Delete each link');
  });

  it('tells nobody to delete a link that a broken record may name', async () =>
  {
    const published = await setUpKeptPrograms();

    await breakSpecRecord(published, 'acme__http');

    const { result, plain } = await examine(published.context);

    expect(result.keptPrograms).toMatchObject({
      packages: [{ kind: 'broken', name: 'acme__http' }],
      unrecordedLinks: [expect.any(String), expect.any(String)],
    });
    expect(plain).toContain('Mend that one first');
    expect(plain).not.toContain('Delete each link');
  });

  it('reports a command folder nobody can list beside the other parts', async () =>
  {
    const { context } = await setUpKeptPrograms();

    await rename(context.commandFolderPath, `${context.commandFolderPath}-before`);
    await mkdir(dirname(context.commandFolderPath), { recursive: true });
    await writeFile(context.commandFolderPath, '');

    const { result } = await examine(context);

    expect(result.keptPrograms).toMatchObject({ state: 'problem', error: { code: 'file-system-failed' } });
    expect(result.compiler?.state).toBe('ok');
  });
});
