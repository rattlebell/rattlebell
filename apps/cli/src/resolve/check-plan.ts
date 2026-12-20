import type { BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

// The rule of Rattle that builds the crate: rattle_library or rattle_binary.
export type CheckCrateKind = 'library' | 'program';

export type CheckCrate = {
  name: PackageName;
  version: Version;
  kind: CheckCrateKind;
  // The crates of the project it depends on directly; the library crates of Rattle stand in no plan.
  dependencyNames: PackageName[];
  // The Bazel label of its target, such as //name:name.
  label: string;
};

export type CheckWorkspaceFile = {
  // Relative to the workspace folder, with forward slashes.
  relativePath: string;
  text: string;
};

export type CheckSourceCopy = {
  packageFolderPath: string;
  workspaceCrateFolderPath: string;
};

export type CheckPlan = {
  workspaceFolderPath: string;
  buildEventsPath: string;
  files: CheckWorkspaceFile[];
  sourceCopies: CheckSourceCopy[];
  // Run in the workspace folder.
  bazelCommand: string[];
  // Every crate of the project, each after the crates it depends on, the root last.
  crates: CheckCrate[];
};

// What the rules of Rattle read of a crate: its srcs, its specs and lemmas, and its proofs.
const crateSourceFolders: { folderName: string; extensions: string[]; }[] = [
  { folderName: 'src', extensions: ['.rt', '.rs'] },
  { folderName: 'specs', extensions: ['.antt'] },
  { folderName: 'lemmas', extensions: ['.antt'] },
  { folderName: 'proofs', extensions: ['.antt'] },
];

// Only a file the rules read enters the workspace, so no build file a package carries runs. The path is relative to
// the folder of the package, with forward slashes.
export const isCrateSourcePath = (relativePath: string): boolean =>
{
  const segments = relativePath.split('/');
  const hasPlainSegments = segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');

  if (segments.length < 2 || !hasPlainSegments)
  {
    return false;
  }

  const sourceFolder = crateSourceFolders.find((candidate) => candidate.folderName === segments[0]);

  if (sourceFolder === undefined)
  {
    return false;
  }

  return sourceFolder.extensions.some((extension) => relativePath.endsWith(extension));
};

export const planCheck = (params: {
  lockfile: Lockfile;
  rootManifest: Manifest;
  // The manifest of each crate of the lockfile, by crate name.
  crateManifests: Record<PackageName, Manifest>;
  projectFolderPath: string;
  rattleTreePath: string;
  // The text of the .bazelversion of the Rattle tree.
  bazelVersionText: string;
}): BellResult<CheckPlan> =>
{
  throw new Error(`planCheck is not built yet, so it plans no check of ${params.projectFolderPath}.`);
};
