import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { Range } from '@rattlebell/contract/versions';

// A package as a file of another Rattle tool states it, in the words of no tool. What a key or a rule of one tool means,
// the reader of its files alone knows and states here as a value, so nothing behind a reader asks which tool it was.

export type ForeignTool = 'cargo-rattle' | 'maraca' | 'rattlery' | 'bazel';

// Each text is the one of the file and may be anybody's: no field here is checked beyond its type.
export type ForeignFile = {
  // Relative to the current folder, with forward slashes, such as Rattle.json or ../../MODULE.bazel.
  path: string;
  text: string;
  // The current folder relative to the folder of the file, with forward slashes, such as crates/util; empty where the
  // file stands in the current folder.
  currentFolderPath: string;
};

// The file the import was asked for, then those that stand beside it or above it.
export type ForeignFiles = [ForeignFile, ...ForeignFile[]];

// A folder a file names.
export type ForeignFolder = {
  // The path of the ForeignFile that names it.
  file: string;
  // Relative to the folder of that file, with forward slashes; empty for that folder itself.
  path: string;
};

type ForeignDependencySourcePath = {
  kind: 'path';
  folder: ForeignFolder;
};

// A second crate of the folder of the package.
type ForeignDependencySourceSameFolder = {
  kind: 'same-folder';
};

type ForeignDependencySourceGithub = {
  kind: 'github';
  // The login, as the file writes it.
  owner: string;
  // As the file writes it, such as github.com/acme/bits.
  origin: string;
};

// A place that names no owner on GitHub, such as an archive on another host.
type ForeignDependencySourceOther = {
  kind: 'other';
  origin: string;
};

// The file names the folder of a package of several crates, and this crate stands in another one below it.
type ForeignDependencySourcePackageFolder = {
  kind: 'package-folder';
  // The folder of the package, as the file writes it.
  origin: string;
};

// The file names the dependency alone, as for a registry of the tool.
type ForeignDependencySourceUnnamed = {
  kind: 'unnamed';
};

export type ForeignDependencySource =
  | ForeignDependencySourcePath
  | ForeignDependencySourceSameFolder
  | ForeignDependencySourceGithub
  | ForeignDependencySourceOther
  | ForeignDependencySourcePackageFolder
  | ForeignDependencySourceUnnamed;

export type ForeignDependency = {
  // As the sources of the package name the crate.
  crateName: string;
  // The versions as the file writes them; null where it names none.
  requirement: string | null;
  // The range of the same versions; null where the file names none or bell cannot read what it names.
  range: Range | null;
  source: ForeignDependencySource;
};

// The file names its root file.
type ForeignRootNamed = {
  kind: 'named';
  // Relative to the folder of the package, with forward slashes.
  path: string;
};

// The tool looks for the root file.
type ForeignRootSought = {
  kind: 'sought';
  // Where the tool looks for a crate of this kind, the first place first.
  paths: string[];
};

export type ForeignRoot = ForeignRootNamed | ForeignRootSought;

export type ManifestKey = keyof ProjectManifest;

// A key bell takes no value of.
export type ForeignKey = {
  // The path of the ForeignFile that holds it.
  file: string;
  // With the keys above it, such as toolchain.rattle, or the name of a call, such as rattle_test.
  key: string;
  value: unknown;
  // The key of rattlebell.json that says something close to it, which the user settles; null where none does.
  nearKey: ManifestKey | null;
};

// What bell found and could not read, such as a value of a BUILD.bazel that only Bazel evaluates.
export type ForeignUnreadPart = {
  file: string;
  line: number;
  // The key whose value it is; null for a whole statement.
  key: string | null;
};

// What the user settles about a key of rattlebell.json, in one sentence without its period.
export type ImportDecision = {
  key: ManifestKey;
  text: string;
};

export type ForeignPackage = {
  tool: ForeignTool;
  // As the sources refer to the crate.
  crateName: string;
  version: string | null;
  description: string | null;
  license: string | null;
  repository: string | null;
  readme: string | null;
  keywords: string[];
  root: ForeignRoot;
  // Without the library crates.
  dependencies: ForeignDependency[];
  // The crates of the toolchain the package names, such as std.
  libraryCrateNames: string[];
  // The crates the files hold beside this one, each a package of its own for rattlebell.
  otherCrates: { crateName: string; folder: ForeignFolder; }[];
  foreignKeys: ForeignKey[];
  unreadParts: ForeignUnreadPart[];
  // What the reader itself derived and the user confirms.
  decisions: ImportDecision[];
};

export const refuseForeignManifest = (params: {
  // The path of the ForeignFile.
  file: string;
  // Follows a colon and ends without a period.
  problem: string;
  fix: string;
}): BellResult<never> =>
{
  return {
    success: false,
    error: {
      code: 'invalid-foreign-manifest',
      message: `bell init cannot take a package from ${params.file}: ${params.problem}.`,
      fix: params.fix,
    },
  };
};
