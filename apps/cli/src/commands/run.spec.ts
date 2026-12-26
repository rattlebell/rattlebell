import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CommandContext } from '../command.ts';
import type { SpecCompilerProject } from '../testing/proof-system.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_CONTAINER_HOST } from '../testing/command-context.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { buildSpecCrateManifest, specAppManifest } from '../testing/project-crates.ts';
import { buildSpecProgram, createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { runCommand } from './run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: {}, positionals: [] };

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
      await runCommand.run({ options: {}, positionals: ['a b', '--help'] }, project.context),
    );

    expect(result).toEqual({ outputPath: outputPath, exitStatus: 3 });
    expect(runCommand.exitStatus?.(result)).toBe(3);
    expect(drawSpecResult(runCommand, result)).toEqual({ person: '', plain: '' });
    expect(project.reportedEvents[0]).toEqual({ kind: 'activity', label: 'Compiling app', progress: null });
    expect(project.reportedEvents.slice(1)).toHaveLength(2);
    expect(project.reportedEvents).toContainEqual({
      kind: 'program-output',
      stream: 'stdout',
      line: `a b|--help|${await realpath(project.projectFolderPath)}`,
    });
    expect(project.reportedEvents).toContainEqual({ kind: 'program-output', stream: 'stderr', line: 'loud' });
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
      await runCommand.run({ options: {}, positionals: ['ada'] }, {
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

    const result = getSpecValue(await runCommand.run({ options: {}, positionals: ['ada'] }, project.context));
    const calls = await readFile(docker.callsPath, 'utf8');

    expect(result.exitStatus).toBe(5);
    expect(calls).toContain(' --env PORT ');
    expect(calls).toContain(`49152 ${project.projectFolderPath}/.rattlebell/build/app ada`);
    expect(calls).not.toContain('--interactive');
  });

  it('starts nothing where the compiler rejects the sources, and names bell run in the fix', async () =>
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

    const error = getSpecError(await runCommand.run(INPUT, project.context));

    expect(error.code).toBe('build-failed');
    expect(error.fix).toContain('run `bell run` again');
    expect(project.reportedEvents).toEqual([{ kind: 'activity', label: 'Compiling app', progress: null }]);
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
        'Run `bell build` to compile the library, or `bell run` in a project whose root is a program, such as src/main.rt.',
    });
    expect(proofSystem.buildRuns).toEqual([]);
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell'))).toBe(false);
  });
});
