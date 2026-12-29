import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import type { CheckAnswer, ProofSystemIdentity, UnprovedGoal } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type {
  BuildOutcome,
  BuildRun,
  BuiltProgram,
  CrateAnswer,
  DetailedAnswer,
  FormatAnswer,
  FormatRun,
  FunctionCounts,
  LintOutcome,
  OpenGoal,
  ProofRun,
  ProofSystem,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { CompilerStore } from '../lib/compiler-store.ts';

import { skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { createCompilerStore, toLockedBuild } from '../lib/compiler-store.ts';
import { createPackageStore, STORE_FOLDER_NAME } from '../lib/store.ts';
import { getSpecValue } from './bell-result.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import {
  specBuildBytes,
  specLockedMacBuild,
  specLockedRelease,
  specMacBuildBytes,
  specProofKitBytes,
} from './compiler-release.ts';
import { linkSpecPackages } from './linked-packages.ts';
import {
  arrangeSpecInstalledProject,
  specAppLockfile,
  specAppManifest,
  specGeometryManifest,
} from './project-crates.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

const specCrateVersion = versionSchema.parse('1.0.0');

export const buildSpecCrateAnswer = (name: string, answer: CheckAnswer): CrateAnswer =>
{
  return { name: packageNameSchema.parse(name), version: specCrateVersion, answer: answer };
};

export const specAcceptedAnswer: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};

// Its message has the form of a real run: the name of the goal, then what it says.
export const specOpenGoal: UnprovedGoal = {
  place: { path: 'src/lib.rt', line: 3, column: 7 },
  functionName: 'scale',
  message: 'returns : ⟦result ≡ x + x + 1⟧ where x = args.x',
};

// With all a proof system can say of a goal; two of its facts share a name, and one has two lines.
export const specDetailedGoal: OpenGoal = {
  place: { path: 'src/lib.rt', line: 8, column: 6 },
  functionName: 'midpoint',
  message: 'overflow_add-result : (args.a + args.b) < (2 ^ 32)',
  brokenBy: { values: [{ name: 'a', value: '2147483648' }, { name: 'b', value: '2147483648' }], caveat: null },
  facts: [
    { name: 'this-call', text: 'ThisCall' },
    { name: 'requires', text: '⟦a ≤ b⟧ where a = args.a, b = args.b' },
    { name: 'requires', text: '{ a : ℕ;\n  b : ℕ; }' },
  ],
  givens: [{ name: 'loop-step', type: 'midpoint-loop-step → Type κ' }],
  notes: ['does not hold'],
  pastes: [{ purpose: 'answer', destination: { kind: 'folder', path: 'proofs' }, text: 'an answer\n' }],
};

export const buildSpecGoalsAnswer = (goals: OpenGoal[], goalCount: number = goals.length): DetailedAnswer =>
{
  return { state: 'refused', cause: { kind: 'goals-unproved', goals: goals, goalCount: goalCount } };
};

// Of a package above geometry.
export const specDependencyRefusedAnswer: CheckAnswer = {
  state: 'refused',
  cause: { kind: 'dependency-refused', name: packageNameSchema.parse('geometry'), version: specCrateVersion },
};

export const specProofSystemIdentity: ProofSystemIdentity = { name: 'spec-prover', methodVersion: 7 };

type SpecProofSystemStart = Parameters<CommandContext['buildProofSystem']>[0];

export type SpecProofSystem = {
  buildProofSystem: CommandContext['buildProofSystem'];
  // What each command asked for, in order.
  starts: SpecProofSystemStart[];
  // Of both kinds of proof.
  proofRuns: ProofRun[];
  buildRuns: BuildRun[];
  formatRuns: FormatRun[];
  lintRuns: ProofRun[];
};

type SpecProofSystemAnswers = {
  proveProject?: (run: ProofRun) => Promise<BellResult<{ crates: CrateAnswer[]; }>>;
  proveProjectInDetail?: ProofSystem['proveProjectInDetail'];
  buildProject?: (run: BuildRun) => Promise<BellResult<BuildOutcome>>;
  formatSources?: (run: FormatRun) => Promise<BellResult<FormatAnswer[]>>;
  lintProject?: (run: ProofRun) => Promise<BellResult<LintOutcome>>;
};

const refuseSpecRun = (): Promise<never> =>
{
  return Promise.reject(new Error('The spec gave no answer for this run of the proof system.'));
};

const answerRecorded = <TRun, TAnswer>(
  runs: TRun[],
  answer: ((run: TRun) => Promise<TAnswer>) | undefined,
): (run: TRun) => Promise<TAnswer> =>
{
  return (run) =>
  {
    runs.push(run);

    return (answer ?? refuseSpecRun)(run);
  };
};

// A proof system that records each run and answers it as the spec says.
export const createSpecProofSystem = (answers: SpecProofSystemAnswers): SpecProofSystem =>
{
  const starts: SpecProofSystemStart[] = [];
  const proofRuns: ProofRun[] = [];
  const buildRuns: BuildRun[] = [];
  const formatRuns: FormatRun[] = [];
  const lintRuns: ProofRun[] = [];
  const answerProofRun = answerRecorded(proofRuns, answers.proveProject);

  const proofSystem: ProofSystem = {
    identity: specProofSystemIdentity,
    proveProject: async (run) =>
    {
      const outcome = await answerProofRun(run);

      // No command reads the proved programs.
      return outcome.success ? { success: true, value: { ...outcome.value, programs: [] } } : outcome;
    },
    proveProjectInDetail: answerRecorded(proofRuns, answers.proveProjectInDetail),
    buildProject: answerRecorded(buildRuns, answers.buildProject),
    loadContracts: refuseSpecRun,
    formatSources: answerRecorded(formatRuns, answers.formatSources),
    lintProject: answerRecorded(lintRuns, answers.lintProject),
  };

  return {
    buildProofSystem: (start) =>
    {
      starts.push(start);

      return proofSystem;
    },
    starts: starts,
    proofRuns: proofRuns,
    buildRuns: buildRuns,
    formatRuns: formatRuns,
    lintRuns: lintRuns,
  };
};

export const specFunctionCounts: FunctionCounts = {
  total: 3751,
  proved: 0,
  contractWithoutProof: 1606,
  withoutContract: 2145,
  foreign: 0,
};

// Leaves each program where the proof system does, below its work folder.
export const buildSpecPrograms = async (
  run: BuildRun,
  contentsByName: Record<string, string>,
): Promise<BellResult<BuildOutcome>> =>
{
  skipWithoutPosixShell();

  const programs: BuiltProgram[] = [];

  for (const [name, content] of Object.entries(contentsByName))
  {
    const filePath = join(run.workFolderPath, `program-${name}`);

    await writeFile(filePath, content);
    await chmod(filePath, 0o755);
    programs.push({ name: programNameSchema.parse(name), filePath: filePath });
  }

  return { success: true, value: { kind: 'built', programs: programs, functionCounts: specFunctionCounts } };
};

// The one program of app, which its root file is.
export const buildSpecProgram = (run: BuildRun, content: string): Promise<BellResult<BuildOutcome>> =>
{
  return buildSpecPrograms(run, { app: content });
};

const addSpecToolchains = async (compilers: CompilerStore): Promise<void> =>
{
  const build = await compilers.addBuild({
    key: toLockedBuild(specLockedRelease),
    archive: Readable.from([specBuildBytes]),
    expectedSizeBytes: specBuildBytes.length,
  });
  getSpecValue(build);

  const proofKit = await compilers.addProofKit({
    key: specLockedRelease,
    archive: Readable.from([specProofKitBytes]),
    expectedSizeBytes: specProofKitBytes.length,
  });
  getSpecValue(proofKit);

  const macBuild = await compilers.addBuild({
    key: specLockedMacBuild,
    archive: Readable.from([specMacBuildBytes]),
    expectedSizeBytes: specMacBuildBytes.length,
  });
  getSpecValue(macBuild);
};

export type SpecCompilerProject = {
  context: CommandContext;
  // app of project-crates.ts, whose lockfile locks specLockedRelease.
  projectFolderPath: string;
  compilers: CompilerStore;
  reportedEvents: CommandEvent[];
};

const refuseSpecRequest = (): never =>
{
  throw new Error('A run with an installed toolchain sends no request.');
};

// An installed project with its toolchain in the store; the spec mocks ../lib/project.ts and ../lib/project-files.ts,
// as arrangeSpecInstalledProject needs.
export const setUpSpecCompilerProject = async (params: {
  proofSystem: SpecProofSystem;
  // Left out, specAppManifest.
  projectManifest?: ProjectManifest;
  // Left out, specAppLockfile.
  lockfile?: LockfileFormat2;
  // The one of the last install, whose packages the links lead to; left out, the lockfile of the project.
  installedLockfile?: LockfileFormat2;
  // Of the crates the lockfile locks, by the name it gives them; left out, specGeometryManifest alone.
  crateManifests?: Record<string, ProjectManifest>;
  host?: CommandContext['host'];
  env?: Record<string, string>;
  // Left out, a read of stdin fails.
  loadStdin?: CommandContext['loadStdin'];
  // For a spec whose store lacks the toolchains; left out, the store holds specLockedRelease and specLockedMacBuild, and
  // no request may go out.
  fetch?: typeof fetch;
}): Promise<SpecCompilerProject> =>
{
  const projectFolderPath = await createTemporaryFolder();
  const compilers = createCompilerStore(await createTemporaryFolder());
  const reportedEvents: CommandEvent[] = [];

  if (params.fetch === undefined)
  {
    await addSpecToolchains(compilers);
  }

  const store = createPackageStore(join(await createTemporaryFolder(), STORE_FOLDER_NAME));
  const lockfile = params.lockfile ?? specAppLockfile;

  await linkSpecPackages({
    lockfile: params.installedLockfile ?? lockfile,
    projectFolderPath: projectFolderPath,
    store: store,
  });
  arrangeSpecInstalledProject({
    projectFolderPath: projectFolderPath,
    lockfile: lockfile,
    projectManifest: params.projectManifest ?? specAppManifest,
    crateManifests: params.crateManifests ?? { [specGeometryManifest.name]: specGeometryManifest },
  });

  const context = buildSpecCommandContextFromFetch({
    cwd: projectFolderPath,
    env: params.env ?? {},
    fetch: params.fetch ?? refuseSpecRequest,
    store: store,
    compilers: compilers,
    buildProofSystem: params.proofSystem.buildProofSystem,
    host: params.host,
    loadStdin: params.loadStdin,
    report: (event) =>
    {
      reportedEvents.push(event);
    },
  });

  return {
    context: context,
    projectFolderPath: projectFolderPath,
    compilers: compilers,
    reportedEvents: reportedEvents,
  };
};
