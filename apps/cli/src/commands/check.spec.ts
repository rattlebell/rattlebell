import { mkdir, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';

import type { CheckResult } from './check.ts';

import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';

import { buildOwnedNamePrefix, loadCurrentEntryOwner } from '../lib/entry-owner.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_BELL_VERSION } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { DEAD_PID } from '../testing/dead-process.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specInternalCratesProject, writeSpecInternalCrates } from '../testing/internal-crates.ts';
import { buildSpecCrateManifest, specAppLockfile, specAppManifest } from '../testing/project-crates.ts';
import {
  buildSpecCrateAnswer,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specOpenGoal,
  specProofSystemIdentity,
  specTrustingAnswer,
} from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { checkCommand } from './check.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { timeout: null }, positionals: [] };

const proofInputDigest = buildSpecIntegrity('s');

const refusedAnswer: CheckAnswer = {
  state: 'refused',
  cause: { kind: 'goals-unproved', goals: [specOpenGoal], goalCount: 1 },
};
const undecidedAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 5 } };
const uncheckableAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['choice'] },
};

const buildCheckResult = (answers: CheckAnswer[]): CheckResult =>
{
  return {
    compiler: specLockedRelease.compiler,
    provenance: {
      compilerIntegrity: specLockedRelease.compilerIntegrity,
      buildIntegrity: specLockedRelease.buildIntegrity,
      proofKitIntegrity: specLockedRelease.proofKitIntegrity,
      proofSystem: specProofSystemIdentity,
      bellVersion: SPEC_BELL_VERSION,
    },
    packages: answers.map((answer, i) => buildSpecCrateAnswer(`crate${i}`, answer)),
  };
};

describe('checkCommand', () =>
{
  it('answers per package, with what proved it, from a run in a new folder it removes', async () =>
  {
    const crates = [buildSpecCrateAnswer('geometry', specAcceptedAnswer), buildSpecCrateAnswer('app', refusedAnswer)];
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
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
    expect(project.reportedEvents[0]).toEqual({ kind: 'activity', label: 'Proving 2 packages', progress: null });
  });

  it('remembers the proof of the sources as one of bell check', async () =>
  {
    const crates = [buildSpecCrateAnswer('geometry', specAcceptedAnswer), buildSpecCrateAnswer('app', refusedAnswer)];
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        proveProject: () =>
        {
          return Promise.resolve({ success: true, value: { crates: crates, proofInputDigest: proofInputDigest } });
        },
      }),
    });

    getSpecValue(await checkCommand.run(INPUT, project.context));

    expect(await project.context.store.loadKnownProof(project.projectFolderPath)).toEqual({
      proofInputDigest: proofInputDigest,
      provedBy: 'bell check',
      packages: crates,
    });
  });

  it('proves the internal crates of each package, and answers and counts per package', async () =>
  {
    const goal = { ...specOpenGoal, place: { path: 'crates/codec/src/lib.rt', line: 4, column: 5 } };
    const crates = [
      buildSpecCrateAnswer('geometry', specAcceptedAnswer),
      buildSpecCrateAnswer('app', { state: 'refused', cause: { kind: 'goals-unproved', goals: [goal], goalCount: 1 } }),
    ];
    const proofSystem = createSpecProofSystem({
      proveProject: () => Promise.resolve({ success: true, value: { crates: crates } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    await writeSpecInternalCrates(project.projectFolderPath);

    const result = getSpecValue(await checkCommand.run(INPUT, project.context));

    expect(proofSystem.proofRuns).toMatchObject([{ project: specInternalCratesProject }]);
    expect(result.packages).toEqual(crates);
    expect(project.reportedEvents[0]).toEqual({ kind: 'activity', label: 'Proving 2 packages', progress: null });
    expect(drawSpecResult(checkCommand, result).plain).toContain('  crates/codec/src/lib.rt:4:5 in scale: ');
  });

  it('removes its folder and passes on the error when the proof system fails', async () =>
  {
    const failure: BellError = { code: 'docker-run-failed', message: 'Docker refused.', fix: 'Start Docker.' };
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({ proveProject: () => Promise.resolve({ success: false, error: failure }) }),
    });

    expect(await checkCommand.run(INPUT, project.context)).toEqual({ success: false, error: failure });
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
  });

  it('removes its folder when the proof system throws', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: createSpecProofSystem({}) });

    await expect(checkCommand.run(INPUT, project.context)).rejects.toThrow('gave no answer');
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
  });

  it('removes the folder a killed check left behind and nothing else of the project', async () =>
  {
    const proofSystem = createSpecProofSystem({
      proveProject: () => Promise.resolve({ success: true, value: { crates: [] } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const owner = getSpecValue(await loadCurrentEntryOwner());
    const killedFolderName = `${buildOwnedNamePrefix('check-', { ...owner, pid: DEAD_PID })}aaaaaa`;
    await mkdir(join(project.projectFolderPath, '.rattlebell', killedFolderName, 'target'), { recursive: true });
    await mkdir(join(project.projectFolderPath, '.rattlebell', 'build'));

    getSpecValue(await checkCommand.run(INPUT, project.context));

    expect((await readdir(join(project.projectFolderPath, '.rattlebell'))).toSorted()).toEqual(['build', 'crates']);
  });

  it('refuses a link in the place of .rattlebell and writes nothing behind it', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const outsideFolderPath = join(await createTemporaryFolder(), 'outside');
    await rename(join(project.projectFolderPath, '.rattlebell'), outsideFolderPath);
    await symlink(outsideFolderPath, join(project.projectFolderPath, '.rattlebell'));

    expect(getSpecError(await checkCommand.run(INPUT, project.context)).code).toBe('project-folder-linked');
    expect(await readdir(outsideFolderPath)).toEqual(['crates']);
    expect(proofSystem.proofRuns).toEqual([]);
  });

  it('refuses a file in the place of .rattlebell in a project without dependencies', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: 'src/main.rt',
        rattle: specAppManifest.rattle ?? null,
      }),
      lockfile: { ...specAppLockfile, packages: {} },
    });
    const bellFolderPath = join(project.projectFolderPath, '.rattlebell');
    await rm(bellFolderPath, { recursive: true });
    await writeFile(bellFolderPath, 'a file');

    expect(getSpecError(await checkCommand.run(INPUT, project.context)).code).toBe('project-folder-linked');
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

  it('gives the verdict and rings once for a person where every package is accepted', () =>
  {
    expect(drawSpecResult(checkCommand, buildCheckResult([specAcceptedAnswer, specAcceptedAnswer]))).toEqual({
      person: `
  ◆ Every contract holds

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    2 of 2 packages proved

  b check runs no test, b test does
\x07`,
      plain: `Every contract holds
  2 of 2 packages proved
crate0 1.0.0: accepted
crate1 1.0.0: accepted
\`bell check\` runs no test, \`bell test\` does
`,
    });
  });

  it('keeps what an accepted package takes on trust in both forms', () =>
  {
    const result = buildCheckResult([specAcceptedAnswer, specTrustingAnswer]);

    expect(drawSpecResult(checkCommand, result)).toEqual({
      person: `
  ◆ Every contract holds

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    2 of 2 packages proved

  Not proved, but taken on trust
    crate1 1.0.0   on trust in the contracts of functions of another language: clock::now

  b check runs no test, b test does
\x07`,
      plain: `Every contract holds
  2 of 2 packages proved
crate0 1.0.0: accepted
crate1 1.0.0: accepted, on trust in the contracts of functions of another language: clock::now
\`bell check\` runs no test, \`bell test\` does
`,
    });
  });

  it('names each package that is refused or undecided with its cause, and counts the accepted one', () =>
  {
    const result: CheckResult = {
      ...buildCheckResult([]),
      packages: [
        buildSpecCrateAnswer('base', specAcceptedAnswer),
        buildSpecCrateAnswer('geometry', refusedAnswer),
        buildSpecCrateAnswer('shapes', specDependencyRefusedAnswer),
        buildSpecCrateAnswer('app', undecidedAnswer),
      ],
    };

    expect(drawSpecResult(checkCommand, result)).toEqual({
      person: `
  ✗ 3 of 4 packages are not proved

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ proved       1    25 %
    ■ refused      2    50 %
    ■ undecided    1    25 %

  ✗ geometry 1.0.0   refused, with 1 unproved goal
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
  ✗ shapes 1.0.0     refused, since its dependency geometry 1.0.0 is refused
  ▲ app 1.0.0        undecided, since the timeout of 5 seconds stopped the proof

  b check runs no test, b test does

  Next   b prove   work on the open goals
`,
      plain: `3 of 4 packages are not proved
  proved     1  25 %
  refused    2  50 %
  undecided  1  25 %
base 1.0.0: accepted
geometry 1.0.0: refused, with 1 unproved goal:
  src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
shapes 1.0.0: refused, since its dependency geometry 1.0.0 is refused
app 1.0.0: undecided, since the timeout of 5 seconds stopped the proof
\`bell check\` runs no test, \`bell test\` does
`,
    });
    expect(drawSpecResult(checkCommand, result, { isVerbose: true }).person).toContain('✓ base 1.0.0       accepted\n');
  });

  it('warns where a package is uncheckable and none is refused, and names no next command', () =>
  {
    expect(drawSpecResult(checkCommand, buildCheckResult([specAcceptedAnswer, uncheckableAnswer]))).toEqual({
      person: `
  ▲ 1 of 2 packages is not proved

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ proved         1    50 %
    ■ uncheckable    1    50 %

  ▲ crate1 1.0.0   uncheckable, since it uses what the proof system does not check: choice

  b check runs no test, b test does
`,
      plain: `warning  1 of 2 packages is not proved
  proved       1  50 %
  uncheckable  1  50 %
crate0 1.0.0: accepted
crate1 1.0.0: uncheckable, since it uses what the proof system does not check: choice
\`bell check\` runs no test, \`bell test\` does
`,
    });
  });

  it('counts the packages the run did not reach for a person, and names each in the plain form', () =>
  {
    const result = buildCheckResult([{ state: 'undecided', cause: { kind: 'not-reached' } }, refusedAnswer]);
    const drawn = drawSpecResult(checkCommand, result);

    expect(drawn.person).toContain('\n  The proof ended there, before it decided 1 package\n');
    expect(drawn.person).not.toContain('crate0');
    expect(drawn.plain).toContain(
      'crate0 1.0.0: undecided, since the run ended at another package of the project before it decided this one\n',
    );
  });

  it.each([
    { title: 'every package is accepted', answers: [specAcceptedAnswer, specAcceptedAnswer], status: 0 },
    { title: 'a package is refused', answers: [specAcceptedAnswer, refusedAnswer], status: 2 },
    { title: 'a package is refused beside an undecided one', answers: [undecidedAnswer, refusedAnswer], status: 2 },
    { title: 'a package is undecided', answers: [specAcceptedAnswer, undecidedAnswer], status: 3 },
    { title: 'a package is uncheckable', answers: [uncheckableAnswer, specAcceptedAnswer], status: 3 },
  ])('exits with $status when $title', (testCase) =>
  {
    expect(checkCommand.exitStatus?.(buildCheckResult(testCase.answers))).toBe(testCase.status);
  });
});
