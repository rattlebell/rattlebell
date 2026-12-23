import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { ProjectCrate } from './build-plan.ts';

import { findFreeCrateName } from '@rattlebell/contract/names';

import { orderProjectCrates } from './build-plan.ts';

// Relative to the folder of the project.
const CHECK_WORKSPACE_FOLDER_PATH = '.rattlebell/check/workspace';
const CHECK_BUILD_EVENTS_PATH = '.rattlebell/check/build-events.json';
// Bazel compresses the profile when its path ends in .gz.
const CHECK_PROFILE_PATH = '.rattlebell/check/bazel-profile.json';

const CHECK_COMMAND_TEXT = 'bell check';

// The module name the Rattle tree declares in its MODULE.bazel.
const RATTLE_MODULE_NAME = 'rattle';
const RATTLE_RULES_LABEL = '@rattle//bazel:rules.bzl';
const RATTLE_STD_LABEL = '@rattle//library/std';

// The lockfile Bazel reads at the root of a module.
export const MODULE_LOCKFILE_NAME = 'MODULE.bazel.lock';

const GENERATED_FILE_HEADER = '# Written by bell check, which writes it anew on each run.';

// No crate name holds a hyphen, so no crate of the project shares the folder.
const PROVER_STAND_IN_FOLDER_NAME = 'prover-stand-in';
// The repository of the prover @antt_src//:antt, the only way the Rust toolchain enters the build.
const PROVER_REPOSITORY_NAME = 'rattle++antt_src+antt_src';

type TreeDownloadsOffline = {
  kind: 'offline';
  moduleLockfileText: string;
  repositoryCachePath: string;
};

type TreeDownloadsLocked = {
  kind: 'locked';
  moduleLockfileText: string;
};

type TreeDownloadsNone = {
  kind: 'none';
};

// What a Rattle tree carries of the downloads of Bazel: all of them, the lockfile that spares those of the module
// files, or nothing.
export type TreeDownloads = TreeDownloadsOffline | TreeDownloadsLocked | TreeDownloadsNone;

// The rule of Rattle that builds the crate: rattle_library or rattle_binary.
export type CheckCrateKind = 'library' | 'program';

export type CheckTarget = {
  // Its folder in the workspace, such as name.
  bazelPackage: string;
  // Such as //name:name.
  label: string;
};

export type CheckCrate = {
  name: PackageName;
  version: Version;
  kind: CheckCrateKind;
  // The crates of the project it depends on directly; the library crates of Rattle stand in no plan.
  dependencyNames: PackageName[];
  // What the crates above it build on.
  ownTarget: CheckTarget;
  // The program whose verdict decides the crate: its own target for a program, a generated program that links it for a
  // library.
  verdictTarget: CheckTarget;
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

export type CheckBazelCommands = {
  // Spares the downloads no check needs; a fault in what it spares them with leaves a crate open.
  sparing: string[];
  plain: string[];
};

export type CheckPlan = {
  workspaceFolderPath: string;
  buildEventsPath: string;
  profilePath: string;
  files: CheckWorkspaceFile[];
  sourceCopies: CheckSourceCopy[];
  // Run in the workspace folder.
  bazelCommands: CheckBazelCommands;
  // Every crate of the project, each after the crates it depends on, the root last.
  crates: CheckCrate[];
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
} as const satisfies Record<CheckCrateKind, string>;

// The default roots of rattle_binary; every other root builds a library, as with rattle_library.
const PROGRAM_ROOT_FILE_NAMES = ['main.rt', 'main.rs'];

const getCrateKind = (rootPath: string): CheckCrateKind =>
{
  const rootFileName = rootPath.slice(rootPath.lastIndexOf('/') + 1);

  return PROGRAM_ROOT_FILE_NAMES.includes(rootFileName) ? 'program' : 'library';
};

// Each crate has a folder of its name in the workspace.
const buildOwnTarget = (crateName: PackageName): CheckTarget =>
{
  return { bazelPackage: crateName, label: `//${crateName}:${crateName}` };
};

// The crate name of every generated verdict program, and the first folder of each one's Bazel package. No crate of the
// project may bear it: such a crate would share its folder in the workspace, and its name inside the program.
const VERDICT_TOKEN_BASE = 'verdict';

const buildVerdictTarget = (params: {
  verdictToken: string;
  crateName: PackageName;
  kind: CheckCrateKind;
}): CheckTarget =>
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

const findTreePathError = (rattleTreePath: string): BellError | null =>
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
      `The path of the Rattle tree ${quotedPath} holds ${characterText}, which the MODULE.bazel of the check cannot name.`,
    fix:
      `Use a Rattle tree whose path holds no control character: set RATTLE_HOME to such a checkout, or RATTLEBELL_HOME to such a folder for the proof kit of the store, then run \`${CHECK_COMMAND_TEXT}\` again.`,
  };
};

const findCrateRootFault = (rootPath: string): string | null =>
{
  if (!isCrateSourcePath(rootPath) || !rootPath.startsWith(`${ROOT_SOURCE_FOLDER_NAME}/`))
  {
    return `is no .rt or .rs file under ${ROOT_SOURCE_FOLDER_NAME}/, the only root the check copies into its workspace`;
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
}): BellError | null =>
{
  const fault = findCrateRootFault(params.crate.manifest.root);

  if (fault === null)
  {
    return null;
  }

  const rootFileRule =
    `a .rt or .rs file under ${ROOT_SOURCE_FOLDER_NAME}/ whose path holds no control character, : or \\`;
  const fix = params.crate.name === params.rootName
    ? `Set root in the rattlebell.json of the project to ${rootFileRule}, renaming the file to match, then run \`${CHECK_COMMAND_TEXT}\` again.`
    : `Ask the owner of ${params.crate.name} for a version whose root is ${rootFileRule}, or remove the dependency on ${params.crate.name}; then run \`bell install\` and \`${CHECK_COMMAND_TEXT}\` again.`;

  return {
    code: 'check-path-unsupported',
    message: `The root file ${JSON.stringify(params.crate.manifest.root)} of the crate ${params.crate.name} ${fault}.`,
    fix: fix,
  };
};

const formatModuleFile = (rattleTreePath: string): string =>
{
  return `${GENERATED_FILE_HEADER}

bazel_dep(name = ${formatStarlarkString(RATTLE_MODULE_NAME)})
local_path_override(
    module_name = ${formatStarlarkString(RATTLE_MODULE_NAME)},
    path = ${formatStarlarkString(rattleTreePath)},
)
`;
};

const formatBuildFile = (params: {
  kind: CheckCrateKind;
  name: string;
  // The root file, relative to the folder of the build file.
  rootPath: string;
  // Beside std, which every crate depends on.
  dependencyLabels: string[];
}): string =>
{
  const ruleName = crateKindRuleNames[params.kind];
  const dependencyLabels = [RATTLE_STD_LABEL, ...params.dependencyLabels];

  return `${GENERATED_FILE_HEADER}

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
}): BellError | null =>
{
  const treePathError = findTreePathError(params.rattleTreePath);

  if (treePathError !== null)
  {
    return treePathError;
  }

  for (const crate of params.crates)
  {
    const rootError = findCrateRootError({ crate: crate, rootName: params.rootName });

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

const buildModuleLockfileFiles = (treeDownloads: TreeDownloads): CheckWorkspaceFile[] =>
{
  switch (treeDownloads.kind)
  {
    case 'offline':
    case 'locked':
      return [{ relativePath: MODULE_LOCKFILE_NAME, text: treeDownloads.moduleLockfileText }];
    case 'none':
      return [];
  }
};

// Its target fails when a step runs it, so nothing passes for proved by it.
const PROVER_STAND_IN_BUILD_FILE_TEXT = `${GENERATED_FILE_HEADER}

genrule(
    name = "antt",
    outs = ["antt.sh"],
    cmd = "echo 'bell check spared the download of the prover, which a step of this build needs.' >&2; exit 1",
    executable = True,
    visibility = ["//visibility:public"],
)
`;

const proverStandInFiles: CheckWorkspaceFile[] = [
  { relativePath: `${PROVER_STAND_IN_FOLDER_NAME}/REPO.bazel`, text: '' },
  { relativePath: `${PROVER_STAND_IN_FOLDER_NAME}/BUILD.bazel`, text: PROVER_STAND_IN_BUILD_FILE_TEXT },
];

const buildOfflineFlags = (treeDownloads: TreeDownloads): string[] =>
{
  switch (treeDownloads.kind)
  {
    case 'offline':
      return [
        '--lockfile_mode=error',
        `--repository_cache=${treeDownloads.repositoryCachePath}`,
        '--repository_disable_download',
        // Without the empty value Bazel crashes with the code 37 on a read-only kit.
        '--repo_contents_cache=',
      ];
    case 'locked':
    case 'none':
      return [];
  }
};

const buildBazelCommand = (params: {
  x86ModelPath: string | null;
  buildEventsPath: string;
  profilePath: string;
  downloadFlags: string[];
  targetLabels: string[];
}): string[] =>
{
  return [
    'bazel',
    'build',
    '--keep_going',
    '--define=checked=take',
    ...buildX86ModelFlags(params.x86ModelPath),
    '--sandbox_default_allow_network=false',
    '--incompatible_strict_action_env',
    `--build_event_json_file=${params.buildEventsPath}`,
    `--profile=${params.profilePath}`,
    '--color=no',
    '--curses=no',
    ...params.downloadFlags,
    '--',
    ...params.targetLabels,
  ];
};

export const planCheck = (params: {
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
  treeDownloads: TreeDownloads;
}): BellResult<CheckPlan> =>
{
  const order = orderProjectCrates({
    lockfile: params.lockfile,
    rootManifest: params.rootManifest,
    crateManifests: params.crateManifests,
    projectFolderPath: params.projectFolderPath,
    commandText: CHECK_COMMAND_TEXT,
  });

  if (!order.success)
  {
    return order;
  }

  const pathError = findPlanPathError({
    crates: order.value,
    rootName: params.rootManifest.name,
    rattleTreePath: params.rattleTreePath,
  });

  if (pathError !== null)
  {
    return { success: false, error: pathError };
  }

  const workspaceFolderPath = `${params.projectFolderPath}/${CHECK_WORKSPACE_FOLDER_PATH}`;
  const buildEventsPath = `${params.projectFolderPath}/${CHECK_BUILD_EVENTS_PATH}`;
  const profilePath = `${params.projectFolderPath}/${CHECK_PROFILE_PATH}`;

  const verdictToken = findFreeCrateName(VERDICT_TOKEN_BASE, new Set(order.value.map((crate) => crate.name)));

  const plannedCrates = order.value.map((crate) =>
  {
    const kind = getCrateKind(crate.manifest.root);

    const checkCrate: CheckCrate = {
      name: crate.name,
      version: crate.manifest.version,
      kind: kind,
      dependencyNames: crate.dependencyNames,
      ownTarget: buildOwnTarget(crate.name),
      verdictTarget: buildVerdictTarget({ verdictToken: verdictToken, crateName: crate.name, kind: kind }),
    };

    return { projectCrate: crate, checkCrate: checkCrate };
  });

  const crates = plannedCrates.map((plannedCrate) => plannedCrate.checkCrate);

  const crateBuildFiles = plannedCrates.map((plannedCrate): CheckWorkspaceFile =>
  {
    return {
      relativePath: `${plannedCrate.checkCrate.ownTarget.bazelPackage}/BUILD.bazel`,
      text: formatBuildFile({
        kind: plannedCrate.checkCrate.kind,
        name: plannedCrate.checkCrate.name,
        rootPath: plannedCrate.projectCrate.manifest.root,
        dependencyLabels: plannedCrate.checkCrate.dependencyNames.map((name) => buildOwnTarget(name).label),
      }),
    };
  });

  const libraryCrates = crates.filter((crate) => crate.kind === 'library');

  const verdictFiles = libraryCrates.flatMap((crate): CheckWorkspaceFile[] =>
  {
    return [
      {
        relativePath: `${crate.verdictTarget.bazelPackage}/BUILD.bazel`,
        text: formatBuildFile({
          kind: 'program',
          name: verdictToken,
          rootPath: VERDICT_ROOT_RELATIVE_PATH,
          dependencyLabels: [crate.ownTarget.label],
        }),
      },
      {
        relativePath: `${crate.verdictTarget.bazelPackage}/${VERDICT_ROOT_RELATIVE_PATH}`,
        text: VERDICT_ROOT_SOURCE,
      },
    ];
  });

  const files: CheckWorkspaceFile[] = [
    { relativePath: 'MODULE.bazel', text: formatModuleFile(params.rattleTreePath) },
    { relativePath: '.bazelversion', text: params.bazelVersionText },
    ...buildModuleLockfileFiles(params.treeDownloads),
    ...proverStandInFiles,
    ...crateBuildFiles,
    ...verdictFiles,
  ];

  const sourceCopies = plannedCrates.map((plannedCrate): CheckSourceCopy =>
  {
    return {
      packageFolderPath: plannedCrate.projectCrate.folderPath,
      workspaceCrateFolderPath: `${workspaceFolderPath}/${plannedCrate.checkCrate.ownTarget.bazelPackage}`,
    };
  });

  const targetLabels = [
    ...crates.map((crate) => crate.ownTarget.label),
    ...libraryCrates.map((crate) => crate.verdictTarget.label),
  ];

  const buildCommand = (downloadFlags: string[]): string[] =>
  {
    return buildBazelCommand({
      x86ModelPath: params.x86ModelPath,
      buildEventsPath: buildEventsPath,
      profilePath: profilePath,
      downloadFlags: downloadFlags,
      targetLabels: targetLabels,
    });
  };

  const bazelCommands: CheckBazelCommands = {
    sparing: buildCommand([
      `--override_repository=${PROVER_REPOSITORY_NAME}=${workspaceFolderPath}/${PROVER_STAND_IN_FOLDER_NAME}`,
      ...buildOfflineFlags(params.treeDownloads),
    ]),
    // Bazel then neither reads nor writes the lockfile in the workspace, so a damaged one does no harm.
    plain: buildCommand(['--lockfile_mode=off']),
  };

  return {
    success: true,
    value: {
      workspaceFolderPath: workspaceFolderPath,
      buildEventsPath: buildEventsPath,
      profilePath: profilePath,
      files: files,
      sourceCopies: sourceCopies,
      bazelCommands: bazelCommands,
      crates: crates,
    },
  };
};
