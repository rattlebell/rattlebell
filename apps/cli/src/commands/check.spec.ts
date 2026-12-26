import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { CheckResult } from './check.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_BELL_VERSION } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { checkCommand } from './check.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { timeout: null }, positionals: [] };

const PLACE = { path: 'src/lib.rt', line: 3, column: 7 };
const GEOMETRY = packageNameSchema.parse('geometry');
const VERSION = versionSchema.parse('1.0.0');

const ACCEPTED: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};
const REFUSED: CheckAnswer = {
  state: 'refused',
  cause: {
    kind: 'goals-unproved',
    goals: [{ place: PLACE, functionName: 'scale', message: 'x < 10' }],
    goalCount: 1,
  },
};
const UNDECIDED: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 5 } };
const UNCHECKABLE: CheckAnswer = { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['choice'] } };

const buildCrateAnswer = (name: string, answer: CheckAnswer): CrateAnswer =>
{
  return { name: packageNameSchema.parse(name), version: VERSION, answer: answer };
};

const buildCheckResult = (answers: CheckAnswer[]): CheckResult =>
{
  return {
    compiler: specLockedRelease.compiler,
    provenance: {
      compilerIntegrity: specLockedRelease.compilerIntegrity,
      buildIntegrity: specLockedRelease.buildIntegrity,
      proofKitIntegrity: specLockedRelease.proofKitIntegrity,
      proofSystem: { name: 'spec-prover', methodVersion: 7 },
      bellVersion: SPEC_BELL_VERSION,
    },
    packages: answers.map((answer, i) => buildCrateAnswer(`crate${i}`, answer)),
  };
};

describe('checkCommand', () =>
{
  it('answers per package, with what proved it, from a run in a new folder it removes', async () =>
  {
    const crates = [buildCrateAnswer('geometry', ACCEPTED), buildCrateAnswer('app', REFUSED)];
    const contentsAtStart: string[][] = [];
    const proofSystem = createSpecProofSystem({
      proveProject: async (run) =>
      {
        contentsAtStart.push(await readdir(run.workFolderPath));
        await mkdir(join(run.workFolderPath, 'target'));
        await writeFile(join(run.workFolderPath, 'target', 'record'), 'left by the run');

        return { success: true, value: { crates: crates } };
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const first = getSpecValue(await checkCommand.run(INPUT, project.context));
    getSpecValue(await checkCommand.run(INPUT, project.context));

    expect(first).toEqual({ ...buildCheckResult([]), packages: crates });
    expect(contentsAtStart).toEqual([[], []]);

    const [firstRun, secondRun] = proofSystem.proofRuns;

    expect(firstRun?.workFolderPath).not.toBe(secondRun?.workFolderPath);
    expect(firstRun).toMatchObject({
      workFolderPath: expect.stringContaining(join(project.projectFolderPath, '.rattlebell/check-')) as unknown,
      timeoutSeconds: null,
      project: { crates: [{ name: 'geometry' }, { name: 'app' }] },
    });
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual([]);
    expect(project.reportedEvents[0]).toEqual({ kind: 'activity', label: 'Proving 2 packages', progress: null });
  });

  it('removes its folder and passes on the error when the proof system fails', async () =>
  {
    const failure: BellError = { code: 'docker-run-failed', message: 'Docker refused.', fix: 'Start Docker.' };
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({ proveProject: () => Promise.resolve({ success: false, error: failure }) }),
    });

    expect(await checkCommand.run(INPUT, project.context)).toEqual({ success: false, error: failure });
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual([]);
  });

  it('removes its folder when the proof system throws', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: createSpecProofSystem({}) });

    await expect(checkCommand.run(INPUT, project.context)).rejects.toThrow('gave no answer');
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual([]);
  });

  it('refuses a link in the place of .rattlebell and writes nothing behind it', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outsideFolderPath = await createTemporaryFolder();
    await symlink(outsideFolderPath, join(project.projectFolderPath, '.rattlebell'));

    expect(getSpecError(await checkCommand.run(INPUT, project.context)).code).toBe('project-folder-linked');
    expect(await readdir(outsideFolderPath)).toEqual([]);
    expect(proofSystem.proofRuns).toEqual([]);
  });

  it('hands the timeout to the proof system', async () =>
  {
    const proofSystem = createSpecProofSystem({
      proveProject: () => Promise.resolve({ success: true, value: { crates: [] } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await checkCommand.run({ options: { timeout: '90' }, positionals: [] }, project.context));

    expect(proofSystem.proofRuns).toMatchObject([{ timeoutSeconds: 90 }]);
  });

  it.each(['0', '-1', '1.5', 'soon', ''])('refuses the timeout "%s" before it reads the project', async (timeout) =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const error = getSpecError(
      await checkCommand.run({ options: { timeout: timeout }, positionals: [] }, project.context),
    );

    expect(error.message).toContain('--timeout takes a whole number of seconds');
    expect(proofSystem.starts).toEqual([]);
  });

  it('names each package with its answer, then the counts', () =>
  {
    const result: CheckResult = {
      ...buildCheckResult([]),
      packages: [
        buildCrateAnswer('geometry', REFUSED),
        buildCrateAnswer('shapes', {
          state: 'refused',
          cause: { kind: 'dependency-refused', name: GEOMETRY, version: VERSION },
        }),
        buildCrateAnswer('app', UNDECIDED),
      ],
    };

    expect(checkCommand.text(result)).toBe(
      `geometry 1.0.0: refused, with 1 unproved goal:
  src/lib.rt:3:7 in scale: x < 10
shapes 1.0.0: refused, since its dependency geometry 1.0.0 is refused
app 1.0.0: undecided, since the timeout of 5 seconds stopped the proof
3 packages: 0 accepted, 2 refused, 1 undecided, 0 uncheckable.`,
    );
  });

  it.each([
    { title: 'every package is accepted', answers: [ACCEPTED, ACCEPTED], status: 0 },
    { title: 'a package is refused', answers: [ACCEPTED, REFUSED], status: 2 },
    { title: 'a package is refused beside an undecided one', answers: [UNDECIDED, REFUSED], status: 2 },
    { title: 'a package is undecided', answers: [ACCEPTED, UNDECIDED], status: 3 },
    { title: 'a package is uncheckable', answers: [UNCHECKABLE, ACCEPTED], status: 3 },
  ])('exits with $status when $title', (testCase) =>
  {
    expect(checkCommand.exitStatus?.(buildCheckResult(testCase.answers))).toBe(testCase.status);
  });
});
