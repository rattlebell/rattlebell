import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { CompilerCommandText } from './host.ts';
import type { OpenedBuildRun } from './project-run.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';

import { buildDependencyProofProject } from '../resolve/proof-project.ts';
import { buildContracts, buildContractsActivity } from './contracts-build.ts';
import { deriveSourcesTexts } from './project-build.ts';
import { openBuildRun } from './project-run.ts';

// What a crate the project has installed offers, built with the pinned toolchain and the locked versions below it.
export const loadInstalledContracts = async (params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  // null for the project itself.
  name: PackageName | null;
}): Promise<BellResult<LoadedContracts>> =>
{
  const opened = await openBuildRun({
    context: params.context,
    commandText: params.commandText,
    target: PROVING_COMPILER_TARGET,
  });

  if (!opened.success)
  {
    return opened;
  }

  const { project, run } = opened.value;
  const name = params.name ?? project.manifest.name;
  // Without programs, since they offer nothing and a fault of one would end the run.
  const crateRun: OpenedBuildRun = {
    ...opened.value,
    run: { ...run, project: buildDependencyProofProject(run.project, { name: name, programs: noPackagePrograms }) },
  };

  return params.context.store.runInProjectWorkFolder({
    projectFolderPath: project.folderPath,
    // No package below a project can bear its name, so each crate has a folder of its own.
    workFolder: { name: `docs/${name}`, holderText: `bell docs ${formatPackageDisplayName(name)}` },
    commandText: params.commandText,
    run: (workFolderPath) =>
    {
      params.context.report(buildContractsActivity(name));

      return buildContracts({
        proofSystem: crateRun.proofSystem,
        run: crateRun.run,
        workFolderPath: workFolderPath,
        sourcesTexts: deriveSourcesTexts(crateRun, params.commandText),
      });
    },
  });
};
