import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { InstalledToolchain } from '@rattlebell/proof-system/proof-system';

import type { CommandEvent } from '../command.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { SourcesTexts } from './project-build.ts';
import type { CompilerRun } from './project-run.ts';

import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { assembleContractsDocument } from '@rattlebell/proof-system/contracts-document';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { buildUnansweredRunError } from './project-build.ts';

// What bell does while it asks for a document or builds one.
export const buildContractsActivity = (name: PackageName): CommandEvent =>
{
  return { kind: 'activity', label: `Reading the contracts of ${formatPackageDisplayName(name)}`, progress: null };
};

// Of the root of the run.
export const buildContracts = async (
  params: CompilerRun<InstalledToolchain> & {
    // Absolute; the compiler works in it.
    workFolderPath: string;
    sourcesTexts: SourcesTexts;
  },
): Promise<BellResult<LoadedContracts>> =>
{
  const outcome = await params.proofSystem.loadContracts({
    ...params.run,
    workFolderPath: params.workFolderPath,
    timeoutSeconds: null,
  });

  if (!outcome.success)
  {
    return outcome;
  }

  if (outcome.value.kind !== 'loaded')
  {
    return { success: false, error: buildUnansweredRunError(outcome.value, params.sourcesTexts) };
  }

  const rootCrate = getRootCrate(params.run.project);
  const document = assembleContractsDocument(
    { name: rootCrate.name, version: rootCrate.version, compiler: params.run.toolchain.compiler },
    outcome.value,
  );

  // Gives a built document the type of a served one, whose functions carry findings.
  return { success: true, value: { origin: 'built', document: contractsDocumentSchema.parse(document) } };
};
