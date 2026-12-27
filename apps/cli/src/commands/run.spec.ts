import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { loadProject, saveManifest } from '../lib/project.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  listSpecProgramLines,
  SPEC_CONTAINER_HOST,
  SPEC_MAC_HOST,
  SPEC_REGISTRY_URL,
  SPEC_UNSUPPORTED_HOST,
} from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  buildSpecCrateManifest,
  specAppLockfile,
  specAppMacLockfile,
  specAppManifest,
} from '../testing/project-crates.ts';
import {
  buildSpecProgram,
  buildSpecPrograms,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createRouteProofSystem } from '../toolchain/proof-system.ts';
import { runCommand } from './run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { release: false, bin: null, target: null }, positionals: [], programArguments: [] };
const RELEASE_INPUT = { ...INPUT, options: { ...INPUT.options, release: true } };
const SERVE_INPUT = { ...INPUT, options: { ...INPUT.options, bin: 'serve' } };
const MAC_INPUT = { ...INPUT, options: { ...INPUT.options, target: 'aarch64-darwin' } };

// A project whose build leaves the shell script as its program.
const setUpSpecProgram = (
  script: string,
  machine: { host?: CommandContext['host']; env?: Record<string, string>; } = {},
): Promise<SpecCompilerProject> =>
{
  return setUpSpecCompilerProject({
    proofSystem: createSpecProofSystem({
      buildProject: (run) =>
      {
        return buildSpecProgram(
          run,
          `#!/bin/sh
${script}`,
        );
      },
    }),
    ...machine,
  });
};

const writeSpecPrograms = async (projectFolderPath: string, relativePaths: string[]): Promise<void> =>
{
  for (const relativePath of relativePaths)
  {
    await mkdir(dirname(join(projectFolderPath, relativePath)), { recursive: true });
    await writeFile(join(projectFolderPath, relativePath), '');
  }
};

describe('runCommand', () =>
{
  it('builds the program, runs it in the folder of the project, and reports each of its lines under --json', async () =>
  {
    const project = await setUpSpecProgram(`echo "$1|$2|$PWD"
echo loud >&2
cat
exit 3`);
    const outputPath = join(project.projectFolderPath, '.rattlebell/build/app');

    const result = getSpecValue(
      await runCommand.run({ ...INPUT, programArguments: ['a b', '--help'] }, project.context),
    );

    expect(result).toEqual({
      kind: 'program',
      name: 'app',
      mode: 'development',
      outputPath: outputPath,
      exitStatus: 3,
    });
    expect(runCommand.exitStatus?.(result)).toBe(3);
    expect(drawSpecResult(runCommand, result)).toEqual({ person: '', plain: '' });
    expect(project.reportedEvents[0]).toEqual({
      kind: 'activity',
      label: 'Compiling app for development',
      progress: null,
    });
    expect(project.reportedEvents.slice(1)).toHaveLength(2);
    expect(project.reportedEvents).toContainEqual({
      kind: 'program-output',
      stream: 'stdout',
      line: `a b|--help|${await realpath(project.projectFolderPath)}`,
    });
    expect(project.reportedEvents).toContainEqual({ kind: 'program-output', stream: 'stderr', line: 'loud' });
  });

  it('builds for release and runs the program of that build', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: (run) =>
      {
        return buildSpecProgram(
          run,
          `#!/bin/sh
echo "${run.mode} $1"`,
        );
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await runCommand.run(INPUT, project.context));

    const result = getSpecValue(
      await runCommand.run({ ...RELEASE_INPUT, programArguments: ['ada'] }, project.context),
    );

    expect(result).toEqual({
      kind: 'program',
      name: 'app',
      mode: 'release',
      outputPath: join(project.projectFolderPath, '.rattlebell/release/app'),
      exitStatus: 0,
    });
    expect(proofSystem.starts.map((start) => start.commandText)).toEqual(['bell run', 'bell run --release']);
    expect(project.reportedEvents.at(-1)).toEqual({ kind: 'program-output', stream: 'stdout', line: 'release ada' });
  });

  it('answers 128 plus the signal that ended the program', async () =>
  {
    const project = await setUpSpecProgram('kill -TERM $$');

    expect(getSpecValue(await runCommand.run(INPUT, project.context)).exitStatus).toBe(143);
  });

  it('hands the program the environment of the shell without the variables of bell', async () =>
  {
    const project = await setUpSpecProgram('env', {
      env: { PATH: '/usr/bin:/bin', PORT: '8000', RATTLEBELL_TOKEN: 'bell_ci_spec' },
    });

    getSpecValue(await runCommand.run(INPUT, project.context));

    const lines = listSpecProgramLines(project.reportedEvents);

    expect(lines).toContain('PORT=8000');
    expect(lines.join('\n')).not.toContain('RATTLEBELL_');
  });

  it('runs the program in a container on a machine that does not run it itself', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = run ] && exit 5; exit 1');
    const project = await setUpSpecProgram('exit 0', {
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin`, PORT: '8000' },
    });

    const result = getSpecValue(await runCommand.run({ ...INPUT, programArguments: ['ada'] }, project.context));
    const calls = await readFile(docker.callsPath, 'utf8');

    expect(result.exitStatus).toBe(5);
    expect(calls).toContain(' --env PORT ');
    expect(calls).toContain(`49152 ${project.projectFolderPath}/.rattlebell/build/app ada`);
    expect(calls).not.toContain('--interactive');
  });

  it('runs the program of a Mac on the Mac itself, without Docker', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, '#!/bin/sh\nexit 6') }),
      lockfile: specAppMacLockfile,
      host: SPEC_MAC_HOST,
      env: { PATH: '/nowhere' },
    });

    const result = getSpecValue(await runCommand.run(MAC_INPUT, project.context));

    expect(result).toEqual({
      kind: 'program',
      name: 'app',
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/aarch64-darwin/app'),
      exitStatus: 6,
    });
  });

  it('names the machine a program for a Mac needs where the system does not start it', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, '#!/nowhere/sh') }),
      lockfile: specAppMacLockfile,
      host: SPEC_MAC_HOST,
    });

    const error = getSpecError(await runCommand.run(MAC_INPUT, project.context));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).toContain('Run the program on macOS 15 or later on Apple silicon');
    expect(error.fix).toContain('run `bell run --target aarch64-darwin` again');
  });

  it.each([
    { input: INPUT, commandText: 'bell run', mode: 'development' },
    { input: RELEASE_INPUT, commandText: 'bell run --release', mode: 'release' },
  ])('starts nothing where the compiler rejects the sources, and names $commandText in the fix', async (testCase) =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: () =>
        {
          return Promise.resolve({
            success: true,
            value: {
              kind: 'sources-rejected',
              errors: [{ crateName: specAppManifest.name, message: 'expected `;`', place: null }],
            },
          });
        },
      }),
    });

    const error = getSpecError(await runCommand.run(testCase.input, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.fix).toContain(`run \`${testCase.commandText}\` again`);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: `Compiling app for ${testCase.mode}`, progress: null },
    ]);
  });

  it('runs the program --bin names, of the mode it is called with, and without it the one named like the package', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) =>
        {
          const serveStatus = run.mode === 'release' ? 5 : 4;

          return buildSpecPrograms(run, { app: '#!/bin/sh\nexit 3', serve: `#!/bin/sh\nexit ${serveStatus}` });
        },
      }),
    });

    await writeSpecPrograms(project.projectFolderPath, ['bins/serve/src/main.rt']);

    expect(getSpecValue(await runCommand.run(INPUT, project.context)).exitStatus).toBe(3);
    expect(getSpecValue(await runCommand.run(SERVE_INPUT, project.context))).toEqual({
      kind: 'program',
      name: 'serve',
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/serve'),
      exitStatus: 4,
    });

    const releaseServeInput = { ...SERVE_INPUT, options: { ...SERVE_INPUT.options, release: true } };

    expect(getSpecValue(await runCommand.run(releaseServeInput, project.context))).toEqual({
      kind: 'program',
      name: 'serve',
      mode: 'release',
      outputPath: join(project.projectFolderPath, '.rattlebell/release/serve'),
      exitStatus: 5,
    });
  });

  it('refuses a program the project does not have before it builds', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const error = getSpecError(await runCommand.run(SERVE_INPUT, project.context));

    expect(error).toMatchObject({ code: 'invalid-request', message: 'app has no program "serve". It has app.' });
    expect(proofSystem.buildRuns).toEqual([]);
  });

  it.each([{ target: 'arm64-macos', code: 'invalid-request' }, { target: 'aarch64-darwin', code: 'host-unsupported' }])(
    'refuses the target $target on a machine that is no Mac before it builds',
    async (testCase) =>
    {
      const proofSystem = createSpecProofSystem({});
      const project = await setUpSpecCompilerProject({ proofSystem: proofSystem, lockfile: specAppMacLockfile });

      const error = getSpecError(
        await runCommand.run({ ...INPUT, options: { ...INPUT.options, target: testCase.target } }, project.context),
      );

      expect(error.code).toBe(testCase.code);
      expect(proofSystem.buildRuns).toEqual([]);
    },
  );

  it('lets the build say what is wrong with a folder that holds no program', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) =>
        {
          const [fault] = run.project.programs.faults;

          return Promise.resolve({
            success: true,
            value: {
              kind: 'sources-rejected',
              errors: [{ crateName: specAppManifest.name, message: fault ?? 'no fault', place: null }],
            },
          });
        },
      }),
    });

    await writeSpecPrograms(project.projectFolderPath, ['bins/serve/main.rt']);

    const error = getSpecError(await runCommand.run(SERVE_INPUT, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('the folder "bins/serve" holds no regular file at src/main.rt');
  });

  it.each([
    {
      title: 'a name no program has',
      machine: {},
      root: 'src/main.rt',
      programFiles: ['bins/serve/src/main.rt'],
      options: { release: true, bin: 'server', target: null },
      message: 'app has no program "server". It has app, serve.',
      fix: 'Name one of them, such as `bell run --release --bin app`.',
    },
    {
      title: 'several programs of which none is named like the project',
      machine: {},
      root: 'src/lib.rt',
      programFiles: ['bins/migrate/src/main.rt', 'bins/serve/src/main.rt'],
      options: { release: true, bin: null, target: null },
      message: 'app has several programs, and none is named like it: migrate, serve.',
      fix: 'Name the one to run, such as `bell run --release --bin migrate`.',
    },
    {
      title: 'several programs for a Mac',
      machine: { lockfile: specAppMacLockfile, host: SPEC_MAC_HOST },
      root: 'src/lib.rt',
      programFiles: ['bins/migrate/src/main.rt', 'bins/serve/src/main.rt'],
      options: { release: false, bin: null, target: 'aarch64-darwin' },
      message: 'app has several programs, and none is named like it: migrate, serve.',
      fix: 'Name the one to run, such as `bell run --target aarch64-darwin --bin migrate`.',
    },
    {
      title: 'a library for a Mac',
      machine: { lockfile: specAppMacLockfile, host: SPEC_MAC_HOST },
      root: 'src/lib.rt',
      programFiles: [],
      options: { release: true, bin: null, target: 'aarch64-darwin' },
      message: 'app is a library, so there is no program to run.',
      fix:
        'Run `bell build --release --target aarch64-darwin` to compile the library, or `bell run --release --target aarch64-darwin` in a project that has a program: at its root, such as src/main.rt, or beside it, such as bins/serve/src/main.rt.',
    },
  ])('names the command as it was called in the fix for $title', async (testCase) =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({}),
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: testCase.root,
        dependencies: { geometry: '^1.0.0' },
        rattle: specAppManifest.rattle ?? null,
      }),
      ...testCase.machine,
    });

    await writeSpecPrograms(project.projectFolderPath, testCase.programFiles);

    expect(getSpecError(await runCommand.run({ ...INPUT, options: testCase.options }, project.context)))
      .toEqual({ code: 'invalid-request', message: testCase.message, fix: testCase.fix });
  });

  it('refuses a project whose root is a library before it builds', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: 'src/lib.rt',
        dependencies: { geometry: '^1.0.0' },
        rattle: specAppManifest.rattle ?? null,
      }),
    });

    expect(getSpecError(await runCommand.run(INPUT, project.context))).toEqual({
      code: 'invalid-request',
      message: 'app is a library, so there is no program to run.',
      fix:
        'Run `bell build` to compile the library, or `bell run` in a project that has a program: at its root, such as src/main.rt, or beside it, such as bins/serve/src/main.rt.',
    });
    expect(proofSystem.buildRuns).toEqual([]);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
  });
});

const buildSpecScriptsManifest = (scripts: Record<string, string>): ProjectManifest =>
{
  return buildSpecCrateManifest({
    name: 'app',
    root: 'src/main.rt',
    dependencies: { geometry: '^1.0.0' },
    rattle: specAppManifest.rattle ?? null,
    scripts: scripts,
  });
};

// A project with the scripts, the root program app, and the program serve, whose programs print their name and their
// arguments. Any request ends the spec, unless it brings a fetch of its own, which also leaves the store empty.
const setUpNamedProject = async (
  params: {
    scripts?: Record<string, string>;
    proofSystem?: SpecProofSystem;
    host?: CommandContext['host'];
    env?: Record<string, string>;
    fetch?: typeof fetch;
  } = {},
): Promise<SpecCompilerProject> =>
{
  const { scripts, proofSystem, ...machine } = params;
  const project = await setUpSpecCompilerProject({
    proofSystem: proofSystem ?? createSpecProofSystem({
      buildProject: (run) =>
      {
        return buildSpecPrograms(run, {
          app: '#!/bin/sh\necho "app $*"',
          serve: '#!/bin/sh\necho "serve $*"',
        });
      },
    }),
    projectManifest: buildSpecScriptsManifest(scripts ?? {}),
    env: { PATH: '/usr/bin:/bin' },
    ...machine,
  });

  await writeSpecPrograms(project.projectFolderPath, ['bins/serve/src/main.rt']);

  return project;
};

// A project whose scripts find the real bell on their PATH, which reads the project from the disk.
const setUpNestedProject = async (scripts: Record<string, string>): Promise<SpecCompilerProject> =>
{
  // The lowest Node.js the CLI takes, 22.15, starts a TypeScript file with the flag alone.
  const bellFolderPath = await createSpecProgram(
    'bell',
    `exec '${process.execPath}' --experimental-strip-types '${join(import.meta.dirname, '../bell.ts')}' "$@"`,
  );
  const project = await setUpNamedProject({
    scripts: scripts,
    env: { PATH: `${bellFolderPath}:/usr/bin:/bin`, RATTLEBELL_HOME: await createTemporaryFolder() },
  });

  getSpecValue(
    await saveManifest({ folderPath: project.projectFolderPath, manifest: buildSpecScriptsManifest(scripts) }),
  );

  return project;
};

// Notes each signal it gets. It goes on for a while after the first one, so a second one is counted too, and ends by
// itself where none comes.
const SPEC_SIGNAL_SCRIPT =
  `trap 'seen=1; echo SIGINT >> signals' INT; trap 'seen=1; echo SIGTERM >> signals' TERM; echo ready > signals; i=0; until [ -n "$seen" ] || [ $i -ge 100 ]; do sleep 0.05; i=$((i + 1)); done; sleep 0.5; sleep 0.5; exit 7`;

const buildNamedInput = (
  name: string,
  options: { release?: boolean; bin?: string; } = {},
): Parameters<typeof runCommand.run>[0] =>
{
  return { options: { ...INPUT.options, ...options }, positionals: [name], programArguments: [] };
};

describe('runCommand with a name', () =>
{
  it('starts the script before the program of that name, in the folder of the project', async () =>
  {
    const project = await setUpNamedProject({ scripts: { serve: 'echo "script $PWD"; exit 3; echo' } });

    const result = getSpecValue(await runCommand.run(buildNamedInput('serve'), project.context));

    expect(result).toEqual({ kind: 'script', name: 'serve', exitStatus: 3 });
    expect(runCommand.exitStatus?.(result)).toBe(3);
    expect(listSpecProgramLines(project.reportedEvents)).toEqual([
      `script ${await realpath(project.projectFolderPath)}`,
    ]);
  });

  it('starts the program of that name with the arguments, and reaches it by --bin beside a script', async () =>
  {
    const project = await setUpNamedProject({ scripts: { app: 'echo script' } });

    const named = getSpecValue(
      await runCommand.run({ ...buildNamedInput('serve'), programArguments: ['--port', '1'] }, project.context),
    );
    const chosen = getSpecValue(
      await runCommand.run({ ...INPUT, options: { ...INPUT.options, bin: 'app' } }, project.context),
    );

    expect(named).toEqual({
      kind: 'program',
      name: 'serve',
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/serve'),
      exitStatus: 0,
    });
    expect(chosen).toMatchObject({ kind: 'program', name: 'app' });
    expect(listSpecProgramLines(project.reportedEvents)).toEqual(['serve --port 1', 'app ']);
  });

  it.each([
    { argv: ['run', 'serve', '--port', '1'], line: 'serve --port 1' },
    { argv: ['run', 'serve', '--', 'a'], line: 'serve -- a' },
    { argv: ['run', '--', 'serve'], line: 'app serve' },
    { argv: ['run', '--bin', 'serve', '--', '--port', '1'], line: 'serve --port 1' },
  ])('reads $argv as $line', async (testCase) =>
  {
    const project = await setUpNamedProject();

    const run = await runSpecBellInContext(project.context, ['--json', ...testCase.argv]);

    expect(run.exitStatus).toBe(0);
    expect(run.stderr).toContain(JSON.stringify({ kind: 'program-output', stream: 'stdout', line: testCase.line }));
  });

  it.each([
    { title: 'a script', name: 'dev', code: null },
    { title: 'a program of the project', name: 'serve', code: 'toolchain-not-installed' },
    { title: 'a name nobody has', name: 'migrate', code: 'program-not-found' },
  ])('sends no request for $title with an empty toolchain store', async (testCase) =>
  {
    fakeRegistry.reset();

    const project = await setUpNamedProject({ scripts: { dev: 'echo hi' }, fetch: fakeRegistry.fetch });

    const outcome = await runCommand.run(buildNamedInput(testCase.name), project.context);

    expect(outcome.success ? null : outcome.error.code).toBe(testCase.code);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('runs a script without an install, a toolchain, and Docker', async () =>
  {
    const project = await setUpNamedProject({
      scripts: { dev: 'echo hi' },
      host: SPEC_UNSUPPORTED_HOST,
      fetch: fakeRegistry.fetch,
    });

    vi.mocked(loadInstalledProjectFiles).mockRejectedValue(new Error('A script reads no lockfile.'));

    getSpecValue(await runCommand.run(buildNamedInput('dev'), project.context));

    expect(listSpecProgramLines(project.reportedEvents)).toEqual(['hi']);
  });

  it.each([
    { title: 'by name', input: buildNamedInput('app'), pullCount: 2 },
    { title: 'without a name', input: INPUT, pullCount: 0 },
  ])('keeps Docker from a download in $pullCount of the two containers of a run $title', async (testCase) =>
  {
    const docker = await createSpecDocker(`case "$*" in
  image* | run*' --network none '*) exit 0 ;;
  run*) exit 5 ;;
esac
exit 1`);
    const env = { PATH: `${docker.folderPath}:/usr/bin:/bin` };
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({}),
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: 'src/main.rt',
        rattle: specAppManifest.rattle ?? null,
      }),
      lockfile: { ...specAppLockfile, packages: {} },
      host: SPEC_CONTAINER_HOST,
      env: env,
    });

    await writeSpecPrograms(project.projectFolderPath, ['src/main.rt']);

    const result = getSpecValue(
      await runCommand.run(testCase.input, {
        ...project.context,
        // The fake Docker compiles nothing, so the spec leaves the program in its place.
        buildProofSystem: (start) =>
        {
          const proofSystem = createRouteProofSystem({ ...start, platform: 'darwin', env: env });

          return {
            ...proofSystem,
            buildProject: async (run) =>
            {
              await proofSystem.buildProject(run);

              return buildSpecProgram(run, '#!/bin/sh');
            },
          };
        },
      }),
    );
    const calls = await readFile(docker.callsPath, 'utf8');

    expect(result.exitStatus).toBe(5);
    expect(calls.match(/^run --rm /gmu)).toHaveLength(2);
    expect(calls.match(/^run --rm .* --pull never /gmu) ?? []).toHaveLength(testCase.pullCount);
    expect(calls.match(/--pull/gu) ?? []).toHaveLength(testCase.pullCount);
  });

  it('ends before both containers where the image is not on the machine, and names the whole call', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const project = await setUpNamedProject({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });

    const error = getSpecError(await runCommand.run(buildNamedInput('serve', { release: true }), project.context));

    expect(error.code).toBe('docker-run-failed');
    expect(error.fix).toContain('run `bell run --release serve` again');
    expect(await readFile(docker.callsPath, 'utf8')).not.toMatch(/^run /mu);
  });

  it('hands a program in a script no variable of bell, which the script itself has', async () =>
  {
    const project = await setUpNamedProject({
      scripts: { dev: 'env' },
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { app: '', serve: '#!/bin/sh\nenv' }),
      }),
      env: { PATH: '/usr/bin:/bin', RATTLEBELL_TOKEN: 'bell_ci_spec' },
    });

    getSpecValue(await runCommand.run(buildNamedInput('dev'), project.context));

    const scriptLines = listSpecProgramLines(project.reportedEvents);
    const scriptEnv = Object.fromEntries(scriptLines.map((line) =>
    {
      const separatorIndex = line.indexOf('=');

      return [line.slice(0, separatorIndex), line.slice(separatorIndex + 1)];
    }));

    expect(Object.keys(scriptEnv)).toEqual(
      expect.arrayContaining(['RATTLEBELL_TOKEN', 'RATTLEBELL_RUNNING_SCRIPTS']),
    );

    getSpecValue(await runCommand.run(buildNamedInput('serve'), { ...project.context, env: scriptEnv }));

    expect(listSpecProgramLines(project.reportedEvents).slice(scriptLines.length).join('\n')).not.toContain(
      'RATTLEBELL_',
    );
  });

  it('ends a chain of scripts that comes back before the third start', async () =>
  {
    const project = await setUpNestedProject({ a: 'echo start a; bell run b', b: 'echo start b; bell run a' });

    const result = getSpecValue(await runCommand.run(buildNamedInput('a'), project.context));
    const lines = listSpecProgramLines(project.reportedEvents);

    expect(result).toEqual({ kind: 'script', name: 'a', exitStatus: 1 });
    expect(lines.filter((line) => line.startsWith('start '))).toEqual(['start a', 'start b']);
    expect(lines.join('\n')).toContain('a → b → a');
  });

  it.each<{ signal: NodeJS.Signals; }>([{ signal: 'SIGINT' }, { signal: 'SIGTERM' }])(
    'hands what a bell in a script started one $signal of a call under --json',
    async ({ signal }) =>
    {
      const project = await setUpNestedProject({
        dev: 'exec bell run inner',
        inner: SPEC_SIGNAL_SCRIPT,
      });
      const signalsPath = join(project.projectFolderPath, 'signals');
      const running = runCommand.run(buildNamedInput('dev'), project.context);

      await vi.waitFor(async () => expect(await readFile(signalsPath, 'utf8')).toBe('ready\n'), 4000);
      process.emit(signal, signal);

      expect(getSpecValue(await running)).toEqual({ kind: 'script', name: 'dev', exitStatus: 7 });
      expect(await readFile(signalsPath, 'utf8')).toBe(`ready\n${signal}\n`);
    },
    10_000,
  );

  it('hands on the SIGTERM a script under --json sends to a bell it started', async () =>
  {
    const project = await setUpNestedProject({
      // It waits for the inner script no longer than the bell that starts it runs.
      dev: 'bell run inner & pid=$!; until [ -s signals ] || ! kill -0 $pid; do sleep 0.05; done; kill $pid; wait $pid',
      inner: SPEC_SIGNAL_SCRIPT,
    });

    const result = getSpecValue(await runCommand.run(buildNamedInput('dev'), project.context));

    expect(await readFile(join(project.projectFolderPath, 'signals'), 'utf8')).toBe('ready\nSIGTERM\n');
    expect(result).toEqual({ kind: 'script', name: 'dev', exitStatus: 7 });
  }, 15_000);

  it.each<{ signal: NodeJS.Signals; receivers: string[]; }>([
    { signal: 'SIGTERM', receivers: ['shell'] },
    // As a terminal does when it closes.
    { signal: 'SIGHUP', receivers: ['shell', 'started'] },
  ])('hands a $signal of a call under --json to $receivers of a script', async ({ signal, receivers }) =>
  {
    const project = await setUpNamedProject({
      scripts: {
        // What the shell started holds the output open, so bell waits a while for it once the shell ended.
        dev:
          `trap 'echo shell >> signals; exit 7' TERM HUP; (trap 'echo started >> signals' TERM HUP; echo ready > signals; i=0; while [ $i -lt 40 ]; do sleep 0.05; i=$((i + 1)); done) & wait`,
      },
    });
    const signalsPath = join(project.projectFolderPath, 'signals');
    const running = runCommand.run(buildNamedInput('dev'), project.context);

    await vi.waitFor(async () => expect(await readFile(signalsPath, 'utf8')).toBe('ready\n'), 4000);
    process.emit(signal, signal);

    expect(getSpecValue(await running)).toEqual({ kind: 'script', name: 'dev', exitStatus: 7 });
    expect((await readFile(signalsPath, 'utf8')).trimEnd().split('\n').toSorted()).toEqual(['ready', ...receivers]);
  }, 10_000);

  it.each([
    { title: 'a name nobody has', name: 'depoly', options: {}, code: 'program-not-found' },
    { title: 'an option a script does not take', name: 'deploy', options: { release: true }, code: 'invalid-request' },
    { title: 'a name beside --bin', name: 'deploy', options: { bin: 'serve' }, code: 'invalid-request' },
  ])('shows no argument in the error of $title, and says that they stay', async (testCase) =>
  {
    const project = await setUpNamedProject({ scripts: { deploy: 'echo hi' } });

    const error = getSpecError(
      await runCommand.run({
        ...buildNamedInput(testCase.name, testCase.options),
        programArguments: ['--password', 'hunter2'],
      }, project.context),
    );

    expect(error.code).toBe(testCase.code);
    expect(`${error.message} ${error.fix}`).not.toMatch(/--password|hunter2/u);
    expect(error.fix).toContain('with the same arguments');
  });

  it('refuses an option of a build for a script, which then does not start', async () =>
  {
    const project = await setUpNamedProject({ scripts: { dev: 'echo hi' } });

    const error = getSpecError(await runCommand.run(buildNamedInput('dev', { release: true }), project.context));

    expect(error).toMatchObject({
      code: 'invalid-request',
      message: expect.stringContaining('no --release') as unknown,
    });
    expect(project.reportedEvents).toEqual([]);
  });

  it('refuses a name beside --bin before it reads the project', async () =>
  {
    const project = await setUpNamedProject();

    vi.mocked(loadProject).mockRejectedValue(new Error('The call alone is refused.'));

    const error = getSpecError(await runCommand.run(buildNamedInput('foo', { bin: 'serve' }), project.context));

    expect(error.code).toBe('invalid-request');
    expect(error.fix).toContain(`\`bell run --registry ${SPEC_REGISTRY_URL} --bin serve -- foo\``);
  });

  it('ends a name nobody has with the fault below bins/, before it asks for a toolchain', async () =>
  {
    fakeRegistry.reset();

    const project = await setUpNamedProject({ fetch: fakeRegistry.fetch, host: SPEC_UNSUPPORTED_HOST });

    await writeSpecPrograms(project.projectFolderPath, ['bins/migrate/main.rt']);

    expect(getSpecError(await runCommand.run(buildNamedInput('migrate', { release: true }), project.context))).toEqual({
      code: 'build-failed',
      message: `The compiler rejects the sources of the project:
  app: the folder "bins/migrate" holds no regular file at src/main.rt or src/main.rs, so it is no program`,
      fix:
        'Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell run --release migrate` again.',
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([
    { name: 'servr', fix: 'Run `bell run serve`, the closest name. For a published package, run `bell x servr`.' },
    {
      name: '@acme/migrate@1.2.0',
      fix: 'Name one of them, such as `bell run dev`. For a published package, run `bell x @acme/migrate@1.2.0`.',
    },
    { name: 'no-package', fix: 'Name one of them, such as `bell run dev`.' },
    { name: 'constructor', fix: expect.stringContaining('`bell x constructor`') as string },
  ])('lists the scripts and the programs for $name, which nobody has', async (testCase) =>
  {
    const project = await setUpNamedProject({ scripts: { dev: 'echo hi' } });

    const error = getSpecError(
      await runCommand.run(buildNamedInput(testCase.name), { ...project.context, registryUrl: DEFAULT_REGISTRY_URL }),
    );

    expect(error).toEqual({
      code: 'program-not-found',
      message:
        `The project has no script and no program "${testCase.name}". Its scripts are dev. Its programs are app, serve.`,
      fix: testCase.fix,
    });
  });

  it('names the registry in the call of bell x that would miss it', async () =>
  {
    const project = await setUpNamedProject();

    const error = getSpecError(await runCommand.run(buildNamedInput('migrate'), project.context));

    expect(error.fix).toContain(`\`bell x --registry ${SPEC_REGISTRY_URL} migrate\``);
  });

  it.each<{ title: string; buildProject: ProofSystem['buildProject']; code: BellError['code']; }>([
    {
      title: 'the compiler rejects the sources',
      buildProject: () =>
      {
        return Promise.resolve({
          success: true,
          value: {
            kind: 'sources-rejected',
            errors: [{ crateName: specAppManifest.name, message: 'expected `;`', place: null }],
          },
        });
      },
      code: 'build-failed',
    },
    {
      title: 'the system does not start the program',
      buildProject: (run) => buildSpecPrograms(run, { app: '', serve: '#!/nowhere/sh' }),
      code: 'host-unsupported',
    },
  ])('names the whole call in the fix where $title', async (testCase) =>
  {
    const project = await setUpNamedProject({
      proofSystem: createSpecProofSystem({ buildProject: testCase.buildProject }),
    });

    const error = getSpecError(await runCommand.run(buildNamedInput('serve', { release: true }), project.context));

    expect(error.code).toBe(testCase.code);
    expect(error.fix).toContain('run `bell run --release serve` again');
  });
});
