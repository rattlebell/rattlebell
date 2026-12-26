import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ProjectRun } from '@rattlebell/proof-system/proof-system';

import type { CompilerCommandText, CompilerRoute } from './host.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { compilerImage } from './compiler-image.ts';
import { createRouteProofSystem } from './proof-system.ts';

const CONTAINER_ROUTE: CompilerRoute = {
  kind: 'container',
  user: { userId: 501, groupId: 20 },
  cause: 'other-platform',
};

const SPEC_SECRET_ENV = { RATTLEBELL_TOKEN: 'secret-of-the-spec' };

type SpecRun = {
  run: ProjectRun;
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
      project: {
        crates: [{
          name: packageNameSchema.parse('app'),
          version: versionSchema.parse('1.0.0'),
          kind: 'library',
          folderPath: crateFolderPath,
          rootFilePath: 'src/lib.rt',
          dependencyNames: [],
          unprovedModules: [],
          axioms: [],
        }],
      },
      toolchain: {
        compiler: specLockedRelease.compiler,
        integrities: {
          compilerIntegrity: specLockedRelease.compilerIntegrity,
          buildIntegrity: specLockedRelease.buildIntegrity,
          proofKitIntegrity: null,
        },
        buildFolderPath: await createTemporaryFolder(),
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

describe('createRouteProofSystem on the native route', () =>
{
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
      env: { PATH: '/usr/bin:/bin', ...SPEC_SECRET_ENV },
    });

    getSpecValue(await proofSystem.buildProject(run));

    const envText = await readFile(join(python, 'env'), 'utf8');

    expect(await readFile(join(python, 'arguments'), 'utf8')).toContain(
      `-I ${run.toolchain.buildFolderPath}/cargo-rattle build`,
    );
    expect(envText).toContain('PATH=/usr/bin:/bin\n');
    expect(envText).not.toContain('secret-of-the-spec');
  });

  it('asks for no errors of the compiler after a run an interrupt stopped', async () =>
  {
    const python = await createSpecProgram('python3', `printf 'start\\n' >> "\${0%/*}/starts"\nexit 130`);
    const { run } = await setUpRun();
    const proofSystem = createRouteProofSystem({
      route: { kind: 'native', pythonPath: join(python, 'python3') },
      commandText: 'bell build',
      platform: 'linux',
      env: { PATH: '/usr/bin:/bin' },
    });

    const error = getSpecError(await proofSystem.buildProject(run));

    expect(error.message).toContain('SIGINT');
    expect(await readFile(join(python, 'starts'), 'utf8')).toBe('start\n');
  });
});

describe('createRouteProofSystem on the container route', () =>
{
  const setUpContainerRun = async (params: {
    runScript: string;
    commandText?: CompilerCommandText;
  }): Promise<
    SpecRun & { proofSystem: ReturnType<typeof createRouteProofSystem>; loadRunCalls: () => Promise<string[]>; }
  > =>
  {
    const docker = await createSpecDocker(params.runScript);

    return {
      ...await setUpRun(),
      proofSystem: createRouteProofSystem({
        route: CONTAINER_ROUTE,
        commandText: params.commandText ?? 'bell build',
        platform: 'darwin',
        env: { PATH: `${docker.folderPath}:/usr/bin:/bin`, ...SPEC_SECRET_ENV },
      }),
      loadRunCalls: async () =>
      {
        const calls = (await readFile(docker.callsPath, 'utf8')).trimEnd().split('\n');

        return calls.filter((call) => call.startsWith('run '));
      },
    };
  };

  it('starts the tool in the image as the user, without a network, with its folders alone', async () =>
  {
    const { run, proofSystem, loadRunCalls } = await setUpContainerRun({ runScript: 'exit 0' });

    getSpecValue(await proofSystem.buildProject(run));

    const [call, ...furtherCalls] = await loadRunCalls();
    const mounts = [...call?.matchAll(/--mount (\S+)/gu) ?? []].map((match) => match[1]);

    expect(furtherCalls).toEqual([]);
    expect(call).toContain('--network none');
    expect(call).toContain('--read-only');
    expect(call).toContain('--user 501:20');
    expect(call).toContain('--env PATH=/usr/bin:/bin ');
    expect(call).toContain(`--entrypoint /usr/bin/python3 ${compilerImage.reference} -I `);
    expect(call).not.toContain('secret-of-the-spec');
    expect(mounts).toEqual([
      `type=bind,source=${run.toolchain.buildFolderPath},target=${run.toolchain.buildFolderPath},readonly`,
      `type=bind,source=${run.workFolderPath},target=${run.workFolderPath}`,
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

  it('answers an error for a folder of the toolchain that is gone', async () =>
  {
    const { run, proofSystem, loadRunCalls } = await setUpContainerRun({ runScript: 'exit 0' });
    const missingFolderPath = join(dirname(run.toolchain.buildFolderPath), 'rattlebell-spec-gone');

    const outcome = await proofSystem.buildProject({
      ...run,
      toolchain: { ...run.toolchain, buildFolderPath: missingFolderPath },
    });

    expect(getSpecError(outcome).message).toContain(missingFolderPath);
    await expect(loadRunCalls()).rejects.toThrow('ENOENT');
  });
});
