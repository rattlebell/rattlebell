import type { CompilerIdentity, CompilerPin, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { Command, CommandContext, PersonQuestion } from '../command.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { RichText, StatusRow } from '../output/blocks.ts';
import type { UnprovedLockedVersions } from '../resolve/locked-versions.ts';
import type { PinnableToolchain } from '../resolve/toolchain-lock.ts';
import type { LoadToolchains } from './toolchain-entry.ts';

import { isDeepStrictEqual } from 'node:util';

import {
  compilerTargetTexts,
  formatCompilerText,
  parseCompilerPin,
  PROVING_COMPILER_TARGET,
} from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { formatCount } from '../lib/format-count.ts';
import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { loadLockfile } from '../lib/lockfile.ts';
import { loadNearestProjectFiles, loadProjectFiles, updateProjectFiles } from '../lib/project-files.ts';
import { findProjectFolderPath, loadManifest } from '../lib/project.ts';
import { buildNote, buildStatus, buildStatusRow, parseAsideProse } from '../output/blocks.ts';
import { formatTargetOption, parseTargetOption } from '../resolve/build-target.ts';
import { listUnprovedLockedVersions } from '../resolve/locked-versions.ts';
import {
  addListedProofKit,
  findLockedMacToolchain,
  findLockedToolchain,
  formatLostMacToolchain,
  formatToolchainText,
  listPinnableToolchains,
  lockToolchains,
  NO_TOOLCHAIN_LISTED_TEXT,
  toLockedToolchain,
} from '../resolve/toolchain-lock.ts';
import { formatUnprovedVersion } from '../resolve/version-refusals.ts';
import { installBuildToolchain, installProofToolchain } from '../toolchain/project-toolchain.ts';
import { buildRunDocumentLoader, loadAnsweredLockedVersions } from './install.ts';
import {
  buildRunToolchainLoader,
  loadKeptMacToolchainEntry,
  loadMacToolchainEntry,
  loadNewestMacPin,
  loadNewestPin,
  loadToolchainEntry,
} from './toolchain-entry.ts';
import {
  buildChangedProjectError,
  buildUnconfirmedStepError,
  formatUnconfirmingAnswer,
  isYesAnswer,
} from './unconfirmed-step.ts';

const INSTALL_USAGE = 'bell toolchain install [<pin>]';

// What a run reports that leaves the pin as it is, so it leaves no locked package without a known proof.
const emptyPinChangeReport: UnprovedLockedVersions = { unproved: [], unchecked: [] };

type StoreInstallResult = {
  // As the lockfile of a project holds it, for the target the command names.
  toolchain: LockedCompilerToolchain;
  // false when the store already held the toolchain.
  installed: boolean;
  // null without --proof-kit; installed as for the toolchain.
  proofKit: { installed: boolean; } | null;
};

// The lists hold the locked packages a change of the pin leaves without a known proof.
export type ToolchainInstallResult = StoreInstallResult & UnprovedLockedVersions & {
  // Of the files of the project, the ones the install wrote; none outside a project.
  writtenFileNames: string[];
};

// none while the registry lists none.
type ListedPartState = 'none' | 'not-installed' | 'installed';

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
  context: CommandContext;
  // null for the newest release.
  pin: CompilerPin | null;
  target: CompilerTarget;
  // Of the project.
  lockfile: LockfileFormat2 | null;
}): Promise<BellResult<WantedToolchain>> =>
{
  const loadToolchains = buildRunToolchainLoader(params.context);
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
  const source = {
    compilers: params.context.compilers,
    registry: params.context.registry,
    report: params.context.report,
    toolchain: params.toolchain,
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
      value: { toolchain: params.toolchain, installed: build.value.isBuildDownloaded, proofKit: null },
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
      toolchain: params.toolchain,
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

const formatPinChangeReport = (report: UnprovedLockedVersions, compilerText: string): string =>
{
  return `${LOCKFILE_FILE_NAME} locks packages that are not known to be proved with ${compilerText}:
${listPinChangeLines(report).map((line) => `  ${line}`).join('\n')}
${PIN_CHANGE_EFFECT}`;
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

const buildPinChangeDeclinedError = (wanted: WantedToolchain, answer: string | null): BellError =>
{
  return buildUnconfirmedStepError({
    step: `the change of the pin to ${wanted.pin}`,
    cause: formatUnconfirmingAnswer(answer, 'yes'),
    confirmation: `Run \`${formatInstallCommand(wanted)}\` again at a terminal and answer the question with y.`,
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

  if (params.context.askPerson === null)
  {
    params.context.report({
      kind: 'notice',
      text: formatPinChangeReport(report, formatCompilerText(params.wanted.toolchain.compiler)),
    });

    return { success: true, value: report };
  }

  const answer = await params.context.askPerson(buildPinChangeQuestion(report, params.wanted));

  if (answer === null || !isYesAnswer(answer))
  {
    return { success: false, error: buildPinChangeDeclinedError(params.wanted, answer) };
  }

  return { success: true, value: report };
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
      lockfile: lockToolchains(params.current.lockfile ?? { formatVersion: 2, packages: {} }, params.wanted),
    },
  };
};

const installFrozenToolchain = async (params: {
  context: CommandContext;
  files: ProjectFiles;
  pin: CompilerPin | null;
  target: CompilerTarget;
  isProofKitWanted: boolean;
}): Promise<BellResult<ToolchainInstallResult>> =>
{
  const frozen = findFrozenToolchain(params);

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
    ? { success: true, value: { ...installed.value, ...emptyPinChangeReport, writtenFileNames: [] } }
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

const formatInstallState = (installed: boolean): string =>
{
  return installed ? 'downloaded' : 'in the store already';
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

    const isProofKitWanted = input.options['proof-kit'];

    if (isProofKitWanted && target.value === 'aarch64-darwin')
    {
      return { success: false, error: buildMacProofKitError() };
    }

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
        isProofKitWanted: isProofKitWanted,
      });
    }

    const wanted = await loadWantedToolchain({
      context: context,
      pin: pin.value ?? reviewed?.project.manifest.rattle ?? null,
      target: target.value,
      lockfile: reviewed?.lockfile ?? null,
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
      toolchain: wanted.value.installed,
      isProofKitWanted: isProofKitWanted,
    });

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

    return { success: true, value: { ...installed.value, ...pinChange.value, writtenFileNames: written.value } };
  },
  blocks: (result) =>
  {
    const proofKitRows = result.proofKit === null
      ? []
      : [buildStatusRow({ state: 'done', title: 'Proof kit', detail: formatInstallState(result.proofKit.installed) })];

    return [
      {
        kind: 'status',
        rows: [
          buildStatusRow({
            state: 'done',
            title: formatToolchainText(result.toolchain.compiler),
            detail: formatInstallState(result.installed),
          }),
          ...proofKitRows,
          ...listWrittenFileRows(result.writtenFileNames),
        ],
        body: [],
      },
      ...(result.toolchain.compiler.target === 'aarch64-darwin'
        ? [buildNote('What it builds is tested, not proved')]
        : []),
    ];
  },
};

const loadProofKitState = async (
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
  run: async (_, context) =>
  {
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
  blocks: (result) =>
  {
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
