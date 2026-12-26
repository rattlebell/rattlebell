import { chmod, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { BuildOutcome, ProjectRun } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema } from '@rattlebell/contract/names';

import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { BuildResult } from './build.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_UNSUPPORTED_HOST } from '../testing/command-context.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildCommand } from './build.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: {}, positionals: [] };
const APP = packageNameSchema.parse('app');
const GEOMETRY = packageNameSchema.parse('geometry');

// Leaves the program where the proof system does, below its work folder.
const buildSpecProgram = async (run: ProjectRun, content: string): Promise<BellResult<BuildOutcome>> =>
{
  const programFilePath = join(run.workFolderPath, 'program');
  await writeFile(programFilePath, content);
  await chmod(programFilePath, 0o755);

  return { success: true, value: { kind: 'built', programFilePath: programFilePath } };
};

describe('buildCommand', () =>
{
  it('builds in the folder the store keeps for the project and puts the program into it, executable', async () =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, 'first') });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outputPath = join(project.projectFolderPath, '.rattlebell/build/app');

    const result = getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(result).toEqual({ outputPath: outputPath, isRunnableOnHost: true });
    expect(buildCommand.text(result)).toBe(`Built ${outputPath}.`);
    expect(await readFile(outputPath, 'utf8')).toBe('first');
    expect(await loadPermissionBits(outputPath)).toBe(0o755);
    expect(proofSystem.buildRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(/\/\.work\/[0-9a-f]{64}\/build$/u) as unknown,
      timeoutSeconds: null,
      project: { crates: [{ name: 'geometry' }, { name: 'app' }] },
      toolchain: { integrities: { proofKitIntegrity: null } },
    }]);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell/build'))).toEqual(['app']);
    expect(project.reportedEvents).toEqual([{ kind: 'activity', label: 'Compiling app', progress: null }]);
  });

  it('refuses a link in the place of its output folder and writes nothing behind it', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outsideFolderPath = await createTemporaryFolder();
    await mkdir(join(project.projectFolderPath, '.rattlebell'));
    await symlink(outsideFolderPath, join(project.projectFolderPath, '.rattlebell/build'));

    expect(getSpecError(await buildCommand.run(INPUT, project.context)).code).toBe('project-folder-linked');
    expect(await readdir(outsideFolderPath)).toEqual([]);
    expect(proofSystem.buildRuns).toEqual([]);
  });

  it('replaces a link in the place of the program and leaves what it leads to', async () =>
  {
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecProgram(run, 'program') });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outsideFilePath = join(await createTemporaryFolder(), 'profile');
    const outputPath = join(project.projectFolderPath, '.rattlebell/build/app');
    await writeFile(outsideFilePath, 'mine');
    await mkdir(dirname(outputPath), { recursive: true });
    await symlink(outsideFilePath, outputPath);

    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(await readFile(outsideFilePath, 'utf8')).toBe('mine');
    expect(await readFile(outputPath, 'utf8')).toBe('program');
  });

  it('replaces the program of the build before', async () =>
  {
    const contents = ['first', 'second'];
    const proofSystem = createSpecProofSystem({
      buildProject: (run) => buildSpecProgram(run, contents.shift() ?? 'none'),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await buildCommand.run(INPUT, project.context));
    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(await readFile(join(project.projectFolderPath, '.rattlebell/build/app'), 'utf8')).toBe('second');
  });

  it('refuses a second build of the project while the first one runs, and builds again after it', async () =>
  {
    const outcomesMeanwhile: BellResult<BuildResult>[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      buildProject: async (run) =>
      {
        if (proofSystem.buildRuns.length === 1)
        {
          outcomesMeanwhile.push(await buildCommand.run(INPUT, project.context));
        }

        return buildSpecProgram(run, 'program');
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(outcomesMeanwhile).toMatchObject([{ success: false, error: { code: 'project-busy' } }]);
    expect(proofSystem.buildRuns).toHaveLength(1);

    getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(proofSystem.buildRuns).toHaveLength(2);
  });

  it('answers no program for a root that is a library', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () => Promise.resolve({ success: true, value: { kind: 'built', programFilePath: null } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const result = getSpecValue(await buildCommand.run(INPUT, project.context));

    expect(result).toEqual({ outputPath: null });
    expect(buildCommand.text(result)).toBe(
      'Compiled the project, whose root is a library, so there is no program.',
    );
  });

  it('lists every error of the compiler with its crate and its place, and leaves no program', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
      {
        return Promise.resolve({
          success: true,
          value: {
            kind: 'sources-rejected',
            errors: [
              {
                crateName: GEOMETRY,
                message: 'expected `;`\nfound `}`',
                place: { path: 'src/lib.rt', line: 3, column: 7 },
              },
              { crateName: APP, message: 'no such crate', place: null },
            ],
          },
        });
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const error = getSpecError(await buildCommand.run(INPUT, project.context));

    expect(error).toEqual({
      code: 'build-failed',
      message: `The compiler rejects the sources of the project:
  geometry src/lib.rt:3:7: expected \`;\`
    found \`}\`
  app: no such crate`,
      fix:
        'Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell build` again.',
    });
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/build/app'))).toBe(false);
  });

  it('passes on an error of the proof system', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;
    const proofSystem = createSpecProofSystem({
      buildProject: () => Promise.resolve({ success: false, error: failure }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    expect(await buildCommand.run(INPUT, project.context)).toEqual({ success: false, error: failure });
  });

  it('creates no folder on a machine that cannot run the compiler', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({}),
      host: SPEC_UNSUPPORTED_HOST,
    });

    expect(getSpecError(await buildCommand.run(INPUT, project.context)).code).toBe('host-unsupported');
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell'))).toBe(false);
  });

  it('says of a program for another machine that this one does not run it', () =>
  {
    const result: BuildResult = { outputPath: '/app/.rattlebell/build/app', isRunnableOnHost: false };

    expect(buildCommand.text(result)).toBe(
      'Built /app/.rattlebell/build/app, a program for x86-64 Linux, which this machine does not run.',
    );
  });
});
