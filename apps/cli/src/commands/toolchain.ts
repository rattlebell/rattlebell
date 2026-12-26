import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import type { Command, CommandContext, PersonQuestion } from '../command.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { RichText, StatusRow } from '../output/blocks.ts';
import type { UnprovedLockedVersions } from '../resolve/locked-versions.ts';
import type { PinnableToolchain } from '../resolve/toolchain-lock.ts';

import { isDeepStrictEqual } from 'node:util';

import { formatCompilerText, parseCompilerPin } from '@rattlebell/contract/compilers';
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
import { listUnprovedLockedVersions } from '../resolve/locked-versions.ts';
import {
  addListedProofKit,
  findLockedToolchain,
  listPinnableToolchains,
  NO_TOOLCHAIN_LISTED_TEXT,
  toLockedToolchain,
} from '../resolve/toolchain-lock.ts';
import { formatUnprovedVersion } from '../resolve/version-refusals.ts';
import { installBuildToolchain, installProofToolchain } from '../toolchain/project-toolchain.ts';
import { buildRunDocumentLoader, loadAnsweredLockedVersions } from './install.ts';
import { buildRunToolchainLoader, loadNewestPin, loadToolchainEntry } from './toolchain-entry.ts';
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
  // As the lockfile of a project holds it.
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
  'none': 'none',
  'not-installed': 'not installed',
  'installed': 'installed',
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

type WantedToolchain = {
  pin: CompilerPin;
  toolchain: LockedCompilerToolchain;
};

// What the project locks for the pin stays, but takes a proof kit it had none of.
const loadWantedToolchain = async (params: {
  context: CommandContext;
  // null for the newest release.
  pin: CompilerPin | null;
  // Of the project, for whichever pin.
  locked: LockedCompilerToolchain | null;
}): Promise<BellResult<WantedToolchain>> =>
{
  const loadToolchains = buildRunToolchainLoader(params.context);
  const pin: BellResult<CompilerPin> = params.pin === null
    ? await loadNewestPin(loadToolchains)
    : { success: true, value: params.pin };

  if (!pin.success)
  {
    return pin;
  }

  const entry = await loadToolchainEntry({
    pin: pin.value,
    // The newest release takes the hashes the registry lists, whatever the project locks.
    locked: params.pin === null ? null : params.locked,
    loadToolchains: loadToolchains,
  });

  if (!entry.success)
  {
    return entry;
  }

  if (entry.value.proofKitIntegrity !== null)
  {
    return { success: true, value: { pin: pin.value, toolchain: entry.value } };
  }

  const toolchains = await loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const completed = addListedProofKit(entry.value, toolchains.value);

  return completed.success ? { success: true, value: { pin: pin.value, toolchain: completed.value } } : completed;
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

const buildPinChangeDeclinedError = (pin: CompilerPin, answer: string | null): BellError =>
{
  return buildUnconfirmedStepError({
    step: `the change of the pin to ${pin}`,
    cause: formatUnconfirmingAnswer(answer, 'yes'),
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
    return { success: false, error: buildPinChangeDeclinedError(params.wanted.pin, answer) };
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

  if (findLockedToolchain(locked, manifestPin) === null)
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
  if (params.current.project.manifest.rattle !== params.reviewed.project.manifest.rattle)
  {
    return `${MANIFEST_FILE_NAME} holds another pin`;
  }

  // Another run may have locked the same toolchain meanwhile, which changes nothing.
  const currentToolchain = getLockedToolchain(params.current);
  const isToolchainKept = isDeepStrictEqual(currentToolchain, getLockedToolchain(params.reviewed))
    || isDeepStrictEqual(currentToolchain, params.wanted.toolchain);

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

// Sets the pin and the locked toolchain alone.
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
        fix:
          `Run \`bell toolchain install ${params.wanted.pin}\` again; the toolchain is in the store already, so it downloads nothing.`,
      }),
    };
  }

  return {
    success: true,
    value: {
      manifest: { ...params.current.project.manifest, rattle: params.wanted.pin },
      lockfile: {
        ...(params.current.lockfile ?? { formatVersion: 2, packages: {} }),
        toolchain: params.wanted.toolchain,
      },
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
    ? { success: true, value: { ...installed.value, ...emptyPinChangeReport, writtenFileNames: [] } }
    : installed;
};

const saveProjectToolchain = async (
  reviewed: ProjectFiles,
  wanted: WantedToolchain,
): Promise<BellResult<string[]>> =>
{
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

  const hasNewPin = isPinChanged(saved.value.previous, wanted.pin);

  return {
    success: true,
    value: [
      ...(hasNewPin ? [MANIFEST_FILE_NAME] : []),
      ...(saved.value.lockfileChanged ? [LOCKFILE_FILE_NAME] : []),
    ],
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

    const written: BellResult<string[]> = reviewed === null
      ? { success: true, value: [] }
      : await saveProjectToolchain(reviewed, wanted.value);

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
            title: formatCompilerText(result.toolchain.compiler),
            detail: formatInstallState(result.installed),
          }),
          ...proofKitRows,
          ...listWrittenFileRows(result.writtenFileNames),
        ],
        body: [],
      },
    ];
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

    return [
      {
        kind: 'table',
        header: ['Toolchain', 'State', 'Proof kit'],
        rows: result.toolchains.map((toolchain): RichText[] =>
        {
          const cells: RichText[] = [
            toolchain.pin,
            toolchain.installed ? 'installed' : 'not installed',
            proofKitStateLabels[toolchain.proofKit],
          ];

          return toolchain.pinned === true
            ? [...cells, [{ role: 'done', text: 'pinned by this project' }]]
            : cells;
        }),
      },
    ];
  },
};
