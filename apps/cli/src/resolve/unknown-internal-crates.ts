import type { InternalCrateName, PackageName } from '@rattlebell/contract/names';
import type { ProjectCrates, ProofCrate, RejectedSourceError } from '@rattlebell/proof-system/proof-system';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, splitInternalCrateName } from '@rattlebell/contract/names';
import { findInternalCrateOfPath } from '@rattlebell/proof-system/proof-project';
import {
  CODE_FOLDER_NAME,
  crateRootFileNames,
  INTERNAL_CRATES_FOLDER_NAME,
} from '@rattlebell/proof-system/source-folders';

const findCrateWithInternal = (
  project: ProjectCrates,
  packageName: PackageName,
  name: InternalCrateName,
): ProofCrate | null =>
{
  const packageCrate = project.crates.find((crate) =>
  {
    return crate.name === packageName && crate.internalCrates.found.some((entry) => entry.name === name);
  });

  return packageCrate ?? null;
};

const explainUnknownCrate = (params: {
  error: RejectedSourceError;
  name: InternalCrateName;
  project: ProjectCrates;
}): string =>
{
  const { packageName, folderName } = splitInternalCrateName(params.name);
  const packageText = formatPackageDisplayName(packageName);

  if (packageName !== params.error.crateName)
  {
    return `The crate ${params.name} is internal to ${packageText}: only that package can use it, and any other one uses what the main crate ${packageName} offers.`;
  }

  const packageCrate = findCrateWithInternal(params.project, packageName, params.name);

  if (packageCrate === null)
  {
    return `${packageText} has no internal crate ${params.name}: it would be the folder ${INTERNAL_CRATES_FOLDER_NAME}/${folderName} with ${CODE_FOLDER_NAME}/${
      crateRootFileNames.library[0]
    } and without a ${MANIFEST_FILE_NAME} of its own.`;
  }

  const { place } = params.error;

  if (place !== null && findInternalCrateOfPath(packageCrate, place.path)?.name === params.name)
  {
    return `The sources of ${params.name} name their own crate \`crate\`: its whole name holds in the crates that use it alone.`;
  }

  return `${packageText} has the internal crate ${params.name}, and only a crate whose sources name it can use it: that crate has to name it once, such as in a \`use\`, also where a macro expands to it.`;
};

// Why each internal crate the errors miss is not in reach, each reason once. It holds for a package nobody here can
// mend too, so it says what is so and leaves what to do to the fix.
export const explainUnknownInternalCrates = (errors: RejectedSourceError[], project: ProjectCrates): string[] =>
{
  const explanations = errors.flatMap((error) =>
  {
    return error.unknownInternalCrateName === null ? [] : [explainUnknownCrate({
      error: error,
      name: error.unknownInternalCrateName,
      project: project,
    })];
  });

  return [...new Set(explanations)];
};
