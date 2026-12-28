import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import type { CheckAnswer, ProofSystemIdentity, UnprovedGoal } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { Integrity } from '@rattlebell/contract/versions';
import type {
  BuildOutcome,
  BuildRun,
  BuiltProgram,
  CrateAnswer,
  FormatAnswer,
  FormatRun,
  FunctionCounts,
  ProofRun,
  ProofSystem,
  TestOutcome,
  TestRun,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { CompilerStore, LockedRelease } from '../lib/compiler-store.ts';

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
  specLockedTestingRelease,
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

export const specTrustingAnswer: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: ['clock::now'], isComplete: true } },
};

// Its message has the form of a real run: the name of the goal, then what it says.
export const specOpenGoal: UnprovedGoal = {
  place: { path: 'src/lib.rt', line: 3, column: 7 },
  functionName: 'scale',
  message: 'returns : ⟦result ≡ x + x + 1⟧ where x = args.x',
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
  proofRuns: ProofRun[];
  buildRuns: BuildRun[];
  testRuns: TestRun[];
  formatRuns: FormatRun[];
};

type SpecProof = {
  crates: CrateAnswer[];
  // Left out, null, so bell remembers nothing of the proof.
  proofInputDigest?: Integrity | null;
};

type SpecProofSystemAnswers = {
  proveProject?: (run: ProofRun) => Promise<BellResult<SpecProof>>;
  buildProject?: (run: BuildRun) => Promise<BellResult<BuildOutcome>>;
  testProject?: (run: TestRun) => Promise<BellResult<TestOutcome>>;
  formatSources?: (run: FormatRun) => Promise<BellResult<FormatAnswer[]>>;
};

const refuseSpecRun = (): Promise<never> =>
{
  return Promise.reject(new Error('The spec gave no answer for this run of the proof system.'));
};

// A proof system that records each run and answers it as the spec says.
export const createSpecProofSystem = (answers: SpecProofSystemAnswers): SpecProofSystem =>
{
  const starts: SpecProofSystemStart[] = [];
  const proofRuns: ProofRun[] = [];
  const buildRuns: BuildRun[] = [];
  const testRuns: TestRun[] = [];
  const formatRuns: FormatRun[] = [];

  const proofSystem: ProofSystem = {
    identity: specProofSystemIdentity,
    proveProject: async (run) =>
    {
      proofRuns.push(run);

      const outcome = await (answers.proveProject ?? refuseSpecRun)(run);

      // No command reads the proved programs.
      return outcome.success
        ? { success: true, value: { proofInputDigest: null, ...outcome.value, programs: [] } }
        : outcome;
    },
    buildProject: (run) =>
    {
      buildRuns.push(run);

      return (answers.buildProject ?? refuseSpecRun)(run);
    },
    testProject: (run) =>
    {
      testRuns.push(run);

      return (answers.testProject ?? refuseSpecRun)(run);
    },
    loadContracts: refuseSpecRun,
    formatSources: (run) =>
    {
      formatRuns.push(run);

      return (answers.formatSources ?? refuseSpecRun)(run);
    },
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
    testRuns: testRuns,
    formatRuns: formatRuns,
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

const addSpecRelease = async (compilers: CompilerStore, release: LockedRelease): Promise<void> =>
{
  const build = await compilers.addBuild({
    key: toLockedBuild(release),
    archive: Readable.from([specBuildBytes]),
    expectedSizeBytes: specBuildBytes.length,
  });
  getSpecValue(build);

  const proofKit = await compilers.addProofKit({
    key: release,
    archive: Readable.from([specProofKitBytes]),
    expectedSizeBytes: specProofKitBytes.length,
  });
  getSpecValue(proofKit);
};

const addSpecToolchains = async (compilers: CompilerStore): Promise<void> =>
{
  await addSpecRelease(compilers, specLockedRelease);
  await addSpecRelease(compilers, specLockedTestingRelease);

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
  // For a spec whose store lacks the toolchains; left out, the store holds specLockedRelease, specLockedMacBuild, and
  // specLockedTestingRelease, and no request may go out.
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
