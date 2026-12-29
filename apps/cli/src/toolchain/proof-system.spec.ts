import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BuildRun, ProjectRun, ProofRun, ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CompilerCommandText, CompilerRouteContainer } from './host.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { buildSpecCrate } from '@rattlebell/proof-system/proof-crate.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { createSpecDocker, loadSpecDockerCalls } from '../testing/docker.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { compilerImage } from './compiler-image.ts';
import { buildToolchainVolumeNames } from './docker/toolchain-volume.ts';
import { createRouteProofSystem } from './proof-system.ts';

const containerRoute: CompilerRouteContainer = {
  kind: 'container',
  user: { userId: 501, groupId: 20 },
  imagePull: 'missing',
  toolchainPlace: 'folder',
  pythonFault: null,
};

const specSecretEnv = { RATTLEBELL_TOKEN: 'secret-of-the-spec' };

type SpecRun = {
  run: ProjectRun & BuildRun;
  reportedLines: string[];
};

// A build of a library, whose toolchain is a folder without a tool: each spec starts a program in its place.
const setUpRun = async (): Promise<SpecRun> =>
{
  const crateFolderPath = await createTemporaryFolder();
  const reportedLines: string[] = [];
  await mkdir(join(crateFolderPath, 'src'));
  await writeFile(join(crateFolderPath, 'src/lib.rt'), 'pub fn one() -> u8 { 1 }\n');

  return {
    run: {
      mode: 'development',
      project: {
        crates: [buildSpecCrate('app', { folderPath: crateFolderPath })],
        programs: noPackagePrograms,
      },
      toolchain: {
        compiler: specLockedRelease.compiler,
        integrities: {
          compilerIntegrity: specLockedRelease.compilerIntegrity,
          buildIntegrity: specLockedRelease.buildIntegrity,
          proofKitIntegrity: null,
        },
        folderPath: await createTemporaryFolder(),
      },
      workFolderPath: await createTemporaryFolder(),
      timeoutSeconds: null,
      reportLine: (line) =>
      {
        reportedLines.push(line);
      },
    },
    reportedLines: reportedLines,
  };
};

// A proof of the crate of setUpRun above geometry, a second crate of the same sources.
const setUpProofRun = async (): Promise<ProofRun & BuildRun> =>
{
  const { run } = await setUpRun();
  await mkdir(join(run.toolchain.folderPath, 'prove'));

  return {
    ...run,
    project: {
      ...run.project,
      crates: run.project.crates.flatMap((app) =>
      {
        return [
          buildSpecCrate('geometry', { folderPath: app.folderPath }),
          buildSpecCrate('app', { folderPath: app.folderPath, dependencyNames: ['geometry'] }),
        ];
      }),
    },
    toolchain: {
      ...run.toolchain,
      integrities: { ...run.toolchain.integrities, proofKitIntegrity: specLockedRelease.proofKitIntegrity },
    },
  };
};

// A line of the tool, as its adapter reads it from stdout.
type SpecToolLine = Record<string, unknown> & { reason: string; version: 1; };

const specGoalLine: SpecToolLine = {
  reason: 'goal',
  version: 1,
  crate: 'app',
  declaration: 'app::double',
  name: 'returns',
  message: '⟦result ≡ x + x + 1⟧',
  file: 'app/src/lib.rt',
  line: 1,
  column: 1,
};

const buildToolLineScript = (line: SpecToolLine): string =>
{
  return `printf '%s\\n' '${JSON.stringify(line)}'`;
};

const buildRefusedProofScript = (params: {
  lines: SpecToolLine[];
  goalCount: number;
  errorCount: number;
}): string =>
{
  const finishedLine: SpecToolLine = {
    reason: 'prove-finished',
    version: 1,
    verdict: 'refused',
    exit_status: 101,
    goals: params.goalCount,
    errors: params.errorCount,
    message: null,
  };

  return `${[...params.lines, finishedLine].map(buildToolLineScript).join('\n')}
exit 101`;
};

describe('createRouteProofSystem on the native route', () =>
{
  const setUpNativeProofSystem = async (toolScript: string): Promise<{
    proofSystem: ProofSystem;
    countStarts: () => Promise<number>;
  }> =>
  {
    const python = await createSpecProgram(
      'python3',
      `printf 'start\\n' >> "\${0%/*}/starts"
${toolScript}`,
    );

    return {
      proofSystem: createRouteProofSystem({
        route: { kind: 'native', pythonPath: join(python, 'python3') },
        commandText: 'bell build',
        platform: 'linux',
        folderPath: python,
        env: { PATH: '/usr/bin:/bin' },
      }),
      countStarts: async () =>
      {
        return (await readFile(join(python, 'starts'), 'utf8')).trimEnd().split('\n').length;
      },
    };
  };

  it('starts the tool with the Python of the route and no variable of the user but the PATH', async () =>
  {
    const python = await createSpecProgram(
      'python3',
      `printf '%s\\n' "$*" > "\${0%/*}/arguments"
env > "\${0%/*}/env"`,
    );
    const { run } = await setUpRun();
    const proofSystem = createRouteProofSystem({
      route: { kind: 'native', pythonPath: join(python, 'python3') },
      commandText: 'bell build',
      platform: 'linux',
      folderPath: python,
      env: { PATH: '/usr/bin:/bin', ...specSecretEnv },
    });

    getSpecValue(await proofSystem.buildProject(run));

    const envText = await readFile(join(python, 'env'), 'utf8');

    expect(await readFile(join(python, 'arguments'), 'utf8')).toContain(
      `-I ${run.toolchain.folderPath}/cargo-rattle build`,
    );
    expect(envText).toContain('PATH=/usr/bin:/bin\n');
    expect(envText).not.toContain('secret-of-the-spec');
  });

  it('starts the tool once for a build an interrupt stopped, and names its exit code', async () =>
  {
    const { proofSystem, countStarts } = await setUpNativeProofSystem('exit 130');
    const { run } = await setUpRun();

    const error = getSpecError(await proofSystem.buildProject(run));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('exited with the code 130');
    expect(await countStarts()).toBe(1);
  });

  it.each(['SIGTERM', 'SIGHUP'] as const)('hands %s to a running build and starts no further step', async (signal) =>
  {
    const listeners = process.listenerCount(signal);
    const { proofSystem, countStarts } = await setUpNativeProofSystem('echo ready >&2; exec sleep 1');
    const { run } = await setUpRun();

    const result = await proofSystem.buildProject({
      ...run,
      reportLine: (line) =>
      {
        if (line === 'ready')
        {
          process.emit(signal, signal);
        }
      },
    });

    const error = getSpecError(result);
    expect(error.message).toContain(`was killed by the signal ${signal}`);
    expect(error.message).toContain('interrupted');
    expect(await countStarts()).toBe(1);
    expect(process.listenerCount(signal)).toBe(listeners);
  });

  it('starts no program for a run whose interrupt was noted before', async () =>
  {
    const { proofSystem, countStarts } = await setUpNativeProofSystem('exit 0');
    const { run } = await setUpRun();

    const error = getSpecError(await proofSystem.buildProject({ ...run, isInterrupted: () => true }));

    expect(error.message).toContain('was killed by the signal SIGINT');
    await expect(countStarts()).rejects.toThrow('ENOENT');
  });

  it('starts no check after a failed build once an interrupt was noted', async () =>
  {
    const { proofSystem, countStarts } = await setUpNativeProofSystem(`echo 'error: no build' >&2
exit 1`);
    const { run } = await setUpRun();
    let interrupted = false;

    getSpecError(
      await proofSystem.buildProject({
        ...run,
        reportLine: () =>
        {
          interrupted = true;
        },
        isInterrupted: () => interrupted,
      }),
    );

    expect(await countStarts()).toBe(1);
  });

  it('starts the tool once for contracts an interrupt cut off', async () =>
  {
    const { proofSystem, countStarts } = await setUpNativeProofSystem('exit 130');
    const { run } = await setUpRun();

    expect(getSpecError(await proofSystem.loadContracts(run)).code).toBe('build-failed');
    expect(await countStarts()).toBe(1);
  });

  it('answers no verdict for every package of a proof an interrupt stopped', async () =>
  {
    const { proofSystem, countStarts } = await setUpNativeProofSystem('exit 130');

    const outcome = getSpecValue(await proofSystem.proveProject(await setUpProofRun()));
    const interrupted = {
      state: 'undecided',
      cause: { kind: 'no-verdict', message: expect.stringContaining('exited with the code 130') as unknown },
    };

    expect(outcome.crates).toMatchObject([
      { name: 'geometry', answer: interrupted },
      { name: 'app', answer: interrupted },
    ]);
    expect(await countStarts()).toBe(1);
  });

  it('answers timed-out for every package, also one with an open goal it had reported', async () =>
  {
    const { proofSystem } = await setUpNativeProofSystem(`${buildToolLineScript(specGoalLine)}\nexec sleep 30`);
    const run = await setUpProofRun();

    const outcome = getSpecValue(await proofSystem.proveProject({ ...run, timeoutSeconds: 1 }));
    const timedOut = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 1 } };

    expect(outcome.crates).toMatchObject([
      { name: 'geometry', answer: timedOut },
      { name: 'app', answer: timedOut },
    ]);
  });

  it('answers not-reached for a package without a finding of its own when the proof ended at another', async () =>
  {
    const { proofSystem } = await setUpNativeProofSystem(
      buildRefusedProofScript({ lines: [specGoalLine], goalCount: 1, errorCount: 0 }),
    );

    const outcome = getSpecValue(await proofSystem.proveProject(await setUpProofRun()));

    expect(outcome.crates).toMatchObject([
      { name: 'geometry', answer: { state: 'undecided', cause: { kind: 'not-reached' } } },
      {
        name: 'app',
        answer: {
          state: 'refused',
          cause: { kind: 'goals-unproved', goals: [{ message: 'returns : ⟦result ≡ x + x + 1⟧' }], goalCount: 1 },
        },
      },
    ]);
  });

  it('keeps the cause of its own of an undecided package beside an open goal of another', async () =>
  {
    const faultLine: SpecToolLine = {
      reason: 'error',
      version: 1,
      severity: 'error',
      crate: 'geometry',
      message: 'compiler bug: no such region',
      file: null,
      line: null,
      column: null,
      rendered: '',
    };
    const { proofSystem } = await setUpNativeProofSystem(
      buildRefusedProofScript({ lines: [faultLine, specGoalLine], goalCount: 1, errorCount: 1 }),
    );

    const outcome = getSpecValue(await proofSystem.proveProject(await setUpProofRun()));

    expect(outcome.crates).toMatchObject([
      {
        name: 'geometry',
        answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'compiler bug: no such region' } },
      },
      { name: 'app', answer: { state: 'refused' } },
    ]);
  });

  it('builds no package with a root file the tool does not take, and answers uncheckable for it', async () =>
  {
    const { proofSystem } = await setUpNativeProofSystem('exit 1');
    const run = await setUpProofRun();
    const crates = run.project.crates.map((crate) =>
    {
      return crate.name === 'geometry' ? { ...crate, rootFilePath: 'src/geometry.rt' } : crate;
    });
    const runWithOtherRoot = { ...run, project: { ...run.project, crates: crates } };

    expect(getSpecValue(await proofSystem.buildProject(runWithOtherRoot))).toMatchObject({
      kind: 'sources-rejected',
      errors: [{
        crateName: 'geometry',
        message: expect.stringContaining('src/lib.rt, src/lib.rs, src/main.rt, src/main.rs alone') as unknown,
      }],
    });
    expect(getSpecValue(await proofSystem.proveProject(runWithOtherRoot)).crates).toMatchObject([
      {
        name: 'geometry',
        answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['root'] } },
      },
      { name: 'app', answer: { state: 'uncheckable', cause: { kind: 'dependency-uncheckable', name: 'geometry' } } },
    ]);
  });
});

describe('createRouteProofSystem on the container route', () =>
{
  const toolDenied =
    "/usr/bin/python3: can't open file '/rattlebell/toolchain/cargo-rattle': [Errno 13] Permission denied";
  const startWithToolDenied = async (params: {
    info?: string;
    script?: string;
    platform?: string;
    env?: Record<string, string>;
    commandText?: CompilerCommandText;
  }) =>
  {
    const docker = await createSpecDocker(`if [ "$1" = info ]; then
  [ -z "$RATTLEBELL_TOKEN" ] || exit 1
  ${params.info ?? 'echo true false; exit 0'}
fi
${params.script ?? `echo "${toolDenied}" >&2; exit 2`}`);
    const notices: string[] = [];
    const proofSystem = createRouteProofSystem({
      route: { ...containerRoute, pythonFault: { kind: 'missing' } },
      commandText: params.commandText ?? 'bell build',
      platform: params.platform ?? 'linux',
      folderPath: docker.folderPath,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin`, ...specSecretEnv, ...params.env },
      reportNotice: (text) => notices.push(text),
    });

    return {
      proofSystem: proofSystem,
      notices: notices,
      probes: async () => (await loadSpecDockerCalls(docker.callsPath)).filter((call) => call.startsWith('info ')),
    };
  };

  it('explains the user mapping once for a mounted tool a local rootless Podman could not open', async () =>
  {
    const { proofSystem, notices, probes } = await startWithToolDenied({});
    const { run } = await setUpRun();

    const first = getSpecError(await proofSystem.buildProject(run));
    const next = getSpecError(await proofSystem.buildProject(run));

    expect(first.code).toBe('build-failed');
    expect(first.message).toContain(toolDenied);
    expect(next).toEqual(first);
    expect(await probes()).toEqual(['info --format {{.Host.Security.Rootless}} {{.Host.ServiceIsRemote}}']);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('Podman');
    expect(notices[0]).toContain('--user 501:20');
    expect(notices[0]).toContain('python3');
  });

  it('keeps the proof undecided beside the notice', async () =>
  {
    const { proofSystem, notices } = await startWithToolDenied({ commandText: 'bell prove' });
    const proof = getSpecValue(await proofSystem.proveProject(await setUpProofRun()));

    expect(proof.crates.map((crate) => crate.answer.state)).toEqual(['undecided', 'undecided']);
    expect(notices[0]).toContain('bell prove');
  });

  it.each(['echo false false', 'echo true true', 'echo true false; exit 1', 'echo true false; echo more', 'exit 1'])(
    'leaves the diagnostic alone without confirmation from the engine (%s)',
    async (info) =>
    {
      const { proofSystem, notices } = await startWithToolDenied({ info: `${info}; exit 0` });
      const { run } = await setUpRun();

      expect(getSpecError(await proofSystem.buildProject(run)).message).toContain(toolDenied);
      expect(notices).toEqual([]);
    },
  );

  it.each([
    { platform: 'darwin' },
    { env: { DOCKER_HOST: 'ssh://other' } },
    { env: { CONTAINER_CONNECTION: 'other' } },
    { script: `echo "${toolDenied}" >&2; exit 130` },
    { script: `echo "${toolDenied}"; exit 2` },
    { script: 'echo "Permission denied" >&2; exit 2' },
  ])('does not ask about Podman on another route or for another failure (%j)', async (params) =>
  {
    const { proofSystem, notices, probes } = await startWithToolDenied(params);
    const { run } = await setUpRun();

    await proofSystem.buildProject(run);

    expect(await probes()).toEqual([]);
    expect(notices).toEqual([]);
  });

  const runProofInDocker = async (proofScript: string, infoScript: string) =>
  {
    const docker = await createSpecDocker(`if [ "$1" = info ]; then
${infoScript}
fi
${proofScript}`);
    const notices: string[] = [];
    const proofSystem = createRouteProofSystem({
      route: containerRoute,
      commandText: 'bell check',
      platform: 'darwin',
      folderPath: docker.folderPath,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
      reportNotice: (text) => notices.push(text),
    });
    const proof = getSpecValue(await proofSystem.proveProject(await setUpProofRun()));
    const calls = await loadSpecDockerCalls(docker.callsPath);

    return {
      proof: proof,
      notices: notices,
      probes: calls.filter((call) => call.startsWith('info ')),
    };
  };

  it('names the memory of the engine after exit 137 without changing the verdict or claiming a cause', async () =>
  {
    const result = await runProofInDocker('exit 137', 'echo 2000000000; exit 0');

    expect(result.proof.crates.map((crate) => crate.answer.state)).toEqual(['undecided', 'undecided']);
    expect(result.proof.crates[0]?.answer).toHaveProperty('cause.kind', 'no-verdict');
    expect(result.proof.crates[0]?.answer).toHaveProperty('cause.message', expect.stringContaining('137'));
    expect(result.probes).toEqual(['info --format {{.MemTotal}}']);
    expect(result.notices).toHaveLength(1);
    expect(result.notices[0]).toContain('2.0 GB');
    expect(result.notices[0]).toContain('may');
    expect(result.notices[0]).toContain('bell check');
  });

  it('also recognizes a compiler step killed below cargo-rattle and the report of Podman', async () =>
  {
    const result = await runProofInDocker(
      `echo 'error: the prover crashed (signal: 9, SIGKILL): no verdict' >&2
exit 102`,
      `if [ "$3" = '{{.MemTotal}}' ]; then
  echo "can't evaluate field MemTotal in type system.infoReport" >&2
  exit 125
fi
echo 4000000000; exit 0`,
    );

    expect(result.probes).toEqual(['info --format {{.MemTotal}}', 'info --format {{.Host.MemTotal}}']);
    expect(result.notices).toEqual([expect.stringContaining('4.0 GB')]);
    expect(result.proof.crates[0]?.answer).toMatchObject({ state: 'undecided' });
  });

  it('finds the signal in a final verdict and keeps the message of the proof', async () =>
  {
    const message = 'the prover crashed (signal: 9, SIGKILL): no verdict';
    const line = buildToolLineScript({
      reason: 'prove-finished',
      version: 1,
      verdict: 'crashed',
      exit_status: 102,
      goals: 0,
      errors: 0,
      message: message,
    });
    const result = await runProofInDocker(`${line}\nexit 102`, 'echo 8000000000; exit 0');

    expect(result.proof.crates[0]?.answer.state).toBe('undecided');
    expect(result.proof.crates[0]?.answer).toHaveProperty('cause.message', expect.stringContaining(message));
    expect(result.notices).toEqual([expect.stringContaining('8.0 GB')]);
  });

  it.each([
    'echo invalid; exit 0',
    'echo 0; exit 0',
    'echo 2000000000; exit 1',
    'echo 2; echo 3; exit 0',
    'echo 1e9; exit 0',
    'echo 9999999999999999999999999999; exit 0',
  ])(
    'leaves out the figure for an unusable memory report (%s)',
    async (infoScript) =>
    {
      const result = await runProofInDocker('exit 137', infoScript);

      expect(result.notices).toHaveLength(1);
      expect(result.notices[0]).not.toContain('GB');
      expect(result.notices[0]).toContain('memory');
      expect(result.proof.crates[0]?.answer).toMatchObject({ state: 'undecided' });
    },
  );

  it.each([
    'exit 130',
    'exit 143',
    'exit 1',
    'echo "warning: (signal: 9, SIGKILL)" >&2; exit 102',
    'echo "error: the prover crashed (signal: 9, SIGKILL)" >&2; exit 130',
    'echo "error: the prover crashed (signal: 9, SIGKILL)" >&2; exit 0',
  ])(
    'does not probe memory for another failure (%s)',
    async (script) =>
    {
      const result = await runProofInDocker(script, 'echo 2000000000; exit 0');

      expect(result.probes).toEqual([]);
      expect(result.notices).toEqual([]);
    },
  );

  const setUpContainerRun = async (params: {
    runScript: string;
    commandText?: CompilerCommandText;
    route?: CompilerRouteContainer;
    platform?: string;
  }): Promise<
    SpecRun & { proofSystem: ReturnType<typeof createRouteProofSystem>; loadRunCalls: () => Promise<string[]>; }
  > =>
  {
    const docker = await createSpecDocker(params.runScript);

    return {
      ...await setUpRun(),
      proofSystem: createRouteProofSystem({
        route: params.route ?? containerRoute,
        commandText: params.commandText ?? 'bell build',
        platform: params.platform ?? 'darwin',
        folderPath: docker.folderPath,
        env: { PATH: `${docker.folderPath}:/usr/bin:/bin`, ...specSecretEnv },
      }),
      loadRunCalls: async () =>
      {
        return (await loadSpecDockerCalls(docker.callsPath)).filter((call) => call.startsWith('run '));
      },
    };
  };

  it.each<{
    title: string;
    platform: string;
    route: CompilerRouteContainer;
    toToolchainSource: (folderPath: string) => Promise<string>;
  }>([
    {
      title: 'a Mac',
      platform: 'darwin',
      route: containerRoute,
      toToolchainSource: async (folderPath) => `type=bind,source=${await realpath(folderPath)}`,
    },
    {
      title: 'Windows, with the toolchain in its volume',
      platform: 'win32',
      route: { ...containerRoute, user: { userId: 65_532, groupId: 65_532 }, toolchainPlace: 'volume' },
      toToolchainSource: (folderPath) =>
      {
        return Promise.resolve(`type=volume,source=${buildToolchainVolumeNames(folderPath).toolchain}`);
      },
    },
  ])('starts the tool in the image as the user, without a network, with its folders alone, on $title', async (
    { platform, route, toToolchainSource },
  ) =>
  {
    const { run, proofSystem, loadRunCalls } = await setUpContainerRun({
      runScript: 'exit 0',
      route: route,
      platform: platform,
    });

    getSpecValue(await proofSystem.buildProject(run));

    const [call, ...furtherCalls] = await loadRunCalls();
    const mounts = [...call?.matchAll(/--mount (\S+)/gu) ?? []].map((match) => match[1]);

    expect(furtherCalls).toEqual([]);
    expect(call).toContain(' --init ');
    expect(call).toContain(
      ` --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user ${route.user.userId}:${route.user.groupId} --workdir /rattlebell/work/project `,
    );
    expect(call).toContain(' --env PATH=/usr/bin:/bin --env HOME=/rattlebell/work/home ');
    expect(call).toContain(
      ` --entrypoint /usr/bin/python3 ${compilerImage.reference} -I /rattlebell/toolchain/cargo-rattle build `,
    );
    expect(call).not.toContain('secret-of-the-spec');
    expect(mounts).toEqual([
      `${await toToolchainSource(run.toolchain.folderPath)},target=/rattlebell/toolchain,readonly`,
      `type=bind,source=${await realpath(run.workFolderPath)},target=/rattlebell/work`,
    ]);
  });

  it('starts each docker client in the folder of the command, and none in the work folder', async () =>
  {
    const dockerFolderPath = await createSpecProgram(
      'docker',
      `printf '%s %s\\n' "$1" "$(pwd -P)" >> "\${0%/*}/places"`,
    );
    const commandFolderPath = await createTemporaryFolder();
    const { run } = await setUpRun();
    const proofSystem = createRouteProofSystem({
      route: containerRoute,
      commandText: 'bell check',
      platform: 'win32',
      folderPath: commandFolderPath,
      env: { PATH: `${dockerFolderPath}:/usr/bin:/bin` },
    });

    getSpecValue(await proofSystem.buildProject(run));

    const places = (await readFile(join(dockerFolderPath, 'places'), 'utf8')).trimEnd().split('\n');
    const realCommandFolderPath = await realpath(commandFolderPath);

    expect(places).toEqual([`rm ${realCommandFolderPath}`, `run ${realCommandFolderPath}`]);
  });

  it('hands the tool in the container the option of a release build', async () =>
  {
    const { run, proofSystem, loadRunCalls } = await setUpContainerRun({
      runScript: 'exit 0',
      commandText: 'bell build --release',
    });

    getSpecValue(await proofSystem.buildProject({ ...run, mode: 'release' }));

    expect(await loadRunCalls()).toEqual([
      expect.stringContaining(' /rattlebell/toolchain/cargo-rattle build --release '),
    ]);
  });

  it('names one container per work folder', async () =>
  {
    const { run, proofSystem, loadRunCalls } = await setUpContainerRun({ runScript: 'exit 0' });
    const otherWorkFolderPath = await createTemporaryFolder();

    getSpecValue(await proofSystem.buildProject(run));
    getSpecValue(await proofSystem.buildProject(run));
    getSpecValue(await proofSystem.buildProject({ ...run, workFolderPath: otherWorkFolderPath }));

    const names = (await loadRunCalls()).map((call) => /--name (\S+)/u.exec(call)?.[1]);

    expect(names[0]).toMatch(/^rattlebell-501-[0-9a-f]{12}$/u);
    expect(names[1]).toBe(names[0]);
    expect(names[2]).not.toBe(names[0]);
  });

  it('names the emulated CPU when the tool says that it refused an instruction of the compiler', async () =>
  {
    const { run, proofSystem, reportedLines } = await setUpContainerRun({
      runScript: `echo 'error: the compiler crashed (signal: 4, SIGILL): app' >&2
exit 102`,
    });

    const error = getSpecError(await proofSystem.buildProject(run));

    expect(error.code).toBe('host-unsupported');
    expect(error.message).toContain('AVX2');
    expect(reportedLines).toEqual(['error: the compiler crashed (signal: 4, SIGILL): app']);
  });

  it.each(
    [
      { commandText: 'bell build', code: 'build-failed' },
      { commandText: 'bell check', code: 'docker-run-failed' },
    ] as const,
  )('answers $code for $commandText when Docker does not start the container', async (testCase) =>
  {
    const { run, proofSystem } = await setUpContainerRun({
      runScript: 'exit 125',
      commandText: testCase.commandText,
    });

    expect(getSpecError(await proofSystem.buildProject(run)).code).toBe(testCase.code);
  });

  it('calls no Docker for a run whose interrupt was noted before', async () =>
  {
    const { run, proofSystem, loadRunCalls } = await setUpContainerRun({ runScript: 'exit 0' });

    const error = getSpecError(await proofSystem.buildProject({ ...run, isInterrupted: () => true }));

    expect(error.message).toContain('was killed by the signal SIGINT');
    await expect(loadRunCalls()).rejects.toThrow('ENOENT');
  });

  it('answers an error for a folder of the toolchain that is gone', async () =>
  {
    const { run, proofSystem, loadRunCalls } = await setUpContainerRun({ runScript: 'exit 0' });
    const missingFolderPath = join(dirname(run.toolchain.folderPath), 'rattlebell-spec-gone');

    const outcome = await proofSystem.buildProject({
      ...run,
      toolchain: { ...run.toolchain, folderPath: missingFolderPath },
    });

    expect(getSpecError(outcome).message).toContain(missingFolderPath);
    await expect(loadRunCalls()).rejects.toThrow('ENOENT');
  });
});
