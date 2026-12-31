import type { CompilerIdentity, CompilerPin, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { Command, CommandContext, PersonQuestion } from '../command.ts';
import type { StoredToolchainFolder } from '../lib/compiler-folders.ts';
import type { LockedArchives } from '../lib/compiler-store.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { RichText, StatusRow } from '../output/blocks.ts';
import type { UnprovedLockedVersions } from '../resolve/locked-versions.ts';
import type { LoadToolchains, PinnableToolchain } from '../resolve/toolchain-lock.ts';
import type { StoreInstallResult } from '../toolchain/project-toolchain.ts';

import { isDeepStrictEqual } from 'node:util';

import {
  compilerTargetTexts,
  formatCompilerText,
  parseCompilerPin,
  PROVING_COMPILER_TARGET,
  sortCompilersNewestFirst,
} from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { formatUnprovedVersion } from '@rattlebell/resolver/version-refusals';

import { listStoredToolchainFolders } from '../lib/compiler-folders.ts';
import { toLockedBuild } from '../lib/compiler-store.ts';
import { formatCount } from '../lib/format-count.ts';
import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { emptyLockfile, loadLockfile } from '../lib/lockfile.ts';
import { findNotStoredError } from '../lib/offline.ts';
import { findNearestProjectFiles, loadProjectFiles, updateProjectFiles } from '../lib/project-files.ts';
import { findProjectFolderPath, loadManifest } from '../lib/project.ts';
import { buildNote, buildStatus, buildStatusRow, parseAsideProse, shouldShowDetail } from '../output/blocks.ts';
import { listToolchainRows } from '../output/toolchain-rows.ts';
import { formatTargetOption, parseTargetOption } from '../resolve/build-target.ts';
import { loadAnsweredLockedVersions } from '../resolve/load-documents.ts';
import { listUnprovedLockedVersions } from '../resolve/locked-versions.ts';
import {
  addListedProofKit,
  findCompilerPin,
  findLockedMacToolchain,
  findLockedToolchain,
  formatLostMacToolchain,
  listPinnableToolchains,
  lockToolchains,
  NO_TOOLCHAIN_LISTED_TEXT,
  toLockedToolchain,
} from '../resolve/toolchain-lock.ts';
import {
  buildProofKitNotLockedError,
  findLockedRelease,
  findMissingArchiveTexts,
  installIntoStore,
} from '../toolchain/project-toolchain.ts';
import { buildRunDocumentLoader } from './install.ts';
import {
  buildRunToolchainLoader,
  loadKeptMacToolchainEntry,
  loadMacToolchainEntry,
  loadNewestMacPin,
  loadNewestPin,
  loadToolchainEntry,
} from './toolchain-entry.ts';
import { buildChangedProjectError, reviewStep } from './unconfirmed-step.ts';

const INSTALL_USAGE = 'bell toolchain install [<pin>]';

// What a run reports that leaves the pin as it is, so it leaves no locked package without a known proof.
const emptyPinChangeReport: UnprovedLockedVersions = { unproved: [], unchecked: [] };

// The lists hold the locked packages a change of the pin leaves without a known proof.
export type ToolchainInstallResult = StoreInstallResult & UnprovedLockedVersions & {
  // Of the files of the project, the ones the install wrote; none outside a project.
  writtenFileNames: string[];
};

// none while the registry lists none.
export type ListedPartState = 'none' | 'not-installed' | 'installed';

type ToolchainLsEntry = {
  // What bell toolchain install takes and rattlebell.json holds.
  pin: CompilerPin;
  compiler: CompilerIdentity;
  installed: boolean;
  proofKit: ListedPartState;
  // The one of the same compiler for a Mac.
  macToolchain: ListedPartState;
  // null outside a project.
  pinned: boolean | null;
};

const listedPartStateLabels = {
  'none': 'none',
  'not-installed': 'not installed',
  'installed': 'installed',
} as const satisfies Record<ListedPartState, string>;

export type RegistryToolchains = {
  // Newest first.
  toolchains: ToolchainLsEntry[];
};

type LocalToolchains = {
  // One per archive, even for two builds of the same pin.
  folders: (StoredToolchainFolder & { pin: CompilerPin | null; })[];
};

export type ToolchainLsResult = RegistryToolchains | LocalToolchains;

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

// What a lockfile holds of the compiler its project pins, each null where it holds none.
type LockedToolchains = {
  toolchain: LockedCompilerToolchain | null;
  macToolchain: LockedCompilerToolchain | null;
};

const getLockedToolchains = (files: ProjectFiles | null): LockedToolchains =>
{
  return {
    toolchain: files?.lockfile?.toolchain ?? null,
    macToolchain: files?.lockfile?.macToolchain ?? null,
  };
};

// The toolchains the lockfile of the project takes with the pin.
type WantedToolchain = LockedToolchains & {
  pin: CompilerPin;
  toolchain: LockedCompilerToolchain;
  // The one of them the command puts into the store.
  installed: LockedCompilerToolchain;
};

// What the project locks for the pin stays, but takes a proof kit it had none of.
const loadToolchainWithProofKit = async (params: {
  pin: CompilerPin;
  // Of the project, for whichever pin.
  locked: LockedCompilerToolchain | null;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<LockedCompilerToolchain>> =>
{
  const entry = await loadToolchainEntry(params);

  if (!entry.success || entry.value.proofKitIntegrity !== null)
  {
    return entry;
  }

  const toolchains = await params.loadToolchains();

  return toolchains.success ? addListedProofKit(entry.value, toolchains.value) : toolchains;
};

const loadWantedPin = async (params: {
  // null for the newest release.
  pin: CompilerPin | null;
  target: CompilerTarget;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<CompilerPin>> =>
{
  if (params.pin !== null)
  {
    return { success: true, value: params.pin };
  }

  return params.target === 'aarch64-darwin'
    ? loadNewestMacPin(params.loadToolchains)
    : loadNewestPin(params.loadToolchains);
};

const loadWantedToolchain = async (params: {
  loadToolchains: LoadToolchains;
  // null for the newest release.
  pin: CompilerPin | null;
  target: CompilerTarget;
  // Of the project.
  lockfile: LockfileFormat2 | null;
}): Promise<BellResult<WantedToolchain>> =>
{
  const { loadToolchains } = params;
  const pin = await loadWantedPin({ pin: params.pin, target: params.target, loadToolchains: loadToolchains });

  if (!pin.success)
  {
    return pin;
  }

  const toolchain = await loadToolchainWithProofKit({
    pin: pin.value,
    // The newest release takes the hashes the registry lists, whatever the project locks.
    locked: params.pin === null ? null : params.lockfile?.toolchain ?? null,
    loadToolchains: loadToolchains,
  });

  if (!toolchain.success)
  {
    return toolchain;
  }

  const isForMac = params.target === 'aarch64-darwin';
  const macEntryParams = {
    compiler: toolchain.value.compiler,
    lockfile: params.lockfile,
    loadToolchains: loadToolchains,
  };
  const macToolchain = isForMac
    ? await loadMacToolchainEntry(macEntryParams)
    : await loadKeptMacToolchainEntry(macEntryParams);

  if (!macToolchain.success)
  {
    return macToolchain;
  }

  return {
    success: true,
    value: {
      pin: pin.value,
      toolchain: toolchain.value,
      macToolchain: macToolchain.value,
      installed: (isForMac ? macToolchain.value : null) ?? toolchain.value,
    },
  };
};

// What the command puts into the store of a toolchain; null where it asks for a proof kit the toolchain has not.
type FindWantedArchives = (toolchain: LockedCompilerToolchain) => LockedArchives | null;

const buildProofKitNotListedError = (wanted: WantedToolchain): BellError =>
{
  return {
    code: 'proof-kit-not-found',
    message: `The registry lists no proof kit for ${formatCompilerText(wanted.toolchain.compiler)} yet.`,
    fix:
      `Run \`bell toolchain install --proof-kit ${wanted.pin}\` again once \`bell toolchain ls\` shows a kit for it, or leave out --proof-kit to install the toolchain alone, which builds but proves nothing.`,
  };
};

// null in a run that may download, and in one offline whose store holds each archive the command asks for.
const findOfflineFault = async (context: CommandContext, key: LockedArchives): Promise<BellError | null> =>
{
  return context.offline === null
    ? null
    : findNotStoredError(await findMissingArchiveTexts(context.compilers, key));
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
    versions: listLockedRegistryVersions(lockfile),
  });

  return listUnprovedLockedVersions({ locked: locked, compiler: params.wanted.toolchain.compiler });
};

const PIN_CHANGE_EFFECT =
  'The next `bell install` moves them to versions proved with it and fails where there is none. It leaves those of failedProofDependencies and unsafeDependencies as they are, but fails on one of unsafeDependencies that was refused with it, unless its range holds another version, and on one of failedProofDependencies that the platform cannot check with it.';

const listPinChangeLines = (report: UnprovedLockedVersions): string[] =>
{
  const unprovedLines = report.unproved.map((unproved) =>
  {
    return `${formatPackageDisplayName(unproved.name)} ${formatUnprovedVersion(unproved)}`;
  });
  const uncheckedLines = report.unchecked.map((unchecked) =>
  {
    return `${formatPackageDisplayName(unchecked.name)} (unknown, because its document did not load)`;
  });

  return [...unprovedLines, ...uncheckedLines];
};

const buildPinChangeQuestion = (report: UnprovedLockedVersions, wanted: WantedToolchain): PersonQuestion =>
{
  const lines = listPinChangeLines(report);
  const packages = formatCount(lines.length, 'locked package is', 'locked packages are');

  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: `${packages} not known to be proved with ${formatCompilerText(wanted.toolchain.compiler)}`,
        body: [buildNote(...lines), buildNote(parseAsideProse(PIN_CHANGE_EFFECT))],
      }),
    ],
    question: `Change the pin of the project to ${wanted.pin}? [y/N]`,
  };
};

// The command that installs the same toolchain once more.
const formatInstallCommand = (wanted: WantedToolchain): string =>
{
  return `bell toolchain install${formatTargetOption(wanted.installed.compiler.target)} ${wanted.pin}`;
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

  const reviewed = await reviewStep({
    context: params.context,
    question: buildPinChangeQuestion(report, params.wanted),
    step: `the change of the pin to ${params.wanted.pin}`,
    confirmation: `Run \`${formatInstallCommand(params.wanted)}\` again at a terminal and answer the question with y.`,
  });

  return reviewed.success ? { success: true, value: report } : reviewed;
};

const buildFrozenError = (message: string, target: CompilerTarget): BellError =>
{
  return {
    code: 'lockfile-frozen',
    message: message,
    fix: `Run \`bell toolchain install${
      formatTargetOption(target)
    } --no-frozen-lockfile\` outside CI to write ${LOCKFILE_FILE_NAME}, then commit ${MANIFEST_FILE_NAME} and the new ${LOCKFILE_FILE_NAME}.`,
  };
};

// A frozen install changes no file and installs what the lockfile locks.
const findFrozenToolchain = (params: {
  files: ProjectFiles;
  // As the command names it; null where it names none.
  pin: CompilerPin | null;
  target: CompilerTarget;
}): BellResult<LockedCompilerToolchain> =>
{
  const { files, pin, target } = params;
  const manifestPin = files.project.manifest.rattle;
  const locked = getLockedToolchains(files).toolchain;

  if (manifestPin === null)
  {
    return {
      success: false,
      error: buildFrozenError(
        `${MANIFEST_FILE_NAME} pins no toolchain, and a frozen install never writes a pin.`,
        target,
      ),
    };
  }

  if (locked === null)
  {
    return {
      success: false,
      error: buildFrozenError(
        `${LOCKFILE_FILE_NAME} locks no toolchain, and a frozen install never writes one.`,
        target,
      ),
    };
  }

  const lockedText = `${LOCKFILE_FILE_NAME} locks ${formatCompilerText(locked.compiler)}`;

  if (findLockedToolchain(locked, manifestPin) === null)
  {
    return {
      success: false,
      error: buildFrozenError(`${MANIFEST_FILE_NAME} pins ${manifestPin}, but ${lockedText}.`, target),
    };
  }

  if (pin !== null && pin !== manifestPin)
  {
    return {
      success: false,
      error: buildFrozenError(
        `The argument names ${pin}, but ${lockedText}, and a frozen install never changes it.`,
        target,
      ),
    };
  }

  if (target === PROVING_COMPILER_TARGET)
  {
    return { success: true, value: locked };
  }

  const lockedForMac = findLockedMacToolchain(files.lockfile, locked.compiler);

  return lockedForMac === null
    ? {
      success: false,
      error: buildFrozenError(
        `${LOCKFILE_FILE_NAME} locks no toolchain ${manifestPin} for ${
          compilerTargetTexts[target]
        }, and a frozen install never writes one.`,
        target,
      ),
    }
    : { success: true, value: lockedForMac };
};

// null when what the review judged still holds: the pin, the locked toolchains, and where the pin changes, the locked
// packages.
const findChangeSinceReview = (params: {
  reviewed: ProjectFiles;
  current: ProjectFiles;
  wanted: WantedToolchain;
}): string | null =>
{
  if (params.current.project.manifest.rattle !== params.reviewed.project.manifest.rattle)
  {
    return `${MANIFEST_FILE_NAME} holds another pin`;
  }

  // Another run may have locked the same toolchains meanwhile, which changes nothing.
  const { toolchain, macToolchain } = params.wanted;
  const currentToolchains = getLockedToolchains(params.current);
  const isToolchainKept = isDeepStrictEqual(currentToolchains, getLockedToolchains(params.reviewed))
    || isDeepStrictEqual(currentToolchains, { toolchain: toolchain, macToolchain: macToolchain });

  if (!isToolchainKept)
  {
    return `${LOCKFILE_FILE_NAME} locks another toolchain`;
  }

  if (!isPinChanged(params.reviewed, params.wanted.pin))
  {
    return null;
  }

  return isDeepStrictEqual(params.current.lockfile?.packages ?? {}, params.reviewed.lockfile?.packages ?? {})
    ? null
    : `${LOCKFILE_FILE_NAME} locks other packages`;
};

// Sets the pin and the locked toolchains alone.
const planProjectToolchain = (params: {
  reviewed: ProjectFiles;
  current: ProjectFiles;
  wanted: WantedToolchain;
}): BellResult<ProjectFilesPlan> =>
{
  const change = findChangeSinceReview(params);

  if (change !== null)
  {
    return {
      success: false,
      error: buildChangedProjectError({
        shown: isPinChanged(params.reviewed, params.wanted.pin)
          ? 'The packages the new pin leaves unproved'
          : 'The toolchain to lock',
        change: change,
        fix: `Run \`${
          formatInstallCommand(params.wanted)
        }\` again; the toolchain is in the store already, so it downloads nothing.`,
      }),
    };
  }

  return {
    success: true,
    value: {
      manifest: { ...params.current.project.manifest, rattle: params.wanted.pin },
      lockfile: lockToolchains(params.current.lockfile ?? emptyLockfile, params.wanted),
    },
  };
};

const installFrozenToolchain = async (params: {
  context: CommandContext;
  files: ProjectFiles;
  pin: CompilerPin | null;
  target: CompilerTarget;
  findWantedArchives: FindWantedArchives;
}): Promise<BellResult<ToolchainInstallResult>> =>
{
  const frozen = findFrozenToolchain(params);

  if (!frozen.success)
  {
    return frozen;
  }

  const key = params.findWantedArchives(frozen.value);

  if (key === null)
  {
    return { success: false, error: buildProofKitNotLockedError(frozen.value.compiler) };
  }

  const offlineFault = await findOfflineFault(params.context, key);

  if (offlineFault !== null)
  {
    return { success: false, error: offlineFault };
  }

  const installed = await installIntoStore(params.context, key);

  return installed.success
    ? {
      success: true,
      value: { toolchain: frozen.value, ...installed.value, ...emptyPinChangeReport, writtenFileNames: [] },
    }
    : installed;
};

// Answers the names of the files it wrote.
const saveProjectToolchain = async (params: {
  context: CommandContext;
  reviewed: ProjectFiles;
  wanted: WantedToolchain;
}): Promise<BellResult<string[]>> =>
{
  const { reviewed, wanted } = params;
  const saved = await updateProjectFiles({
    loadInputs: () => loadProjectFiles(reviewed.project.folderPath),
    prepareUpdate: (current) =>
    {
      return Promise.resolve(planProjectToolchain({ reviewed: reviewed, current: current, wanted: wanted }));
    },
  });

  if (!saved.success)
  {
    return saved;
  }

  const { previous, plan, lockfileChanged } = saved.value;
  const lostMacToolchain = formatLostMacToolchain(previous.lockfile, plan.lockfile);

  if (lostMacToolchain !== null)
  {
    params.context.report({ kind: 'notice', text: lostMacToolchain });
  }

  return {
    success: true,
    value: [
      ...(isPinChanged(previous, wanted.pin) ? [MANIFEST_FILE_NAME] : []),
      ...(lockfileChanged ? [LOCKFILE_FILE_NAME] : []),
    ],
  };
};

// A Mac proves nothing, so a proof kit for one would lie idle.
const buildMacProofKitError = (): BellError =>
{
  return {
    code: 'invalid-request',
    message: `There is no proof kit for ${compilerTargetTexts['aarch64-darwin']}: every proof runs on x86-64 Linux.`,
    fix:
      'Leave out --proof-kit to install the toolchain for a Mac, or leave out --target to install the one that proves, with its kit.',
  };
};

const listWrittenFileRows = (fileNames: string[]): StatusRow[] =>
{
  return fileNames.length === 0
    ? []
    : [buildStatusRow({ state: 'done', title: fileNames.join(' and '), detail: 'written' })];
};

export const toolchainInstallCommand: Command<'toolchain install', ToolchainInstallResult> = {
  run: async (input, context) =>
  {
    const pin = parsePinArgument(input.positionals);

    if (!pin.success)
    {
      return pin;
    }

    const target = parseTargetOption(input.options.target);

    if (!target.success)
    {
      return target;
    }

    if (input.options['proof-kit'] && target.value === 'aarch64-darwin')
    {
      return { success: false, error: buildMacProofKitError() };
    }

    const findWantedArchives: FindWantedArchives = input.options['proof-kit'] ? findLockedRelease : toLockedBuild;
    const files = await findNearestProjectFiles(context.cwd);

    if (!files.success)
    {
      return files;
    }

    const reviewed = files.value;

    if (reviewed !== null && isLockfileFrozen(input.options['frozen-lockfile'], context.env))
    {
      return installFrozenToolchain({
        context: context,
        files: reviewed,
        pin: pin.value,
        target: target.value,
        findWantedArchives: findWantedArchives,
      });
    }

    const loadToolchains = buildRunToolchainLoader(context);
    const wanted = await loadWantedToolchain({
      loadToolchains: loadToolchains,
      pin: pin.value ?? reviewed?.project.manifest.rattle ?? null,
      target: target.value,
      lockfile: reviewed?.lockfile ?? null,
    });

    if (!wanted.success)
    {
      return wanted;
    }

    const key = findWantedArchives(wanted.value.installed);

    if (key === null)
    {
      return { success: false, error: buildProofKitNotListedError(wanted.value) };
    }

    const offlineFault = await findOfflineFault(context, key);

    if (offlineFault !== null)
    {
      return { success: false, error: offlineFault };
    }

    const pinChange = await reviewPinChange({ context: context, files: reviewed, wanted: wanted.value });

    if (!pinChange.success)
    {
      return pinChange;
    }

    const installed = await installIntoStore(context, key, loadToolchains);

    if (!installed.success)
    {
      return installed;
    }

    const written: BellResult<string[]> = reviewed === null
      ? { success: true, value: [] }
      : await saveProjectToolchain({ context: context, reviewed: reviewed, wanted: wanted.value });

    if (!written.success)
    {
      return written;
    }

    return {
      success: true,
      value: {
        toolchain: wanted.value.installed,
        ...installed.value,
        ...pinChange.value,
        writtenFileNames: written.value,
      },
    };
  },
  blocks: (result) =>
  {
    return [
      {
        kind: 'status',
        rows: [...listToolchainRows(result), ...listWrittenFileRows(result.writtenFileNames)],
        body: [],
      },
      ...(result.toolchain.compiler.target === 'aarch64-darwin'
        ? [buildNote('What it builds is tested, not proved')]
        : []),
    ];
  },
};

export const loadProofKitState = async (
  context: CommandContext,
  toolchain: LockedCompilerToolchain,
): Promise<ListedPartState> =>
{
  if (toolchain.proofKitIntegrity === null)
  {
    return 'none';
  }

  return await context.compilers.has(toolchain) ? 'installed' : 'not-installed';
};

const loadMacToolchainState = async (
  context: CommandContext,
  listed: PinnableToolchain['macToolchain'],
): Promise<ListedPartState> =>
{
  if (listed === null)
  {
    return 'none';
  }

  return await context.compilers.has(toLockedBuild(toLockedToolchain(listed))) ? 'installed' : 'not-installed';
};

type ProjectToolchain = {
  pin: CompilerPin | null;
  locked: LockedCompilerToolchain | null;
};

// null outside a project. A manifest or a lockfile bell cannot read counts as none here, because the error of either
// sends a person to this list.
const loadProjectToolchain = async (cwd: string): Promise<ProjectToolchain | null> =>
{
  const folderPath = await findProjectFolderPath(cwd);

  if (!folderPath.success)
  {
    return null;
  }

  const manifest = await loadManifest(folderPath.value);
  const lockfile = await loadLockfile(folderPath.value);

  return {
    pin: manifest.success ? manifest.value.rattle : null,
    locked: lockfile.success ? lockfile.value?.toolchain ?? null : null,
  };
};

const loadLsEntry = async (params: {
  context: CommandContext;
  pinnable: PinnableToolchain;
  // null outside a project.
  project: ProjectToolchain | null;
}): Promise<ToolchainLsEntry> =>
{
  const toolchain = toLockedToolchain(params.pinnable.toolchain);

  return {
    pin: params.pinnable.pin,
    compiler: toolchain.compiler,
    installed: await params.context.compilers.has(toLockedBuild(toolchain)),
    proofKit: await loadProofKitState(params.context, toolchain),
    macToolchain: await loadMacToolchainState(params.context, params.pinnable.macToolchain),
    pinned: params.project === null ? null : params.project.pin === params.pinnable.pin,
  };
};

export const toolchainLsCommand: Command<'toolchain ls', ToolchainLsResult> = {
  run: async (input, context) =>
  {
    if (input.options.local)
    {
      const local = await listStoredToolchainFolders(context.compilers.rootFolderPath);

      if (!local.success)
      {
        return local;
      }

      const folders = sortCompilersNewestFirst(local.value).map((folder) =>
      {
        return { ...folder, pin: findCompilerPin(folder.compiler) };
      });

      return { success: true, value: { folders: folders } };
    }

    const project = await loadProjectToolchain(context.cwd);
    const list = await context.registry.toolchains.getToolchainList({});

    if (!list.success)
    {
      return list;
    }

    const pinnables = listPinnableToolchains(list.value.toolchains, project?.locked ?? null);
    const entries = await Promise.all(pinnables.map((pinnable) =>
    {
      return loadLsEntry({ context: context, pinnable: pinnable, project: project });
    }));

    return { success: true, value: { toolchains: entries } };
  },
  blocks: (result, reader) =>
  {
    if ('folders' in result)
    {
      if (result.folders.length === 0)
      {
        return [buildNote('No stored toolchain')];
      }

      const showPath = shouldShowDetail(reader);

      return [{
        kind: 'table',
        header: ['Toolchain', 'Target', 'Part', 'State', ...(showPath ? ['Folder'] : [])],
        rows: result.folders.map((folder) =>
        {
          return [
            folder.pin ?? formatCompilerText(folder.compiler),
            folder.compiler.target,
            folder.part === 'build' ? 'build' : 'proof kit',
            folder.isPartial ? 'incomplete' : 'installed',
            ...(showPath ? [folder.folderPath] : []),
          ];
        }),
      }];
    }

    if (result.toolchains.length === 0)
    {
      return [buildNote(NO_TOOLCHAIN_LISTED_TEXT)];
    }

    const hasMacToolchains = result.toolchains.some((toolchain) => toolchain.macToolchain !== 'none');

    return [
      {
        kind: 'table',
        header: ['Toolchain', 'State', 'Proof kit', ...(hasMacToolchains ? ['For a Mac'] : [])],
        rows: result.toolchains.map((toolchain): RichText[] =>
        {
          const cells: RichText[] = [
            toolchain.pin,
            toolchain.installed ? 'installed' : 'not installed',
            listedPartStateLabels[toolchain.proofKit],
            ...(hasMacToolchains ? [listedPartStateLabels[toolchain.macToolchain]] : []),
          ];

          return toolchain.pinned === true
            ? [...cells, [{ role: 'done', text: 'pinned by this project' }]]
            : cells;
        }),
      },
    ];
  },
};
