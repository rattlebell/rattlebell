import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { ArchiveIntegrities } from '@rattlebell/contract/platform-checks';

import type { BazelCommands, WorkspacePlan } from './workspace-plan.ts';

import { buildBazelCommands } from './workspace-plan.ts';

export type TrialPlan = {
  // The folder of the root crate in the workspace, from which Rattle prints its paths.
  bazelPackage: string;
  // Starts the trial without Bazel.
  scriptPath: string;
  // Build what the trial needs and write the script.
  bazelCommands: BazelCommands;
};

// The trial of the root project, the target the rules of Rattle declare beside each crate as <crate>.dev.
export const planTrial = (workspace: WorkspacePlan): TrialPlan =>
{
  const scriptPath = `${workspace.outputFolderPath}/trial.sh`;
  const bazelCommands = buildBazelCommands(workspace, {
    verb: 'run',
    flags: [`--script_path=${scriptPath}`],
    targetLabels: [`${workspace.rootTarget.label}.dev`],
  });

  return {
    bazelPackage: workspace.rootTarget.bazelPackage,
    scriptPath: scriptPath,
    bazelCommands: bazelCommands,
  };
};

// In the folder of rattlebell of the user, beside the store. A record lies there and not in the project, so that no
// project brings a record of its own and with it a script bell would start.
export const PREPARATIONS_FOLDER_NAME = 'prove-preparations';

// What bell keeps of a preparation: the key and the digest of the script Bazel wrote for it. The script lies in the
// project, so it is started again only while its bytes are the ones recorded here. Compared for equality alone.
export const formatPreparationRecord = (key: string, scriptSha256Hex: string): string =>
{
  return JSON.stringify([scriptSha256Hex, key]);
};

// The arguments of the script that try the functions whose name starts with only, every function for null.
export const buildTrialArguments = (only: string | null): string[] =>
{
  return only === null ? [] : ['--only', only];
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
  integrities: ArchiveIntegrities;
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
