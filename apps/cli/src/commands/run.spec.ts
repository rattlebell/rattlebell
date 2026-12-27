import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CommandContext } from '../command.ts';
import type { SpecCompilerProject } from '../testing/proof-system.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_CONTAINER_HOST, SPEC_MAC_HOST } from '../testing/command-context.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  buildSpecCrateManifest,
  specAppLockfile,
  specAppMacLockfile,
  specAppManifest,
  specPulledAppLockfile,
} from '../testing/project-crates.ts';
import {
  buildSpecProgram,
  buildSpecPrograms,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { runCommand } from './run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { release: false, bin: null, target: null }, positionals: [] };
const RELEASE_INPUT = { options: { release: true, bin: null, target: null }, positionals: [] };
const SERVE_INPUT = { options: { release: false, bin: 'serve', target: null }, positionals: [] };
const MAC_INPUT = { options: { release: false, bin: null, target: 'aarch64-darwin' }, positionals: [] };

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
      await runCommand.run({ ...INPUT, positionals: ['a b', '--help'] }, project.context),
    );

    expect(result).toEqual({ mode: 'development', outputPath: outputPath, exitStatus: 3 });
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

    const result = getSpecValue(await runCommand.run({ ...RELEASE_INPUT, positionals: ['ada'] }, project.context));

    expect(result).toEqual({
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

    const lines = project.reportedEvents.flatMap((event) => event.kind === 'program-output' ? [event.line] : []);

    expect(lines).toContain('PORT=8000');
    expect(lines.join('\n')).not.toContain('RATTLEBELL_');
  });

  it('leaves the terminal to the program without --json, once bell took its own line off it', async () =>
  {
    const project = await setUpSpecProgram('echo "$1" > seen; exit 4');
    const calls: string[] = [];

    const result = getSpecValue(
      await runCommand.run({ ...INPUT, positionals: ['ada'] }, {
        ...project.context,
        programTerminal: {
          isInteractive: false,
          isInterruptShared: false,
          release: () =>
          {
            calls.push('release');
          },
          writeLine: (text) =>
          {
            calls.push(text);
          },
        },
      }),
    );

    expect(result.exitStatus).toBe(4);
    expect(await readFile(join(project.projectFolderPath, 'seen'), 'utf8')).toBe('ada\n');
    expect(calls).toEqual(['release']);
    expect(project.reportedEvents).toHaveLength(1);
  });

  it('runs the program in a container on a machine that does not run it itself', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = run ] && exit 5; exit 1');
    const project = await setUpSpecProgram('exit 0', {
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin`, PORT: '8000' },
    });

    const result = getSpecValue(await runCommand.run({ ...INPUT, positionals: ['ada'] }, project.context));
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
      mode: 'development',
      outputPath: join(project.projectFolderPath, '.rattlebell/build/serve'),
      exitStatus: 4,
    });

    const releaseServeInput = { ...SERVE_INPUT, options: { ...SERVE_INPUT.options, release: true } };

    expect(getSpecValue(await runCommand.run(releaseServeInput, project.context))).toEqual({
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

    expect(getSpecError(await runCommand.run({ options: testCase.options, positionals: [] }, project.context)))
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

  it('stops at an installed package the lockfile does not lock, before it starts the proof system', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      lockfile: specPulledAppLockfile,
      installedLockfile: specAppLockfile,
    });

    expect(getSpecError(await runCommand.run(INPUT, project.context))).toEqual({
      code: 'not-installed',
      message: 'rattlebell.lock locks packages the project does not hold: geometry 1.2.0 (installed: 1.0.0).',
      fix: `Run \`bell install\` in ${project.projectFolderPath}, then run \`bell run\` again.`,
    });
    expect(proofSystem.starts).toEqual([]);
  });
});
