import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { ProveResult } from './prove.ts';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { writeSpecInternalCrates } from '../testing/internal-crates.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specDetailedGoal,
  specOpenGoal,
  specRejectedAnswer,
  specTrustingAnswer,
} from '../testing/proof-system.ts';
import { proveCommand } from './prove.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const PROVE = { options: { 'default-tactic': false }, positionals: [] };
const PROVE_WITH_DEFAULT_TACTIC = { options: { 'default-tactic': true }, positionals: [] };

const PROOFS_ROOT_PATH = 'proofs/Lib.antt';
const NO_PROOFS_NOTICE =
  'The project has no proofs/Lib.antt. Run `bell prove --default-tactic` to write it, so that a tactic tries every goal.';

const proofInputDigest = buildSpecIntegrity('s');

const goalsOpenAnswer = buildSpecGoalsAnswer([
  specOpenGoal,
  {
    place: { ...specOpenGoal.place, line: 9 },
    functionName: 'area',
    message: 'returns : ⟦0 ≤ result⟧\nwhere a = args.a',
  },
]);
const notReachedAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };
const noVerdictAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: 'out of memory' } };
const uncheckableAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['root'] },
};

const detailedAnswer = buildSpecGoalsAnswer([specDetailedGoal, specOpenGoal]);

const buildCrateAnswers = (geometry: CheckAnswer, app: CheckAnswer): CrateAnswer[] =>
{
  return [buildSpecCrateAnswer('geometry', geometry), buildSpecCrateAnswer('app', app)];
};

const createAnsweringProofSystem = (crates: CrateAnswer[]): SpecProofSystem =>
{
  return createSpecProofSystem({
    proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: crates } }),
  });
};

const createProofsRoot = async (projectFolderPath: string): Promise<void> =>
{
  await mkdir(join(projectFolderPath, 'proofs'));
  await writeFile(join(projectFolderPath, PROOFS_ROOT_PATH), 'own proofs');
};

describe('proveCommand', () =>
{
  it('qualifies the number of open goals when the compiler cut its list of errors', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, goalsOpenAnswer);
    const truncatedErrors = { found: 120, listed: 100 };
    const proofSystem = createSpecProofSystem({
      proveProjectInDetail: () =>
        Promise.resolve({ success: true, value: { crates: crates, truncatedErrors: truncatedErrors } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const result = getSpecValue(await proveCommand.run(PROVE, project.context));
    const text = drawSpecResult(proveCommand, result);

    expect(result.truncatedErrors).toEqual(truncatedErrors);
    expect(result.packages).toEqual(crates);
    expect(text.person).toContain('2 open goals listed');
    expect(text.plain).toContain('2 open goals listed');
    expect(text.plain).toContain('The compiler listed 100 of 120 errors');
    expect(text.plain).not.toContain('120 open goals');
  });

  it('never claims that no goal is open when the compiler left errors out', () =>
  {
    const result: ProveResult = {
      projectFolder: '/project',
      packages: buildCrateAnswers(specAcceptedAnswer, specRejectedAnswer),
      truncatedErrors: { found: 212, listed: null },
    };
    const text = drawSpecResult(proveCommand, result);

    expect(text.plain).toContain('No open goal listed');
    expect(text.plain).toContain('The compiler listed only some of the 212 errors');
  });

  it('proves in the folder the store keeps for the project, without a bound', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer);
    const proofSystem = createAnsweringProofSystem(crates);
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    expect(await proveCommand.run(PROVE, project.context)).toEqual({
      success: true,
      value: { projectFolder: project.projectFolderPath, packages: crates },
    });
    expect(proofSystem.proofRuns).toMatchObject([{
      workFolderPath: expect.stringMatching(buildStoreWorkFolderPattern('prove')) as unknown,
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
        proveProjectInDetail: () =>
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

  it('refuses a second run of the project while the first one proves, and leaves its folder and the project alone', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer);
    const outcomesMeanwhile: BellResult<ProveResult>[] = [];
    const recordTexts: string[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      proveProjectInDetail: async (run) =>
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

    expect(await proveCommand.run(PROVE, project.context)).toEqual({
      success: true,
      value: { projectFolder: project.projectFolderPath, packages: crates },
    });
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
      proveProjectInDetail: async (run) =>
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

  it('writes the root of the proofs of each crate of the project that lacks one with --default-tactic', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer)),
    });
    await writeSpecInternalCrates(project.projectFolderPath);
    await writeFolderFiles(project.projectFolderPath, {
      'crates/text/src/lib.rt': '',
      'crates/text/proofs/Lib.antt': 'own proofs',
      'crates/wire/src/lib.rt': '',
      'crates/wire/elsewhere/README.md': '',
      'bins/serve/src/main.rt': '',
    });
    await symlink('elsewhere', join(project.projectFolderPath, 'crates/wire/proofs'));

    getSpecValue(await proveCommand.run(PROVE_WITH_DEFAULT_TACTIC, project.context));

    const loadProofs = (folderPath: string): Promise<string> =>
    {
      return readFile(join(project.projectFolderPath, folderPath, PROOFS_ROOT_PATH), 'utf8');
    };

    expect(await loadProofs('crates/codec')).toBe(await loadProofs('.'));
    expect(await loadProofs('crates/text')).toBe('own proofs');
    expect(await readdir(join(project.projectFolderPath, 'crates/wire/elsewhere'))).toEqual(['README.md']);
    expect(await readdir(join(project.projectFolderPath, 'bins/serve'))).toEqual(['src']);
    expect(
      await isPathPresent(join(project.projectFolderPath, '.rattlebell/crates/geometry/crates/codec/proofs')),
    ).toBe(false);
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      'Wrote proofs/Lib.antt, whose default tactic tries every goal.',
      'Wrote crates/codec/proofs/Lib.antt, whose default tactic tries every goal.',
      'crates/text/proofs/Lib.antt exists, so --default-tactic leaves it as it is.',
      'crates/wire/proofs is a link, and bell reads no link, so no proof it leads to counts. Put the files themselves in its place.',
    ]);
  });

  it('names the missing file of each crate with an open goal, and none for a program below bins/', async () =>
  {
    const goals = ['crates/codec/src/lib.rt', 'crates/text/src/lib.rt', 'bins/serve/src/main.rt'].map((path) =>
    {
      return { ...specOpenGoal, place: { ...specOpenGoal.place, path: path } };
    });
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(buildCrateAnswers(specAcceptedAnswer, buildSpecGoalsAnswer(goals))),
    });
    await writeSpecInternalCrates(project.projectFolderPath);
    await writeFolderFiles(project.projectFolderPath, {
      'crates/text/src/lib.rt': '',
      'crates/text/proofs/Lib.antt': 'own proofs',
      'crates/wire/src/lib.rt': '',
      'bins/serve/src/main.rt': '',
    });

    getSpecValue(await proveCommand.run(PROVE, project.context));

    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([
      NO_PROOFS_NOTICE.replace('proofs/Lib.antt', 'crates/codec/proofs/Lib.antt'),
    ]);
  });

  it('lists the open goals and what depends on them, and says which command gives the verdict', () =>
  {
    const result: ProveResult = {
      projectFolder: '/project',
      packages: buildCrateAnswers(goalsOpenAnswer, specDependencyRefusedAnswer),
    };

    expect(drawSpecResult(proveCommand, result)).toEqual({
      person: `
  ✗ 2 of 2 packages are not proved
    2 open goals

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ━ refused    2    100 %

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

  it('hands on what the proof system says of each open goal', async () =>
  {
    const crates = buildCrateAnswers(specAcceptedAnswer, detailedAnswer);
    const project = await setUpSpecCompilerProject({ proofSystem: createAnsweringProofSystem(crates) });

    expect(getSpecValue(await proveCommand.run(PROVE, project.context))).toEqual({
      projectFolder: project.projectFolderPath,
      packages: crates,
    });
  });

  it('puts what breaks a goal and what is known at it below the goal, whole with --verbose', () =>
  {
    const result: ProveResult = {
      projectFolder: '/project',
      packages: buildCrateAnswers(specAcceptedAnswer, detailedAnswer),
    };
    const drawn = drawSpecResult(proveCommand, result);
    const drawnWhole = drawSpecResult(proveCommand, result, { isVerbose: true });

    expect(drawn.person).toContain(`
    src/lib.rt:8:6 in midpoint: overflow_add-result : (args.a + args.b) < (2 ^ 32)
      fails at a = 2147483648, b = 2147483648
      known: this-call, requires
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
`);
    expect(drawn.plain).toContain(`app 1.0.0: 2 open goals:
  src/lib.rt:8:6 in midpoint: overflow_add-result : (args.a + args.b) < (2 ^ 32)
    fails at a = 2147483648, b = 2147483648
    known: this-call, requires
  src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x
`);
    expect(drawnWhole.person).toContain(`
      fails at a = 2147483648, b = 2147483648
      known: this-call : ThisCall
      known: requires : ⟦a ≤ b⟧ where a = args.a, b = args.b
      known: requires : { a : ℕ;
            b : ℕ; }
`);
    expect(drawnWhole.plain).toContain(`
    fails at a = 2147483648, b = 2147483648
    known: this-call : ThisCall
    known: requires : ⟦a ≤ b⟧ where a = args.a, b = args.b
    known: requires : { a : ℕ;
          b : ℕ; }
`);
  });

  it('says without a ring that no goal is open, and nothing of an accepted package', () =>
  {
    const result: ProveResult = {
      projectFolder: '/project',
      packages: buildCrateAnswers(specAcceptedAnswer, specAcceptedAnswer),
    };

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
    const drawn = drawSpecResult(proveCommand, {
      projectFolder: '/project',
      packages: buildCrateAnswers(specTrustingAnswer, specAcceptedAnswer),
    });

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
    const drawn = drawSpecResult(proveCommand, {
      projectFolder: '/project',
      packages: buildCrateAnswers(goalsOpenAnswer, specRejectedAnswer),
    });

    expect(drawn.person).toContain('    2 open goals, and 1 package without a proof for another cause\n');
    expect(drawn.plain).toContain('  2 open goals, and 1 package without a proof for another cause\n');
  });

  it('tells of the packages the proof did not reach in one line, below the goals it ended at', () =>
  {
    const result: ProveResult = {
      projectFolder: '/project',
      packages: buildCrateAnswers(notReachedAnswer, goalsOpenAnswer),
    };

    expect(drawSpecResult(proveCommand, result)).toEqual({
      person: `
  ✗ 2 of 2 packages are not proved
    2 open goals

    ━━━━━━━━━━━━━━━━━━━━╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱

    ━ refused      1    50 %
    ╱ undecided    1    50 %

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
    const drawn = drawSpecResult(proveCommand, {
      projectFolder: '/project',
      packages: buildCrateAnswers(testCase.answer, goalsOpenAnswer),
    });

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
      app: specRejectedAnswer,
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
    { title: 'the proof ended at a rejected source', geometry: notReachedAnswer, app: specRejectedAnswer, status: 1 },
    { title: 'the run ended without a verdict', geometry: specAcceptedAnswer, app: noVerdictAnswer, status: 1 },
  ])('exits with $status when $title', (testCase) =>
  {
    expect(
      proveCommand.exitStatus?.({
        projectFolder: '/project',
        packages: buildCrateAnswers(testCase.geometry, testCase.app),
      }),
    )
      .toBe(testCase.status);
  });
});
