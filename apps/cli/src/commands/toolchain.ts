import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import type { Command, CommandContext } from '../command.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { UnprovedLockedVersions } from '../resolve/locked-versions.ts';

import { isDeepStrictEqual } from 'node:util';

import { formatCompilerText, parseCompilerPin } from '@rattlebell/contract/compilers';
import { getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { loadNearestProjectFiles, loadProjectFiles, updateProjectFiles } from '../lib/project-files.ts';
import { listUnprovedLockedVersions } from '../resolve/locked-versions.ts';
import {
  findCompilerPin,
  findLockedToolchain,
  findNewestToolchainPin,
  formatToolchainChoiceFix,
  lockListedToolchain,
} from '../resolve/toolchain-lock.ts';
import { formatUnprovedVersion } from '../resolve/version-refusals.ts';
import { HOST_COMPILER_TARGET } from '../toolchain/host.ts';
import { installBuildToolchain, installProofToolchain } from '../toolchain/project-toolchain.ts';
import { buildRunDocumentLoader, loadAnsweredLockedVersions } from './install.ts';
import { buildChangedProjectError, buildUnconfirmedStepError } from './unconfirmed-step.ts';

const INSTALL_USAGE = 'bell toolchain install [<pin>]';

// What a run reports that leaves the pin as it is, so it leaves no locked package without a known proof.
const emptyPinChangeReport: UnprovedLockedVersions = { unproved: [], unchecked: [] };

type StoreInstallResult = {
  // As the lockfile of a project holds it.
  toolchain: LockedCompilerToolchain;
  // false when the store already held the toolchain.
  installed: boolean;
  // null without --proof-kit; installed as for the toolchain.
  proofKit: { installed: boolean; } | null;
};

// The lists hold the locked packages a change of the pin leaves without a known proof.
export type ToolchainInstallResult = StoreInstallResult & UnprovedLockedVersions;

type ProofKitState = 'none' | 'not-installed' | 'installed';

type ToolchainLsEntry = {
  // What bell toolchain install takes and rattlebell.json holds.
  pin: CompilerPin;
  compiler: CompilerIdentity;
  installed: boolean;
  // none while the registry lists no proof kit for it.
  proofKit: ProofKitState;
  // null outside a project.
  pinned: boolean | null;
};

const proofKitStateLabels = {
  'none': 'no kit',
  'not-installed': 'kit not installed',
  'installed': 'kit installed',
} as const satisfies Record<ProofKitState, string>;

export type ToolchainLsResult = {
  // Newest first.
  toolchains: ToolchainLsEntry[];
};

// null outside a project, where bell installs into the store and writes no file.
const findNearestProjectFiles = async (cwd: string): Promise<BellResult<ProjectFiles | null>> =>
{
  const files = await loadNearestProjectFiles(cwd);

  return !files.success && files.error.code === 'manifest-not-found' ? { success: true, value: null } : files;
};

const parsePinArgument = (positionals: string[]): BellResult<CompilerPin | null> =>
{
  if (positionals.length > 1)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `bell toolchain install takes one pin, but got: ${positionals.join(' ')}.`,
        fix: `Run the command again with at most one pin, as \`${INSTALL_USAGE}\` shows.`,
      },
    };
  }

  const text = positionals[0];

  return text === undefined ? { success: true, value: null } : parseCompilerPin(text);
};

const getLockedToolchain = (files: ProjectFiles | null): LockedCompilerToolchain | null =>
{
  return files?.lockfile?.toolchain ?? null;
};

const toLockedToolchain = (toolchain: ImportedToolchain): LockedCompilerToolchain =>
{
  return { compiler: toolchain.compiler, ...getToolchainIntegrities(toolchain) };
};

// The locked toolchain with its proof kit, once the registry lists one for that very build.
const addListedProofKit = (
  locked: LockedCompilerToolchain,
  toolchains: ListedToolchain[],
): LockedCompilerToolchain =>
{
  const listed = toolchains
    .filter((toolchain) => toolchain.kind === 'imported')
    .map(toLockedToolchain)
    .find((toolchain) => isDeepStrictEqual(toLockedBuild(toolchain), toLockedBuild(locked)));

  return listed ?? locked;
};

type WantedToolchain = {
  pin: CompilerPin;
  toolchain: LockedCompilerToolchain;
};

// What the project locks for the pin stays, but takes a proof kit it had none of. The list of the registry decides the
// rest: the newest release without a pin, and the hashes of one the project does not lock.
const loadWantedToolchain = async (params: {
  context: CommandContext;
  // null for the newest release.
  pin: CompilerPin | null;
  // Of the project, for whichever pin.
  locked: LockedCompilerToolchain | null;
}): Promise<BellResult<WantedToolchain>> =>
{
  const { context, pin } = params;
  const locked = pin === null
    ? null
    : findLockedToolchain(params.locked, { pin: pin, target: HOST_COMPILER_TARGET });

  if (pin !== null && locked !== null && locked.proofKitIntegrity !== null)
  {
    return { success: true, value: { pin: pin, toolchain: locked } };
  }

  const list = await context.registry.toolchains.getToolchainList({});

  if (!list.success)
  {
    return list;
  }

  const { toolchains } = list.value;

  if (pin !== null && locked !== null)
  {
    return { success: true, value: { pin: pin, toolchain: addListedProofKit(locked, toolchains) } };
  }

  const wantedPin = pin ?? findNewestToolchainPin(toolchains, HOST_COMPILER_TARGET);

  if (wantedPin === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: 'The registry lists no toolchain of Rattle that bell can install yet.',
        fix: formatToolchainChoiceFix(toolchains, HOST_COMPILER_TARGET),
      },
    };
  }

  const listed = lockListedToolchain(toolchains, { pin: wantedPin, target: HOST_COMPILER_TARGET });

  return listed.success ? { success: true, value: { pin: wantedPin, toolchain: listed.value } } : listed;
};

const findProofKitFault = (wanted: WantedToolchain): BellError | null =>
{
  if (wanted.toolchain.proofKitIntegrity !== null)
  {
    return null;
  }

  return {
    code: 'proof-kit-not-found',
    message: `The registry lists no proof kit for ${formatCompilerText(wanted.toolchain.compiler)} yet.`,
    fix:
      `Run \`bell toolchain install --proof-kit ${wanted.pin}\` again once \`bell toolchain ls\` shows a kit for it, or leave out --proof-kit to install the toolchain alone, which builds but proves nothing.`,
  };
};

const installIntoStore = async (params: {
  context: CommandContext;
  toolchain: LockedCompilerToolchain;
  isProofKitWanted: boolean;
}): Promise<BellResult<StoreInstallResult>> =>
{
  const { context, toolchain } = params;
  const source = {
    compilers: context.compilers,
    registry: context.registry,
    report: context.report,
    toolchain: toolchain,
  };

  if (!params.isProofKitWanted)
  {
    const build = await installBuildToolchain(source);

    if (!build.success)
    {
      return build;
    }

    return {
      success: true,
      value: { toolchain: toolchain, installed: build.value.isBuildDownloaded, proofKit: null },
    };
  }

  const release = await installProofToolchain(source);

  if (!release.success)
  {
    return release;
  }

  return {
    success: true,
    value: {
      toolchain: toolchain,
      installed: release.value.isBuildDownloaded,
      proofKit: { installed: release.value.isProofKitDownloaded },
    },
  };
};

const isPinChanged = (files: ProjectFiles, pin: CompilerPin): boolean =>
{
  return files.project.manifest.rattle !== pin;
};

const loadPinChangeReport = async (params: {
  context: CommandContext;
  // null outside a project.
  files: ProjectFiles | null;
  wanted: WantedToolchain;
}): Promise<UnprovedLockedVersions> =>
{
  const lockfile = params.files?.lockfile ?? null;

  if (params.files === null || lockfile === null || !isPinChanged(params.files, params.wanted.pin))
  {
    return emptyPinChangeReport;
  }

  const locked = await loadAnsweredLockedVersions({
    loadDocument: buildRunDocumentLoader(params.context),
    lockfile: lockfile,
  });

  return listUnprovedLockedVersions({ locked: locked, compiler: params.wanted.toolchain.compiler });
};

const formatPinChangeReport = (report: UnprovedLockedVersions, compilerText: string): string =>
{
  const unprovedLines = report.unproved.map((unproved) =>
  {
    return `  ${formatPackageDisplayName(unproved.name)} ${formatUnprovedVersion(unproved)}`;
  });
  const uncheckedLines = report.unchecked.map((unchecked) =>
  {
    return `  ${formatPackageDisplayName(unchecked.name)} (unknown, because its index document did not load)`;
  });

  return `${LOCKFILE_FILE_NAME} locks packages that are not known to be proved with ${compilerText}:
${[...unprovedLines, ...uncheckedLines].join('\n')}
The next \`bell install\` moves them to versions proved with it and fails where there is none. It leaves those of failedProofDependencies and unsafeDependencies as they are, but fails on one of unsafeDependencies that was refused with it, unless its range holds another version.`;
};

const isYes = (answer: string): boolean =>
{
  return ['y', 'yes'].includes(answer.trim().toLowerCase());
};

const buildPinChangeDeclinedError = (pin: CompilerPin): BellError =>
{
  return buildUnconfirmedStepError({
    step: `the change of the pin to ${pin}`,
    cause: 'the answer was not yes',
    confirmation: `Run \`bell toolchain install ${pin}\` again at a terminal and answer the question with y.`,
  });
};

// Shows what the change of the pin leaves unproved, and lets a person at a terminal stop it.
const reviewPinChange = async (params: {
  context: CommandContext;
  files: ProjectFiles | null;
  wanted: WantedToolchain;
}): Promise<BellResult<UnprovedLockedVersions>> =>
{
  const report = await loadPinChangeReport(params);

  if (report.unproved.length === 0 && report.unchecked.length === 0)
  {
    return { success: true, value: report };
  }

  const { pin, toolchain } = params.wanted;
  params.context.report({
    kind: 'notice',
    text: formatPinChangeReport(report, formatCompilerText(toolchain.compiler)),
  });

  if (params.context.askPerson === null)
  {
    return { success: true, value: report };
  }

  const answer = await params.context.askPerson(`Change the pin of the project to ${pin}? [y/N]`);

  if (!isYes(answer))
  {
    return { success: false, error: buildPinChangeDeclinedError(pin) };
  }

  return { success: true, value: report };
};

const buildFrozenError = (message: string): BellError =>
{
  return {
    code: 'lockfile-frozen',
    message: message,
    fix:
      `Run \`bell toolchain install --no-frozen-lockfile\` outside CI to write ${LOCKFILE_FILE_NAME}, then commit ${MANIFEST_FILE_NAME} and the new ${LOCKFILE_FILE_NAME}.`,
  };
};

// A frozen install changes no file and installs what the lockfile locks.
const findFrozenToolchain = (files: ProjectFiles, pin: CompilerPin | null): BellResult<LockedCompilerToolchain> =>
{
  const manifestPin = files.project.manifest.rattle;
  const locked = getLockedToolchain(files);

  if (manifestPin === null)
  {
    return {
      success: false,
      error: buildFrozenError(`${MANIFEST_FILE_NAME} pins no toolchain, and a frozen install never writes a pin.`),
    };
  }

  if (locked === null)
  {
    return {
      success: false,
      error: buildFrozenError(`${LOCKFILE_FILE_NAME} locks no toolchain, and a frozen install never writes one.`),
    };
  }

  const lockedText = `${LOCKFILE_FILE_NAME} locks ${formatCompilerText(locked.compiler)}`;

  if (findLockedToolchain(locked, { pin: manifestPin, target: HOST_COMPILER_TARGET }) === null)
  {
    return {
      success: false,
      error: buildFrozenError(`${MANIFEST_FILE_NAME} pins ${manifestPin}, but ${lockedText}.`),
    };
  }

  if (pin !== null && pin !== manifestPin)
  {
    return {
      success: false,
      error: buildFrozenError(
        `The argument names ${pin}, but ${lockedText}, and a frozen install never changes it.`,
      ),
    };
  }

  return { success: true, value: locked };
};

// null when what the review judged still holds: the pin, the locked toolchain, and where the pin changes, the locked
// packages.
const findChangeSinceReview = (params: {
  reviewed: ProjectFiles;
  current: ProjectFiles;
  wanted: WantedToolchain;
}): string | null =>
{
  const { reviewed, current, wanted } = params;

  if (current.project.manifest.rattle !== reviewed.project.manifest.rattle)
  {
    return `${MANIFEST_FILE_NAME} holds another pin`;
  }

  // Another run may have locked the same toolchain meanwhile, which changes nothing.
  const currentToolchain = getLockedToolchain(current);
  const isToolchainKept = isDeepStrictEqual(currentToolchain, getLockedToolchain(reviewed))
    || isDeepStrictEqual(currentToolchain, wanted.toolchain);

  if (!isToolchainKept)
  {
    return `${LOCKFILE_FILE_NAME} locks another toolchain`;
  }

  if (!isPinChanged(reviewed, wanted.pin))
  {
    return null;
  }

  return isDeepStrictEqual(current.lockfile?.packages ?? {}, reviewed.lockfile?.packages ?? {})
    ? null
    : `${LOCKFILE_FILE_NAME} locks other packages`;
};

// Sets the pin and the locked toolchain alone.
const planProjectToolchain = (params: {
  reviewed: ProjectFiles;
  current: ProjectFiles;
  wanted: WantedToolchain;
}): BellResult<ProjectFilesPlan> =>
{
  const { current, wanted } = params;
  const change = findChangeSinceReview(params);

  if (change !== null)
  {
    return {
      success: false,
      error: buildChangedProjectError({
        shown: 'The packages the new pin leaves unproved',
        change: change,
        fix:
          `Run \`bell toolchain install ${wanted.pin}\` again; the toolchain is in the store already, so it downloads nothing.`,
      }),
    };
  }

  return {
    success: true,
    value: {
      manifest: { ...current.project.manifest, rattle: wanted.pin },
      lockfile: { ...(current.lockfile ?? { formatVersion: 2, packages: {} }), toolchain: wanted.toolchain },
    },
  };
};

const installFrozenToolchain = async (params: {
  context: CommandContext;
  files: ProjectFiles;
  pin: CompilerPin | null;
  isProofKitWanted: boolean;
}): Promise<BellResult<ToolchainInstallResult>> =>
{
  const frozen = findFrozenToolchain(params.files, params.pin);

  if (!frozen.success)
  {
    return frozen;
  }

  const installed = await installIntoStore({
    context: params.context,
    toolchain: frozen.value,
    isProofKitWanted: params.isProofKitWanted,
  });

  return installed.success
    ? { success: true, value: { ...installed.value, ...emptyPinChangeReport } }
    : installed;
};

const formatInstallState = (installed: boolean): string =>
{
  return installed ? 'Installed' : 'Found in the store';
};

export const toolchainInstallCommand: Command<'toolchain install', ToolchainInstallResult> = {
  run: async (input, context) =>
  {
    const pin = parsePinArgument(input.positionals);

    if (!pin.success)
    {
      return pin;
    }

    const files = await findNearestProjectFiles(context.cwd);

    if (!files.success)
    {
      return files;
    }

    const reviewed = files.value;
    const isProofKitWanted = input.options['proof-kit'];

    if (reviewed !== null && isLockfileFrozen(input.options['frozen-lockfile'], context.env))
    {
      return installFrozenToolchain({
        context: context,
        files: reviewed,
        pin: pin.value,
        isProofKitWanted: isProofKitWanted,
      });
    }

    const wanted = await loadWantedToolchain({
      context: context,
      pin: pin.value ?? reviewed?.project.manifest.rattle ?? null,
      locked: getLockedToolchain(reviewed),
    });

    if (!wanted.success)
    {
      return wanted;
    }

    const proofKitFault = isProofKitWanted ? findProofKitFault(wanted.value) : null;

    if (proofKitFault !== null)
    {
      return { success: false, error: proofKitFault };
    }

    const pinChange = await reviewPinChange({ context: context, files: reviewed, wanted: wanted.value });

    if (!pinChange.success)
    {
      return pinChange;
    }

    const installed = await installIntoStore({
      context: context,
      toolchain: wanted.value.toolchain,
      isProofKitWanted: isProofKitWanted,
    });

    if (!installed.success)
    {
      return installed;
    }

    if (reviewed !== null)
    {
      const saved = await updateProjectFiles({
        loadInputs: () => loadProjectFiles(reviewed.project.folderPath),
        prepareUpdate: (current) =>
        {
          return Promise.resolve(planProjectToolchain({
            reviewed: reviewed,
            current: current,
            wanted: wanted.value,
          }));
        },
      });

      if (!saved.success)
      {
        return saved;
      }
    }

    return { success: true, value: { ...installed.value, ...pinChange.value } };
  },
  text: (result) =>
  {
    const toolchainState = formatInstallState(result.installed);
    const toolchainText = `the toolchain of ${formatCompilerText(result.toolchain.compiler)}`;

    if (result.proofKit === null)
    {
      return `${toolchainState}: ${toolchainText}.`;
    }

    if (result.installed === result.proofKit.installed)
    {
      return `${toolchainState}: ${toolchainText}, and its proof kit.`;
    }

    return `${toolchainState}: ${toolchainText}.
${formatInstallState(result.proofKit.installed)}: its proof kit.`;
  },
};

const loadProofKitState = async (
  context: CommandContext,
  toolchain: LockedCompilerToolchain,
): Promise<ProofKitState> =>
{
  if (toolchain.proofKitIntegrity === null)
  {
    return 'none';
  }

  return await context.compilers.has(toolchain) ? 'installed' : 'not-installed';
};

// Empty for a toolchain no project can pin on this target.
const loadLsEntries = async (params: {
  context: CommandContext;
  listed: ImportedToolchain;
  // null outside a project.
  files: ProjectFiles | null;
}): Promise<ToolchainLsEntry[]> =>
{
  const { context, listed, files } = params;
  const pin = findCompilerPin(listed.compiler);

  if (pin === null || listed.compiler.target !== HOST_COMPILER_TARGET)
  {
    return [];
  }

  const toolchain = toLockedToolchain(listed);

  return [{
    pin: pin,
    compiler: listed.compiler,
    installed: await context.compilers.has(toLockedBuild(toolchain)),
    proofKit: await loadProofKitState(context, toolchain),
    pinned: files === null ? null : files.project.manifest.rattle === pin,
  }];
};

export const toolchainLsCommand: Command<'toolchain ls', ToolchainLsResult> = {
  run: async (_, context) =>
  {
    const files = await findNearestProjectFiles(context.cwd);

    if (!files.success)
    {
      return files;
    }

    const list = await context.registry.toolchains.getToolchainList({});

    if (!list.success)
    {
      return list;
    }

    const imported = list.value.toolchains.filter((toolchain) => toolchain.kind === 'imported');
    const entries = await Promise.all(imported.map((listed) =>
    {
      return loadLsEntries({ context: context, listed: listed, files: files.value });
    }));

    return { success: true, value: { toolchains: entries.flat() } };
  },
  text: (result) =>
  {
    if (result.toolchains.length === 0)
    {
      return 'The registry lists no toolchain of Rattle that bell can install yet.';
    }

    return result.toolchains.map((toolchain) =>
    {
      const columns = [
        toolchain.pin,
        toolchain.installed ? 'installed' : 'not installed',
        proofKitStateLabels[toolchain.proofKit],
      ];

      if (toolchain.pinned === true)
      {
        columns.push('pinned');
      }

      return columns.join('  ');
    }).join('\n');
  },
};
