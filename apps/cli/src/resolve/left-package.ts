import type { PackageName } from '@rattlebell/contract/names';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import {
  buildInternalCrateName,
  formatPackageDisplayName,
  internalCrateFolderNameSchema,
} from '@rattlebell/contract/names';
import { INTERNAL_CRATES_FOLDER_NAME } from '@rattlebell/proof-system/source-folders';

// What changes for the package around a folder that becomes a package of its own; null for a folder that can be no
// internal crate of that package, so the package loses nothing.
export const formatLeftPackageNotice = (params: {
  outerPackageName: PackageName;
  // Relative to the folder of the outer package, with forward slashes.
  folderPath: string;
  // The one the folder gets.
  packageName: PackageName;
}): string | null =>
{
  const [parentFolderName, folderText, ...deeperNames] = params.folderPath.split('/');
  const folderName = internalCrateFolderNameSchema.safeParse(folderText);

  if (parentFolderName !== INTERNAL_CRATES_FOLDER_NAME || !folderName.success || deeperNames.length > 0)
  {
    return null;
  }

  const outerText = formatPackageDisplayName(params.outerPackageName);
  const leavingText = `${params.folderPath} leaves ${outerText} and is a package of its own from now on.`;

  if (params.packageName === params.outerPackageName)
  {
    return `${leavingText} Both packages bear the name ${outerText}, and no package can depend on one of its own name. For the outer one to use it, first give the new package another name in ${params.folderPath}/${MANIFEST_FILE_NAME}.`;
  }

  const internalName = buildInternalCrateName({
    packageName: params.outerPackageName,
    folderName: folderName.data,
  });

  return `${leavingText} For ${outerText} to use it, add "${params.packageName}": { "path": "${params.folderPath}" } to the dependencies in its ${MANIFEST_FILE_NAME}, and name it ${params.packageName} in its sources, in place of ${internalName}. A publish of ${outerText} also needs a "version" beside that path, a range that takes the version of ${params.packageName}.`;
};
