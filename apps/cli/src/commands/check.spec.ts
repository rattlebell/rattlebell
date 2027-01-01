import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';

import type { CheckResult } from './check.ts';

import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { checkCommandJsonDocumentSchema, proveCommandJsonDocumentSchema } from '@rattlebell/contract/proof-command';
import { buildTimedOutAnswer, notReachedAnswer } from '@rattlebell/contract/reported-text';
import { escapeWorkflowProperty } from '@rattlebell/contract/workflow-annotation';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { runSpecBell } from '../testing/bell-run.ts';
import { SPEC_BELL_VERSION } from '../testing/command-context.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specInternalCratesProject, writeSpecInternalCrates } from '../testing/internal-crates.ts';
import { buildSpecCrateManifest, specAppLockfile, specAppManifest } from '../testing/project-crates.ts';
import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specDetailedGoal,
  specOpenGoal,
  specProofSystemIdentity,
  specRefusedAnswer,
  specTrustingAnswer,
} from '../testing/proof-system.ts';
import { checkCommand } from './check.ts';
import { commands } from './index.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: { timeout: null }, positionals: [] };

const proofInputDigest = buildSpecIntegrity('s');

const undecidedAnswer = buildTimedOutAnswer(5);
const uncheckableAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['choice'] },
};

const buildCheckResult = (answers: CheckAnswer[]): CheckResult =>
{
  return {
    projectFolder: '/project',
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

const listCheckFolders = async (storeFolderPath: string): Promise<string[]> =>
{
  return (await readdir(storeFolderPath)).filter((name) => name.startsWith('.check'));
};

describe('annotations of a proof', () =>
{
  it.each(['check', 'prove'])('annotates a GitHub Actions log for bell %s while preserving its JSON', async (command) =>
  {
    const goal = {
      ...(command === 'check' ? specOpenGoal : specDetailedGoal),
      place: specDetailedGoal.place,
      functionName: 'a,b:c',
      message: '100%\nsecond line\u202E',
    };
    const crates = [
      buildSpecCrateAnswer('geometry', specAcceptedAnswer),
      buildSpecCrateAnswer('app', buildSpecGoalsAnswer([goal])),
    ];
    const proofSystem = createSpecProofSystem({
      proveProject: () => Promise.resolve({ success: true, value: { crates: crates } }),
      proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: crates } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const run = (format: string, actions: string) =>
      runSpecBell({
        argv: [command, format],
        env: { GITHUB_ACTIONS: actions },
        commandEntries: commands,
        buildContext: ({ report }) => Promise.resolve({ success: true, value: { ...project.context, report: report } }),
      });

    const text = await run('--plain', 'true');
    const file = escapeWorkflowProperty(join(project.projectFolderPath, 'src/lib.rt'));
    expect(text.exitStatus).toBe(2);
    expect(text.stderr.split('\n').filter((line) => line.startsWith('::error'))).toEqual([
      `::error file=${file},line=8,col=6,title=Open goal in a%2Cb%3Ac::100%25%0Asecond line`,
    ]);
    expect(text.stdout).not.toContain('::error');
    expect((await run('--plain', 'false')).stderr).not.toContain('::error');

    const json = await run('--json', 'true');
    expect(json.exitStatus).toBe(2);
    expect(json.stderr).not.toContain('::error');
    const schema = command === 'check' ? checkCommandJsonDocumentSchema : proveCommandJsonDocumentSchema;
    const document: unknown = JSON.parse(json.stdout);
    expect(schema.parse(document)).toEqual(document);
    expect(document).toMatchObject({
      ok: true,
      result: { projectFolder: project.projectFolderPath, packages: crates },
    });
  });
});

describe('checkCommand', () =>
{
  it('says which errors the compiler printed, independently of the unproved goals', async () =>
  {
    const crates = [
      buildSpecCrateAnswer('geometry', specAcceptedAnswer),
      buildSpecCrateAnswer('app', specRefusedAnswer),
    ];
    const truncatedErrors = { found: 120, listed: 100 };
    const proofSystem = createSpecProofSystem({
      proveProject: () =>
        Promise.resolve({ success: true, value: { crates: crates, truncatedErrors: truncatedErrors } }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const result = getSpecValue(await checkCommand.run(INPUT, project.context));
    const text = drawSpecResult(checkCommand, result);

    expect(result.truncatedErrors).toEqual(truncatedErrors);
    expect(result.packages).toEqual(crates);
    expect(text.plain).toContain('The compiler listed 100 of 120 errors');
    expect(text.person).toContain('The compiler listed 100 of 120 errors');
  });

  it('answers per package, with what proved it, from a run in a new folder it removes', async () =>
  {
    const crates = [
      buildSpecCrateAnswer('geometry', specAcceptedAnswer),
      buildSpecCrateAnswer('app', specRefusedAnswer),
    ];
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

    expect(first).toEqual({ ...buildCheckResult([]), projectFolder: project.projectFolderPath, packages: crates });
    expect(contentsAtStart).toEqual([[], []]);

    const [firstRun, secondRun] = proofSystem.proofRuns;
    const storeFolderPath = project.context.store.rootFolderPath;

    expect(firstRun?.workFolderPath).not.toBe(secondRun?.workFolderPath);
    expect(firstRun).toMatchObject({
      workFolderPath: expect.stringContaining(join(storeFolderPath, '.check-')) as unknown,
      timeoutSeconds: null,
      project: { crates: [{ name: 'geometry' }, { name: 'app' }] },
    });
    expect(await listCheckFolders(storeFolderPath)).toEqual([]);
    expect(await readdir(join(project.projectFolderPath, '.rattlebell'))).toEqual(['crates']);
    expect(project.reportedEvents[0]).toEqual({ kind: 'activity', label: 'Proving 2 packages', progress: null });
  });

  it('remembers the proof of the sources as one of bell check', async () =>
  {
    const crates = [
      buildSpecCrateAnswer('geometry', specAcceptedAnswer),
      buildSpecCrateAnswer('app', specRefusedAnswer),
    ];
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
      buildSpecCrateAnswer('app', buildSpecGoalsAnswer([goal])),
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
    expect(await listCheckFolders(project.context.store.rootFolderPath)).toEqual([]);
  });

  it('writes nothing into a project without dependencies', async () =>
  {
    const proofSystem = createSpecProofSystem({
      proveProject: () => Promise.resolve({ success: true, value: { crates: [] } }),
    });
    const project = await setUpSpecCompilerProject({
      proofSystem: proofSystem,
      projectManifest: buildSpecCrateManifest({
        name: 'app',
        root: 'src/main.rt',
        rattle: specAppManifest.rattle ?? null,
      }),
      lockfile: { ...specAppLockfile, packages: {} },
    });
    await rm(join(project.projectFolderPath, '.rattlebell'), { recursive: true });
    const namesBefore = await readdir(project.projectFolderPath);

    getSpecValue(await checkCommand.run(INPUT, project.context));

    expect(await readdir(project.projectFolderPath)).toEqual(namesBefore);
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
        buildSpecCrateAnswer('geometry', specRefusedAnswer),
        buildSpecCrateAnswer('shapes', specDependencyRefusedAnswer),
        buildSpecCrateAnswer('app', undecidedAnswer),
      ],
    };

    expect(drawSpecResult(checkCommand, result)).toEqual({
      person: `
  ✗ 3 of 4 packages are not proved

    ━━━━━━━━━━╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱■■■■■■■■■■

    ━ proved       1    25 %
    ╱ refused      2    50 %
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

    ━━━━━━━━━━━━━━━━━━━━╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱

    ━ proved         1    50 %
    ╱ uncheckable    1    50 %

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
    const result = buildCheckResult([notReachedAnswer, specRefusedAnswer]);
    const drawn = drawSpecResult(checkCommand, result);

    expect(drawn.person).toContain('\n  The proof ended there, before it decided 1 package\n');
    expect(drawn.person).not.toContain('crate0');
    expect(drawn.plain).toContain(
      'crate0 1.0.0: undecided, since the run ended at another package of the project before it decided this one\n',
    );
  });

  it.each([
    { title: 'every package is accepted', answers: [specAcceptedAnswer, specAcceptedAnswer], status: 0 },
    { title: 'a package is refused', answers: [specAcceptedAnswer, specRefusedAnswer], status: 2 },
    { title: 'a package is refused beside an undecided one', answers: [undecidedAnswer, specRefusedAnswer], status: 2 },
    { title: 'a package is undecided', answers: [specAcceptedAnswer, undecidedAnswer], status: 3 },
    { title: 'a package is uncheckable', answers: [uncheckableAnswer, specAcceptedAnswer], status: 3 },
  ])('exits with $status when $title', (testCase) =>
  {
    expect(checkCommand.exitStatus?.(buildCheckResult(testCase.answers))).toBe(testCase.status);
  });
});
