import { Readable } from 'node:stream';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type {
  BuildOutcome,
  CrateAnswer,
  ProjectRun,
  ProofRun,
  ProofSystem,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { CompilerStore } from '../lib/compiler-store.ts';

import { createCompilerStore, toLockedBuild } from '../lib/compiler-store.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecValue } from './bell-result.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import { specBuildBytes, specLockedRelease, specProofKitBytes } from './compiler-release.ts';
import { arrangeSpecInstalledProject, specAppLockfile } from './project-crates.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

type SpecProofSystemStart = Parameters<CommandContext['buildProofSystem']>[0];

export type SpecProofSystem = {
  buildProofSystem: CommandContext['buildProofSystem'];
  // What each command asked for, in order.
  starts: SpecProofSystemStart[];
  proofRuns: ProofRun[];
  buildRuns: ProjectRun[];
};

type SpecProofSystemAnswers = {
  proveProject?: (run: ProofRun) => Promise<BellResult<{ crates: CrateAnswer[]; }>>;
  buildProject?: (run: ProjectRun) => Promise<BellResult<BuildOutcome>>;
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
  const buildRuns: ProjectRun[] = [];

  const proofSystem: ProofSystem = {
    identity: { name: 'spec-prover', methodVersion: 7 },
    proveProject: (run) =>
    {
      proofRuns.push(run);

      return (answers.proveProject ?? refuseSpecRun)(run);
    },
    buildProject: (run) =>
    {
      buildRuns.push(run);

      return (answers.buildProject ?? refuseSpecRun)(run);
    },
    loadContracts: refuseSpecRun,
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
  };
};

export const addSpecRelease = async (compilers: CompilerStore): Promise<void> =>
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
  // Left out, specAppLockfile with specLockedRelease.
  lockfile?: LockfileFormat2;
  host?: CommandContext['host'];
  env?: Record<string, string>;
  // For a spec whose store lacks the toolchain; left out, the store holds it and no request may go out.
  fetch?: typeof fetch;
}): Promise<SpecCompilerProject> =>
{
  const projectFolderPath = await createTemporaryFolder();
  const compilers = createCompilerStore(await createTemporaryFolder());
  const reportedEvents: CommandEvent[] = [];

  if (params.fetch === undefined)
  {
    await addSpecRelease(compilers);
  }

  arrangeSpecInstalledProject({
    projectFolderPath: projectFolderPath,
    lockfile: params.lockfile ?? { ...specAppLockfile, toolchain: specLockedRelease },
    ...(params.projectManifest === undefined ? {} : { projectManifest: params.projectManifest }),
  });

  const context = buildSpecCommandContextFromFetch({
    cwd: projectFolderPath,
    env: params.env ?? {},
    fetch: params.fetch ?? refuseSpecRequest,
    store: createPackageStore(await createTemporaryFolder()),
    compilers: compilers,
    buildProofSystem: params.proofSystem.buildProofSystem,
    host: params.host,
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
