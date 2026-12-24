import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { PlatformCheckProvenance } from '@rattlebell/contract/platform-checks';

import type { BazelCommands, WorkspacePlan } from './workspace-plan.ts';

import { buildBazelCommands } from './workspace-plan.ts';

export type TrialPlan = {
  // The folder of the root crate in the workspace, from which Rattle prints its paths.
  bazelPackage: string;
  // Starts the trial without Bazel.
  scriptPath: string;
  // Holds the key of the preparation that wrote the script.
  keyPath: string;
  // Build what the trial needs and write the script.
  bazelCommands: BazelCommands;
};

// The trial of the root project, the target the rules of Rattle declare beside each crate as <crate>.dev.
export const planTrial = (workspace: WorkspacePlan): TrialPlan =>
{
  const root = workspace.crates.at(-1);

  if (root === undefined)
  {
    throw new Error('A workspace plan holds no crate.');
  }

  const scriptPath = `${workspace.outputFolderPath}/trial.sh`;
  const bazelCommands = buildBazelCommands(workspace, {
    verb: 'run',
    flags: [`--script_path=${scriptPath}`],
    targetLabels: [`${root.ownTarget.label}.dev`],
  });

  return {
    bazelPackage: root.ownTarget.bazelPackage,
    scriptPath: scriptPath,
    keyPath: `${workspace.outputFolderPath}/preparation-key`,
    bazelCommands: bazelCommands,
  };
};

// The command that tries the functions whose name starts with only, every function for null.
export const buildTrialCommand = (trial: TrialPlan, only: string | null): string[] =>
{
  return only === null ? [trial.scriptPath] : [trial.scriptPath, '--only', only];
};

// Null for a lockfile with a path package, whose content no integrity names.
const listLockedIntegrities = (lockfile: Lockfile): string[][] | null =>
{
  const lockedIntegrities: string[][] = [];

  for (const [name, lockedPackage] of Object.entries(lockfile.packages))
  {
    switch (lockedPackage.source)
    {
      case 'registry':
        lockedIntegrities.push([name, lockedPackage.integrity]);
        break;
      case 'path':
        return null;
    }
  }

  return lockedIntegrities;
};

// One line that names everything Bazel reads for the trial but the contents of the own sources, which the script reads
// through links. Null where no integrity names a part of it, so no preparation is kept. Compared for equality alone.
export const formatPreparationKey = (params: {
  workspace: WorkspacePlan;
  trial: TrialPlan;
  lockfile: Lockfile;
  integrities: Pick<PlatformCheckProvenance, 'toolchainIntegrity' | 'proofKitIntegrity'>;
  ownSourcePaths: string[];
}): string | null =>
{
  const lockedIntegrities = listLockedIntegrities(params.lockfile);

  if (
    lockedIntegrities === null
    || params.integrities.toolchainIntegrity === null
    || params.integrities.proofKitIntegrity === null
  )
  {
    return null;
  }

  return JSON.stringify([
    params.workspace.files.map((file) => [file.relativePath, file.text]),
    params.trial.bazelCommands.sparing,
    params.trial.bazelCommands.plain,
    lockedIntegrities,
    params.integrities.toolchainIntegrity,
    params.integrities.proofKitIntegrity,
    params.ownSourcePaths,
  ]);
};
