import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { ProveResult } from './prove.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import {
  buildSpecCrateAnswer,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specOpenGoal,
} from '../testing/proof-system.ts';
import { proveCommand } from './prove.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const PROVE = { options: { 'default-tactic': false }, positionals: [] };
const PROVE_WITH_DEFAULT_TACTIC = { options: { 'default-tactic': true }, positionals: [] };

const PROOFS_ROOT_PATH = 'proofs/Lib.antt';
const NO_PROOFS_NOTICE =
  'The project has no proofs/Lib.antt. Run `bell prove --default-tactic` to write it, so that a tactic tries every goal.';

const proofInputDigest = computeIntegrity(new TextEncoder().encode('the sources'));

const goalsOpenAnswer: CheckAnswer = {
  state: 'refused',
  cause: {
    kind: 'goals-unproved',
    goals: [
      specOpenGoal,
      {
        place: { ...specOpenGoal.place, line: 9 },
        functionName: 'area',
        message: 'returns : ⟦0 ≤ result⟧\nwhere a = args.a',
      },
    ],
    goalCount: 2,
  },
};
const sourceRejectedAnswer: CheckAnswer = {
  state: 'refused',
  cause: { kind: 'source-rejected', message: 'expected `;`', place: specOpenGoal.place },
};
const notReachedAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };
const noVerdictAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: 'out of memory' } };
const uncheckableAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['root'] },
};

const buildCrateAnswers = (geometry: CheckAnswer, app: CheckAnswer): CrateAnswer[] =>
{
  return [buildSpecCrateAnswer('geometry', geometry), buildSpecCrateAnswer('app', app)];
};

const createAnsweringProofSystem = (crates: CrateAnswer[]): SpecProofSystem =>
{
  return createSpecProofSystem({ proveProject: () => Promise.resolve({ success: true, value: { crates: crates } }) });
};

const createProofsRoot = async (projectFolderPath: string): Promise<void> =>
{
  await mkdir(join(projectFolderPath, 'proofs'));
  await writeFile(join(projectFolderPath, PROOFS_ROOT_PATH), 'own proofs');
};

describe('proveCommand', () =>
{
  it('proves in the folder the store keeps for the project, without a bound', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer);
    const proofSystem = createAnsweringProofSystem(crates);
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    expect(await proveCommand.run(PROVE, project.context)).toEqual({ success: true, value: { packages: crates } });
    expect(proofSystem.proofRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(/\/\.work\/[0-9a-f]{64}\/prove$/u) as unknown,
      timeoutSeconds: null,
    }]);
    expect(await readdir(project.projectFolderPath)).toEqual(['.rattlebell']);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Trying the goals of the project', progress: null },
    ]);
  });

  it('remembers the proof of the sources as one of bell prove', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, goalsOpenAnswer);
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        proveProject: () =>
        {
          return Promise.resolve({ success: true, value: { crates: crates, proofInputDigest: proofInputDigest } });
        },
      }),
    });

    getSpecValue(await proveCommand.run(PROVE, project.context));

    expect(await project.context.store.loadKnownProof(project.projectFolderPath)).toEqual({
      proofInputDigest: proofInputDigest,
      provedBy: 'bell prove',
      packages: crates,
    });
  });

  it('remembers no proof without a digest of its input', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer)),
    });

    getSpecValue(await proveCommand.run(PROVE, project.context));

    expect(await project.context.store.loadKnownProof(project.projectFolderPath)).toBeNull();
  });

  it('answers as ever where the proof cannot be remembered, and says so in a notice', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer);
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        proveProject: () =>
        {
          return Promise.resolve({ success: true, value: { crates: crates, proofInputDigest: proofInputDigest } });
        },
      }),
    });
    vi.spyOn(project.context.store, 'saveKnownProof').mockResolvedValue({
      success: false,
      error: { code: 'file-system-failed', message: 'The disk is full.', fix: 'Free some space.' },
    });

    expect(await proveCommand.run(PROVE, project.context)).toEqual({ success: true, value: { packages: crates } });
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual(['The disk is full.']);
  });

  it('refuses a second run of the project while the first one proves, and leaves its folder and the project alone', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer);
    const outcomesMeanwhile: BellResult<ProveResult>[] = [];
    const recordTexts: string[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      proveProject: async (run) =>
      {
        const recordPath = join(run.workFolderPath, 'record');
        await writeFile(recordPath, `of run ${proofSystem.proofRuns.length}`);

        if (proofSystem.proofRuns.length === 1)
        {
          outcomesMeanwhile.push(await proveCommand.run(PROVE_WITH_DEFAULT_TACTIC, project.context));
        }

        recordTexts.push(await readFile(recordPath, 'utf8'));

        return { success: true, value: { crates: crates } };
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    expect(await proveCommand.run(PROVE, project.context)).toEqual({ success: true, value: { packages: crates } });
    expect(outcomesMeanwhile).toMatchObject([{
      success: false,
      error: {
        code: 'project-busy',
        message: `Another \`bell prove\` works on this project, the process ${process.pid}.`,
        fix: expect.stringContaining('then run `bell prove` again') as unknown,
      },
    }]);
    expect(recordTexts).toEqual(['of run 1']);
    expect(await readdir(project.projectFolderPath)).toEqual(['.rattlebell']);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);

    getSpecValue(await proveCommand.run(PROVE, project.context));

    expect(recordTexts).toEqual(['of run 1', 'of run 2']);
  });

  it('writes the root of the proofs with --default-tactic before it proves', async () =>
  {
    const writtenTexts: string[] = [];
    const proofSystem = createSpecProofSystem({
      proveProject: async (run) =>
      {
        writtenTexts.push(await readFile(join(getRootCrate(run.project).folderPath, PROOFS_ROOT_PATH), 'utf8'));

        return { success: true, value: { crates: buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer) } };
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    getSpecValue(await proveCommand.run(PROVE_WITH_DEFAULT_TACTIC, project.context));

    expect(writtenTexts).toEqual([
      `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
`,
    ]);
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      'Wrote proofs/Lib.antt, whose default tactic tries every goal.',
    ]);
  });

  it('leaves the proofs of the project as they are with --default-tactic', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(buildCrateAnswers(specAcceptedAnswer, goalsOpenAnswer)),
    });
    await createProofsRoot(project.projectFolderPath);

    getSpecValue(await proveCommand.run(PROVE_WITH_DEFAULT_TACTIC, project.context));

    expect(await readFile(join(project.projectFolderPath, PROOFS_ROOT_PATH), 'utf8')).toBe('own proofs');
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      'proofs/Lib.antt exists, so --default-tactic leaves it as it is.',
    ]);
  });

  it.each([
    { linkedPath: 'proofs', targetPath: 'elsewhere' },
    { linkedPath: PROOFS_ROOT_PATH, targetPath: '../elsewhere/Lib.antt' },
  ])('names the link $linkedPath, writes nothing through it, and still proves', async (testCase) =>
  {
    const proofSystem = createAnsweringProofSystem(buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer));
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    await mkdir(join(project.projectFolderPath, 'elsewhere'));

    if (testCase.linkedPath !== 'proofs')
    {
      await mkdir(join(project.projectFolderPath, 'proofs'));
    }

    await symlink(testCase.targetPath, join(project.projectFolderPath, testCase.linkedPath));

    getSpecValue(await proveCommand.run(PROVE_WITH_DEFAULT_TACTIC, project.context));

    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      `${testCase.linkedPath} is a link, and bell reads no link, so no proof it leads to counts. Put the files themselves in its place.`,
    ]);
    expect(await isPathPresent(join(project.projectFolderPath, 'elsewhere/Lib.antt'))).toBe(false);
    expect(proofSystem.proofRuns).toHaveLength(1);
  });

  it.each([
    { title: 'a folder without proofs', isTargetPresent: true },
    { title: 'nothing', isTargetPresent: false },
  ])('names the link alone where proofs links to $title and goals stay open', async (testCase) =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(buildCrateAnswers(specAcceptedAnswer, goalsOpenAnswer)),
    });

    if (testCase.isTargetPresent)
    {
      await mkdir(join(project.projectFolderPath, 'elsewhere'));
    }

    await symlink('elsewhere', join(project.projectFolderPath, 'proofs'));

    getSpecValue(await proveCommand.run(PROVE, project.context));

    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      'proofs is a link, and bell reads no link, so no proof it leads to counts. Put the files themselves in its place.',
    ]);
  });

  it('names --default-tactic when goals of the project stay open and it has no proofs', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(buildCrateAnswers(specAcceptedAnswer, goalsOpenAnswer)),
    });

    getSpecValue(await proveCommand.run(PROVE, project.context));

    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([NO_PROOFS_NOTICE]);
  });

  it('names no option when only a package below has open goals', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(buildCrateAnswers(goalsOpenAnswer, specDependencyRefusedAnswer)),
    });

    getSpecValue(await proveCommand.run(PROVE, project.context));

    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([]);
  });

  it('lists the open goals and what depends on them, and says which command gives the verdict', () =>
  {
    const result: ProveResult = { packages: buildCrateAnswers(goalsOpenAnswer, specDependencyRefusedAnswer) };

    expect(drawSpecResult(proveCommand, result)).toEqual({
      person: `
  ✗ 2 of 2 packages are not proved
    2 open goals

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ refused    2    100 %

  ✗ geometry 1.0.0   2 open goals
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
    src/lib.rt:9:7 in area: returns : ⟦0 ≤ result⟧
        where a = args.a
  ✗ app 1.0.0        refused, since its dependency geometry 1.0.0 is refused

  Only b check gives the verdict, and b test runs the tests
`,
      plain: `2 of 2 packages are not proved
  2 open goals
  refused  2  100 %
geometry 1.0.0: 2 open goals:
  src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
  src/lib.rt:9:7 in area: returns : ⟦0 ≤ result⟧
    where a = args.a
app 1.0.0: refused, since its dependency geometry 1.0.0 is refused
Only \`bell check\` gives the verdict, and \`bell test\` runs the tests
`,
    });
  });

  it('says without a ring that no goal is open, and nothing of an accepted package', () =>
  {
    const result: ProveResult = { packages: buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer) };

    expect(drawSpecResult(proveCommand, result)).toEqual({
      person: `
  ✓ No goal open

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    2 of 2 packages proved

  Only b check gives the verdict, and b test runs the tests

  Next   b check   get the verdict
`,
      plain: `No goal open
  2 of 2 packages proved
Only \`bell check\` gives the verdict, and \`bell test\` runs the tests
`,
    });
    expect(drawSpecResult(proveCommand, result, { isVerbose: true }).plain).toContain('geometry 1.0.0: accepted\n');
  });

  it('keeps what an accepted package takes on trust in both forms', () =>
  {
    const trustingAnswer: CheckAnswer = {
      state: 'accepted',
      cause: { kind: 'proved', assumed: { functionNames: ['clock::now'], isComplete: true } },
    };
    const drawn = drawSpecResult(proveCommand, { packages: buildCrateAnswers(trustingAnswer, specAcceptedAnswer) });

    expect(drawn.person).toContain(`
  Not proved, but taken on trust
    geometry 1.0.0   on trust in the contracts of functions of another language: clock::now
`);
    expect(drawn.plain).toContain(
      'geometry 1.0.0: accepted, on trust in the contracts of functions of another language: clock::now\n',
    );
  });

  it('counts a package that stopped for another cause apart from the goals', () =>
  {
    const drawn = drawSpecResult(proveCommand, { packages: buildCrateAnswers(goalsOpenAnswer, sourceRejectedAnswer) });

    expect(drawn.person).toContain('    2 open goals, and 1 package without a proof for another cause\n');
    expect(drawn.plain).toContain('  2 open goals, and 1 package without a proof for another cause\n');
  });

  it('tells of the packages the proof did not reach in one line, below the goals it ended at', () =>
  {
    const result: ProveResult = { packages: buildCrateAnswers(notReachedAnswer, goalsOpenAnswer) };

    expect(drawSpecResult(proveCommand, result)).toEqual({
      person: `
  ✗ 2 of 2 packages are not proved
    2 open goals

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ refused      1    50 %
    ■ undecided    1    50 %

  ✗ app 1.0.0   2 open goals
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
    src/lib.rt:9:7 in area: returns : ⟦0 ≤ result⟧
        where a = args.a

  The proof ended there, before it decided 1 package

  Only b check gives the verdict, and b test runs the tests
`,
      plain: `2 of 2 packages are not proved
  2 open goals
  refused    1  50 %
  undecided  1  50 %
app 1.0.0: 2 open goals:
  src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
  src/lib.rt:9:7 in area: returns : ⟦0 ≤ result⟧
    where a = args.a
The proof ended there, before it decided 1 package: geometry 1.0.0
Only \`bell check\` gives the verdict, and \`bell test\` runs the tests
`,
    });
    expect(drawSpecResult(proveCommand, result, { isVerbose: true }).person).toContain(
      'before it decided 1 package: geometry 1.0.0\n',
    );
  });

  it.each([
    {
      title: 'has no verdict of its own',
      answer: noVerdictAnswer,
      clause: 'undecided, since the proof system ended without a verdict: out of memory',
    },
    {
      title: 'is uncheckable',
      answer: uncheckableAnswer,
      clause: 'uncheckable, since it uses what the proof system does not check: root',
    },
  ])('says why a package $title beside an open goal', (testCase) =>
  {
    const drawn = drawSpecResult(proveCommand, { packages: buildCrateAnswers(testCase.answer, goalsOpenAnswer) });

    expect(drawn.person).toContain(`▲ geometry 1.0.0   ${testCase.clause}\n`);
    expect(drawn.plain).toContain(`geometry 1.0.0: ${testCase.clause}\n`);
    expect(drawn.plain).toContain('2 open goals, and 1 package without a proof for another cause\n');
    expect(drawn.plain).not.toContain('The proof ended there');
  });

  it.each([
    { title: 'every package is accepted', geometry: specAcceptedAnswer, app: specAcceptedAnswer, status: 0 },
    { title: 'goals are open', geometry: specAcceptedAnswer, app: goalsOpenAnswer, status: 2 },
    {
      title: 'goals of a package below are open',
      geometry: goalsOpenAnswer,
      app: specDependencyRefusedAnswer,
      status: 2,
    },
    {
      title: 'the compiler rejects a source beside an open goal',
      geometry: goalsOpenAnswer,
      app: sourceRejectedAnswer,
      status: 1,
    },
    {
      title: 'a package is uncheckable beside an open goal',
      geometry: uncheckableAnswer,
      app: goalsOpenAnswer,
      status: 1,
    },
    {
      title: 'a package has no verdict beside an open goal',
      geometry: noVerdictAnswer,
      app: goalsOpenAnswer,
      status: 1,
    },
    { title: 'the proof ended at an open goal', geometry: notReachedAnswer, app: goalsOpenAnswer, status: 2 },
    { title: 'the proof ended at a rejected source', geometry: notReachedAnswer, app: sourceRejectedAnswer, status: 1 },
    { title: 'the run ended without a verdict', geometry: specAcceptedAnswer, app: noVerdictAnswer, status: 1 },
  ])('exits with $status when $title', (testCase) =>
  {
    expect(proveCommand.exitStatus?.({ packages: buildCrateAnswers(testCase.geometry, testCase.app) }))
      .toBe(testCase.status);
  });
});
