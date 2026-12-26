import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { VerifiedBuildCommandText } from '../toolchain/host.ts';
import type { ProjectCrate } from './build-plan.ts';

import { findFreeCrateName } from '@rattlebell/contract/names';

import { compilerCommands } from '../toolchain/host.ts';
import { orderProjectCrates } from './build-plan.ts';

// The module name the Rattle tree declares in its MODULE.bazel.
const RATTLE_MODULE_NAME = 'rattle';
const RATTLE_RULES_LABEL = '@rattle//bazel:rules.bzl';
const RATTLE_STD_LABEL = '@rattle//library/std';

const formatGeneratedFileHeader = (commandText: VerifiedBuildCommandText): string =>
{
  return `# Written by ${commandText}, which writes it anew on each run.`;
};

// No crate name holds a hyphen, so no crate of the project shares the folder.
const PROVER_STAND_IN_FOLDER_NAME = 'prover-stand-in';
// The repository of the prover @antt_src//:antt, the only way the Rust toolchain enters the build.
const PROVER_REPOSITORY_NAME = 'rattle++antt_src+antt_src';

// The rule of Rattle that builds the crate: rattle_library or rattle_binary.
export type WorkspaceCrateKind = 'library' | 'program';

export type WorkspaceTarget = {
  // Its folder in the workspace, such as name.
  bazelPackage: string;
  // Such as //name:name.
  label: string;
};

export type WorkspaceCrate = {
  name: PackageName;
  version: Version;
  kind: WorkspaceCrateKind;
  // The crates of the project it depends on directly; the library crates of Rattle stand in no plan.
  dependencyNames: PackageName[];
  // What the crates above it build on.
  ownTarget: WorkspaceTarget;
  // The program whose verdict decides the crate: its own target for a program, a generated program that links it for a
  // library.
  verdictTarget: WorkspaceTarget;
};

type WorkspaceFile = {
  // Relative to the workspace folder, with forward slashes.
  relativePath: string;
  text: string;
};

// What a Rattle tree carries of the downloads of Bazel; a null path means it carries the lockfile alone.
export type TreeDownloads = {
  moduleLockfileText: string;
  repositoryCachePath: string | null;
};

export type CrateSourceCopy = {
  packageFolderPath: string;
  workspaceCrateFolderPath: string;
};

// A command of Bazel in two forms.
export type BazelCommands = {
  // Spares the downloads no verified build needs; a fault in what it spares them with leaves something open.
  sparing: string[];
  plain: string[];
};

// The flags in which the two forms of a command differ.
type DownloadFlags = {
  sparingFlags: string[];
  plainFlags: string[];
};

export type WorkspacePlan = {
  workspaceFolderPath: string;
  // Holds the workspace and the other files Bazel writes for the command; a container mounts it writable.
  outputFolderPath: string;
  files: WorkspaceFile[];
  dependencySourceCopies: CrateSourceCopy[];
  // Of the root project.
  rootSourceCopy: CrateSourceCopy;
  // Every crate of the project, each after the crates it depends on, the root last.
  crates: WorkspaceCrate[];
  // The own target of the root project.
  rootTarget: WorkspaceTarget;
  // The flags of every build in the workspace.
  buildFlags: string[];
  downloadFlags: DownloadFlags;
};

// The folder of the srcs, which holds the root file of a crate.
const ROOT_SOURCE_FOLDER_NAME = 'src';

type CrateSourceFolder = {
  folderName: string;
  extensions: string[];
};

// What the rules of Rattle read of a crate: its srcs, its specs and lemmas, and its proofs.
const crateSourceFolders: CrateSourceFolder[] = [
  { folderName: ROOT_SOURCE_FOLDER_NAME, extensions: ['.rt', '.rs'] },
  { folderName: 'specs', extensions: ['.antt'] },
  { folderName: 'lemmas', extensions: ['.antt'] },
  { folderName: 'proofs', extensions: ['.antt'] },
];

// The source folder a path relative to the folder of the package lies in, with forward slashes; null for any other.
const findCrateSourceFolder = (relativePath: string): CrateSourceFolder | null =>
{
  const segments = relativePath.split('/');
  const hasPlainSegments = segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');

  if (!hasPlainSegments)
  {
    return null;
  }

  return crateSourceFolders.find((candidate) => candidate.folderName === segments[0]) ?? null;
};

// Only a file the rules read enters the workspace, so no build file a package carries runs.
export const isCrateSourcePath = (relativePath: string): boolean =>
{
  const sourceFolder = findCrateSourceFolder(relativePath);

  if (sourceFolder === null || !relativePath.includes('/'))
  {
    return false;
  }

  return sourceFolder.extensions.some((extension) => relativePath.endsWith(extension));
};

// Whether a folder of the package can hold a file isCrateSourcePath admits, so a walk descends into no other folder.
export const isCrateSourceFolderPath = (relativeFolderPath: string): boolean =>
{
  return findCrateSourceFolder(relativeFolderPath) !== null;
};

const crateKindRuleNames = {
  library: 'rattle_library',
  program: 'rattle_binary',
} as const satisfies Record<WorkspaceCrateKind, string>;

// The default roots of rattle_binary; every other root builds a library, as with rattle_library.
const PROGRAM_ROOT_FILE_NAMES = ['main.rt', 'main.rs'];

const getCrateKind = (rootPath: string): WorkspaceCrateKind =>
{
  const rootFileName = rootPath.slice(rootPath.lastIndexOf('/') + 1);

  return PROGRAM_ROOT_FILE_NAMES.includes(rootFileName) ? 'program' : 'library';
};

// Each crate has a folder of its name in the workspace.
const buildOwnTarget = (crateName: PackageName): WorkspaceTarget =>
{
  return { bazelPackage: crateName, label: `//${crateName}:${crateName}` };
};

// The crate name of every generated verdict program, and the first folder of each one's Bazel package. No crate of the
// project may bear it: such a crate would share its folder in the workspace, and its name inside the program.
const VERDICT_TOKEN_BASE = 'verdict';

const buildVerdictTarget = (params: {
  verdictToken: string;
  crateName: PackageName;
  kind: WorkspaceCrateKind;
}): WorkspaceTarget =>
{
  switch (params.kind)
  {
    case 'library':
    {
      const bazelPackage = `${params.verdictToken}/${params.crateName}`;

      return { bazelPackage: bazelPackage, label: `//${bazelPackage}:${params.verdictToken}` };
    }
    case 'program':
      return buildOwnTarget(params.crateName);
  }
};

// The root of a verdict program, the only source its package carries.
const VERDICT_ROOT_RELATIVE_PATH = 'src/main.rt';

// It states no goal of its own, so its verdict fails only for what the library it links leaves open.
const VERDICT_ROOT_SOURCE = 'fn main() {}\n';

const isControlCharacter = (character: string): boolean =>
{
  const codePoint = character.codePointAt(0);

  return codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f);
};

// Bazel's LabelValidator.validateTargetName admits every other character; the segment rules it adds hold through
// isCrateSourcePath.
const LABEL_REFUSED_CHARACTERS = [':', '\\'];

const findLabelRefusedCharacter = (targetName: string): string | null =>
{
  const character = [...targetName].find((candidate) =>
  {
    return isControlCharacter(candidate) || LABEL_REFUSED_CHARACTERS.includes(candidate);
  });

  return character ?? null;
};

const describeCharacter = (character: string): string =>
{
  if (isControlCharacter(character))
  {
    const codePoint = character.codePointAt(0) ?? 0;

    return `the control character U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
  }

  return `the character ${character}`;
};

// A Starlark string literal in double quotes; the caller has refused every control character.
const formatStarlarkString = (text: string): string =>
{
  return `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
};

const findTreePathError = (rattleTreePath: string, commandText: VerifiedBuildCommandText): BellError | null =>
{
  const character = [...rattleTreePath].find(isControlCharacter);

  if (character === undefined)
  {
    return null;
  }

  const quotedPath = JSON.stringify(rattleTreePath);
  const characterText = describeCharacter(character);

  return {
    code: 'check-path-unsupported',
    message:
      `The path of the Rattle tree ${quotedPath} holds ${characterText}, which the MODULE.bazel of ${commandText} cannot name.`,
    fix:
      `Use a Rattle tree whose path holds no control character: set RATTLE_HOME to such a checkout, or RATTLEBELL_HOME to such a folder for the proof kit of the store, then run \`${commandText}\` again.`,
  };
};

const findCrateRootFault = (rootPath: string): string | null =>
{
  if (!isCrateSourcePath(rootPath) || !rootPath.startsWith(`${ROOT_SOURCE_FOLDER_NAME}/`))
  {
    return `is no .rt or .rs file under ${ROOT_SOURCE_FOLDER_NAME}/, the only root a verified build copies into its workspace`;
  }

  const character = findLabelRefusedCharacter(rootPath);

  if (character === null)
  {
    return null;
  }

  return `holds ${describeCharacter(character)}, which a Bazel label refuses`;
};

const findCrateRootError = (params: {
  crate: ProjectCrate;
  rootName: PackageName;
  commandText: VerifiedBuildCommandText;
}): BellError | null =>
{
  const fault = findCrateRootFault(params.crate.manifest.root);

  if (fault === null)
  {
    return null;
  }

  const rootFileRule =
    `a .rt or .rs file under ${ROOT_SOURCE_FOLDER_NAME}/ whose path holds no control character, :, \\ or =`;
  const fix = params.crate.name === params.rootName
    ? `Set root in the rattlebell.json of the project to ${rootFileRule}, renaming the file to match, then run \`${params.commandText}\` again.`
    : `Ask the owner of ${params.crate.name} for a version whose root is ${rootFileRule}, or remove the dependency on ${params.crate.name}; then run \`bell install\` and \`${params.commandText}\` again.`;

  return {
    code: 'check-path-unsupported',
    message: `The root file ${JSON.stringify(params.crate.manifest.root)} of the crate ${params.crate.name} ${fault}.`,
    fix: fix,
  };
};

const formatModuleFile = (rattleTreePath: string, commandText: VerifiedBuildCommandText): string =>
{
  return `${formatGeneratedFileHeader(commandText)}

bazel_dep(name = ${formatStarlarkString(RATTLE_MODULE_NAME)})
local_path_override(
    module_name = ${formatStarlarkString(RATTLE_MODULE_NAME)},
    path = ${formatStarlarkString(rattleTreePath)},
)
`;
};

const formatBuildFile = (params: {
  kind: WorkspaceCrateKind;
  name: string;
  // The root file, relative to the folder of the build file.
  rootPath: string;
  // Beside std, which every crate depends on.
  dependencyLabels: string[];
  commandText: VerifiedBuildCommandText;
}): string =>
{
  const ruleName = crateKindRuleNames[params.kind];
  const dependencyLabels = [RATTLE_STD_LABEL, ...params.dependencyLabels];

  return `${formatGeneratedFileHeader(params.commandText)}

load(${formatStarlarkString(RATTLE_RULES_LABEL)}, ${formatStarlarkString(ruleName)})

${ruleName}(
    name = ${formatStarlarkString(params.name)},
    root = ${formatStarlarkString(params.rootPath)},
    deps = [${dependencyLabels.map(formatStarlarkString).join(', ')}],
)
`;
};

const findPlanPathError = (params: {
  crates: ProjectCrate[];
  rootName: PackageName;
  rattleTreePath: string;
  commandText: VerifiedBuildCommandText;
}): BellError | null =>
{
  const treePathError = findTreePathError(params.rattleTreePath, params.commandText);

  if (treePathError !== null)
  {
    return treePathError;
  }

  for (const crate of params.crates)
  {
    const rootError = findCrateRootError({
      crate: crate,
      rootName: params.rootName,
      commandText: params.commandText,
    });

    if (rootError !== null)
    {
      return rootError;
    }
  }

  return null;
};

// A repository rule of Rattle reads X86_MODEL; --repo_env sets it whatever the environment of bell holds.
const buildX86ModelFlags = (x86ModelPath: string | null): string[] =>
{
  if (x86ModelPath === null)
  {
    return [];
  }

  return [`--repo_env=X86_MODEL=${x86ModelPath}`];
};

const buildModuleLockfileFiles = (treeDownloads: TreeDownloads | null): WorkspaceFile[] =>
{
  if (treeDownloads === null)
  {
    return [];
  }

  return [{ relativePath: 'MODULE.bazel.lock', text: treeDownloads.moduleLockfileText }];
};

// Its target fails when a step runs it, so nothing passes for proved by it.
const formatProverStandInBuildFile = (commandText: VerifiedBuildCommandText): string =>
{
  return `${formatGeneratedFileHeader(commandText)}

genrule(
    name = "antt",
    outs = ["antt.sh"],
    cmd = "echo '${commandText} spared the download of the prover, which a step of this build needs.' >&2; exit 1",
    executable = True,
    visibility = ["//visibility:public"],
)
`;
};

const buildProverStandInFiles = (commandText: VerifiedBuildCommandText): WorkspaceFile[] =>
{
  return [
    { relativePath: `${PROVER_STAND_IN_FOLDER_NAME}/REPO.bazel`, text: '' },
    { relativePath: `${PROVER_STAND_IN_FOLDER_NAME}/BUILD.bazel`, text: formatProverStandInBuildFile(commandText) },
  ];
};

// The crates whose verdict target is a generated program and not their own target.
export const listLibraryCrates = (crates: WorkspaceCrate[]): WorkspaceCrate[] =>
{
  return crates.filter((crate) => crate.kind === 'library');
};

const buildOfflineFlags = (repositoryCachePath: string | null): string[] =>
{
  if (repositoryCachePath === null)
  {
    return [];
  }

  return [
    '--lockfile_mode=error',
    `--repository_cache=${repositoryCachePath}`,
    '--repository_disable_download',
    // Without the empty value Bazel crashes with the code 37 on a read-only kit.
    '--repo_contents_cache=',
  ];
};

export const planWorkspace = (params: {
  commandText: VerifiedBuildCommandText;
  lockfile: Lockfile;
  rootManifest: Manifest;
  // The manifest of each crate of the lockfile, by crate name.
  crateManifests: Record<PackageName, Manifest>;
  projectFolderPath: string;
  rattleTreePath: string;
  // The folder Bazel takes as X86_MODEL, null for a Rattle tree whose module finds the model of x86 by itself.
  x86ModelPath: string | null;
  // The text of the .bazelversion of the Rattle tree.
  bazelVersionText: string;
  // Null for a Rattle tree without a lockfile.
  treeDownloads: TreeDownloads | null;
}): BellResult<WorkspacePlan> =>
{
  const order = orderProjectCrates({
    lockfile: params.lockfile,
    rootManifest: params.rootManifest,
    crateManifests: params.crateManifests,
    projectFolderPath: params.projectFolderPath,
    commandText: params.commandText,
  });

  if (!order.success)
  {
    return order;
  }

  const pathError = findPlanPathError({
    crates: order.value,
    rootName: params.rootManifest.name,
    rattleTreePath: params.rattleTreePath,
    commandText: params.commandText,
  });

  if (pathError !== null)
  {
    return { success: false, error: pathError };
  }

  const outputFolderPath = `${params.projectFolderPath}/${compilerCommands[params.commandText].outputFolderPath}`;
  const workspaceFolderPath = `${outputFolderPath}/workspace`;

  const verdictToken = findFreeCrateName(VERDICT_TOKEN_BASE, new Set(order.value.map((crate) => crate.name)));

  const plannedCrates = order.value.map((crate) =>
  {
    const kind = getCrateKind(crate.manifest.root);

    const workspaceCrate: WorkspaceCrate = {
      name: crate.name,
      version: crate.manifest.version,
      kind: kind,
      dependencyNames: crate.dependencyNames,
      ownTarget: buildOwnTarget(crate.name),
      verdictTarget: buildVerdictTarget({ verdictToken: verdictToken, crateName: crate.name, kind: kind }),
    };

    return { projectCrate: crate, workspaceCrate: workspaceCrate };
  });

  const crates = plannedCrates.map((plannedCrate) => plannedCrate.workspaceCrate);

  const crateBuildFiles = plannedCrates.map((plannedCrate): WorkspaceFile =>
  {
    return {
      relativePath: `${plannedCrate.workspaceCrate.ownTarget.bazelPackage}/BUILD.bazel`,
      text: formatBuildFile({
        kind: plannedCrate.workspaceCrate.kind,
        name: plannedCrate.workspaceCrate.name,
        rootPath: plannedCrate.projectCrate.manifest.root,
        dependencyLabels: plannedCrate.workspaceCrate.dependencyNames.map((name) => buildOwnTarget(name).label),
        commandText: params.commandText,
      }),
    };
  });

  const verdictFiles = listLibraryCrates(crates).flatMap((crate): WorkspaceFile[] =>
  {
    return [
      {
        relativePath: `${crate.verdictTarget.bazelPackage}/BUILD.bazel`,
        text: formatBuildFile({
          kind: 'program',
          name: verdictToken,
          rootPath: VERDICT_ROOT_RELATIVE_PATH,
          dependencyLabels: [crate.ownTarget.label],
          commandText: params.commandText,
        }),
      },
      {
        relativePath: `${crate.verdictTarget.bazelPackage}/${VERDICT_ROOT_RELATIVE_PATH}`,
        text: VERDICT_ROOT_SOURCE,
      },
    ];
  });

  const files: WorkspaceFile[] = [
    { relativePath: 'MODULE.bazel', text: formatModuleFile(params.rattleTreePath, params.commandText) },
    { relativePath: '.bazelversion', text: params.bazelVersionText },
    ...buildModuleLockfileFiles(params.treeDownloads),
    ...buildProverStandInFiles(params.commandText),
    ...crateBuildFiles,
    ...verdictFiles,
  ];

  const rootTarget = buildOwnTarget(params.rootManifest.name);
  const rootSourceCopy: CrateSourceCopy = {
    packageFolderPath: params.projectFolderPath,
    workspaceCrateFolderPath: `${workspaceFolderPath}/${rootTarget.bazelPackage}`,
  };
  const dependencySourceCopies = plannedCrates
    .filter((plannedCrate) => plannedCrate.projectCrate.name !== params.rootManifest.name)
    .map((plannedCrate): CrateSourceCopy =>
    {
      return {
        packageFolderPath: plannedCrate.projectCrate.folderPath,
        workspaceCrateFolderPath: `${workspaceFolderPath}/${plannedCrate.workspaceCrate.ownTarget.bazelPackage}`,
      };
    });

  const buildFlags = [
    '--define=checked=take',
    ...buildX86ModelFlags(params.x86ModelPath),
    '--sandbox_default_allow_network=false',
    '--incompatible_strict_action_env',
    '--color=no',
    '--curses=no',
  ];

  const downloadFlags: DownloadFlags = {
    sparingFlags: [
      `--override_repository=${PROVER_REPOSITORY_NAME}=${workspaceFolderPath}/${PROVER_STAND_IN_FOLDER_NAME}`,
      ...buildOfflineFlags(params.treeDownloads?.repositoryCachePath ?? null),
    ],
    // Bazel then neither reads nor writes the lockfile in the workspace, so a damaged one does no harm.
    plainFlags: ['--lockfile_mode=off'],
  };

  return {
    success: true,
    value: {
      workspaceFolderPath: workspaceFolderPath,
      outputFolderPath: outputFolderPath,
      files: files,
      dependencySourceCopies: dependencySourceCopies,
      rootSourceCopy: rootSourceCopy,
      crates: crates,
      rootTarget: rootTarget,
      buildFlags: buildFlags,
      downloadFlags: downloadFlags,
    },
  };
};

// The two forms of a command of Bazel on targets of the workspace, both run in the workspace folder.
export const buildBazelCommands = (
  workspace: WorkspacePlan,
  own: { verb: 'build' | 'run'; flags: string[]; targetLabels: string[]; },
): BazelCommands =>
{
  const buildCommand = (downloadFlags: string[]): string[] =>
  {
    return ['bazel', own.verb, ...own.flags, ...workspace.buildFlags, ...downloadFlags, '--', ...own.targetLabels];
  };

  return {
    sparing: buildCommand(workspace.downloadFlags.sparingFlags),
    plain: buildCommand(workspace.downloadFlags.plainFlags),
  };
};
