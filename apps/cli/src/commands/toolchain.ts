import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedTestedToolchain, LockedToolchain } from '@rattlebell/contract/lockfile';
import type { IndexToolchain, RattleRevision, ToolchainIdentity } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import { isDeepStrictEqual } from 'node:util';

import { toArchiveStream } from '@rattlebell/archive/archive-stream';
import { collectResults } from '@rattlebell/contract/errors';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import type { Command, CommandContext } from '../command.ts';
import type { ProjectFiles, ProjectFilesPlan } from '../lib/project-files.ts';
import type { UnprovedLockedVersions } from '../resolve/locked-versions.ts';
import type { ProofKitState } from '../resolve/proof-kit-state.ts';
import type { ProofKitInstallPlan, ProofKitInstallResult } from '../toolchain/proof-kit.ts';
import type { TestedToolchainGrounds, TestedToolchainInstallResult } from '../toolchain/tested-toolchain.ts';

import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { loadNearestProjectFiles, loadProjectFiles, updateProjectFiles } from '../lib/project-files.ts';
import { toListedToolchain } from '../lib/toolchain-store.ts';
import { listUnprovedLockedVersions } from '../resolve/locked-versions.ts';
import { formatUnprovedVersion } from '../resolve/version-refusals.ts';
import { HOST_TOOLCHAIN_TARGET } from '../toolchain/host.ts';
import { installProofKit, loadProofKitState, planProofKitInstall } from '../toolchain/proof-kit.ts';
import { matchLockedToolchain } from '../toolchain/rattle-home.ts';
import {
  formatTestedToolchainGrounds,
  formatToolchainPort,
  installTestedToolchain,
  parseToolchainChoice,
  toLockedTestedToolchain,
  toTestedToolchainGrounds,
} from '../toolchain/tested-toolchain.ts';
import { buildRunDocumentLoader, loadAnsweredLockedVersions } from './install.ts';
import { buildChangedProjectError, buildUnconfirmedStepError } from './unconfirmed-step.ts';

const TESTED_NOT_PROVED_TEXT = 'What it builds is tested, not proved, and never counts as accepted by the platform.';

const INSTALL_USAGE = 'bell toolchain install [<rattle>]';

const RATTLE_HOME_FALLBACK =
  'RATTLE_HOME still works: set it to the folder rattle of a checkout of the Rattle repository in which the compiler was built.';

// What a run reports that leaves the pin as it is, so it leaves no locked package without a known proof.
const emptyPinChangeReport: UnprovedLockedVersions = { unproved: [], unchecked: [] };

type StoreInstallResult = {
  toolchain: LockedToolchain;
  // false when the store already held the toolchain.
  installed: boolean;
  // null without --proof-kit.
  proofKit: ProofKitInstallResult | null;
};

// The lists hold the locked packages a change of the pin leaves without a known proof.
export type ToolchainInstallResult = StoreInstallResult & UnprovedLockedVersions;

type ToolchainLsEntry = {
  rattle: RattleRevision;
  verifiedAt: string;
  installed: boolean;
  proofKit: ProofKitState;
  // null outside a project.
  pinned: boolean | null;
};

const proofKitStateLabels = {
  'none': 'no kit',
  'not-installed': 'kit not installed',
  'installed': 'kit installed',
  'outdated': 'kit outdated',
  'incomplete': 'kit incomplete',
  'unlisted': 'kit unlisted',
} as const satisfies Record<ProofKitState, string>;

const formatInstallState = (installed: boolean): string =>
{
  return installed ? 'Installed' : 'Found in the store';
};

type TestedToolchainLsEntry = LockedTestedToolchain & TestedToolchainGrounds & {
  installed: boolean;
  // null outside a project.
  locked: boolean | null;
};

export type ToolchainLsResult = {
  toolchains: ToolchainLsEntry[];
  testedToolchains: TestedToolchainLsEntry[];
};

// null outside a project, where bell installs into the store and writes no file.
const findNearestProjectFiles = async (cwd: string): Promise<BellResult<ProjectFiles | null>> =>
{
  const files = await loadNearestProjectFiles(cwd);

  return !files.success && files.error.code === 'manifest-not-found' ? { success: true, value: null } : files;
};

const parseRattleArgument = (positionals: string[]): BellResult<RattleRevision | null> =>
{
  if (positionals.length > 1)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `bell toolchain install takes one commit, but got: ${positionals.join(' ')}.`,
        fix: `Run the command again with at most one commit, as \`${INSTALL_USAGE}\` shows.`,
      },
    };
  }

  const text = positionals[0];

  if (text === undefined)
  {
    return { success: true, value: null };
  }

  const rattle = rattleRevisionSchema.safeParse(text);

  if (!rattle.success)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The argument "${text}" is not a commit of Rattle.`,
        fix:
          `Write the full commit of 40 lower-case hex digits, as \`${INSTALL_USAGE}\` shows, or leave it out to take the pinned or the newest toolchain.`,
      },
    };
  }

  return { success: true, value: rattle.data };
};

const buildToolchainNotFoundError = (rattle: RattleRevision | null, newest: IndexToolchain | null): BellError =>
{
  if (newest === null)
  {
    return {
      code: 'toolchain-not-found',
      message: 'The registry has not verified a toolchain of Rattle yet.',
      fix: `Run the command again once the registry lists a toolchain in bell toolchain ls. ${RATTLE_HOME_FALLBACK}`,
    };
  }

  return {
    code: 'toolchain-not-found',
    message: `The registry has verified no toolchain of Rattle ${String(rattle)} for ${HOST_TOOLCHAIN_TARGET}.`,
    fix:
      `Install the newest verified toolchain with \`bell toolchain install ${newest.rattle}\`, or pick another from bell toolchain ls.`,
  };
};

const findIndexToolchain = async (
  context: CommandContext,
  rattle: RattleRevision | null,
): Promise<BellResult<IndexToolchain>> =>
{
  const index = await context.registry.toolchains.listToolchains({});

  if (!index.success)
  {
    return index;
  }

  const hostToolchains = index.value.toolchains.filter((toolchain) => toolchain.target === HOST_TOOLCHAIN_TARGET);
  const newest = hostToolchains[0] ?? null;
  const toolchain = rattle === null ? newest : hostToolchains.find((candidate) => candidate.rattle === rattle) ?? null;

  if (toolchain === null)
  {
    return { success: false, error: buildToolchainNotFoundError(rattle, newest) };
  }

  return { success: true, value: toolchain };
};

const installIntoStore = async (params: {
  context: CommandContext;
  toolchain: LockedToolchain;
  // The size the index lists; null on a frozen install, which reads no index.
  expectedSizeBytes: number | null;
}): Promise<BellResult<boolean>> =>
{
  if (await params.context.toolchains.has(params.toolchain))
  {
    return { success: true, value: false };
  }

  params.context.report({ kind: 'activity', label: 'Downloading the toolchain', progress: null });

  const answer = await params.context.registry.fetchToolchainArchive({
    target: params.toolchain.target,
    rattle: params.toolchain.rattle,
  });

  if (!answer.success)
  {
    return answer;
  }

  const archive = toArchiveStream({
    response: answer.value,
    archiveText: `the toolchain of Rattle ${params.toolchain.rattle} for ${params.toolchain.target}`,
  });

  if (!archive.success)
  {
    return archive;
  }

  const added = await params.context.toolchains.add({
    key: params.toolchain,
    archive: archive.value,
    expectedIntegrity: params.toolchain.integrity,
    expectedSizeBytes: params.expectedSizeBytes,
  });

  if (!added.success)
  {
    return added;
  }

  return { success: true, value: true };
};

const buildIntegrityMismatchError = (locked: LockedToolchain, indexIntegrity: Integrity): BellError =>
{
  return {
    code: 'integrity-mismatch',
    message:
      `${LOCKFILE_FILE_NAME} locks the toolchain of Rattle ${locked.rattle} with the integrity ${locked.integrity}, but the registry lists ${indexIntegrity}.`,
    fix:
      `Check where ${LOCKFILE_FILE_NAME} got its integrity; remove its toolchain entry only once you trust the registry, then run the command again.`,
  };
};

// null when the lockfile locks no toolchain or another commit, or the same integrity.
const findLockedIntegrityMismatch = (locked: LockedToolchain | null, listed: LockedToolchain): BellError | null =>
{
  if (locked === null || locked.rattle !== listed.rattle || locked.integrity === listed.integrity)
  {
    return null;
  }

  return buildIntegrityMismatchError(locked, listed.integrity);
};

// Installs the toolchain the index lists, and the proof kit of the plan, and writes no project file; the caller plans
// the kit first, so a kit the registry lacks refuses before any download, and a refusal of the kit leaves the
// toolchain in the store.
const installListedToolchain = async (params: {
  context: CommandContext;
  indexToolchain: IndexToolchain;
  // null when the lockfile locks no toolchain.
  locked: LockedToolchain | null;
  // null without --proof-kit.
  proofKitPlan: ProofKitInstallPlan | null;
}): Promise<BellResult<StoreInstallResult>> =>
{
  const listed = toListedToolchain(params.indexToolchain);
  const mismatch = findLockedIntegrityMismatch(params.locked, listed);

  if (mismatch !== null)
  {
    return { success: false, error: mismatch };
  }

  const installed = await installIntoStore({
    context: params.context,
    toolchain: listed,
    expectedSizeBytes: params.indexToolchain.sizeBytes,
  });

  if (!installed.success)
  {
    return installed;
  }

  if (params.proofKitPlan === null)
  {
    return { success: true, value: { toolchain: listed, installed: installed.value, proofKit: null } };
  }

  const proofKit = await installProofKit({
    context: params.context,
    toolchain: listed,
    plan: params.proofKitPlan,
  });

  if (!proofKit.success)
  {
    return proofKit;
  }

  return { success: true, value: { toolchain: listed, installed: installed.value, proofKit: proofKit.value } };
};

const isPinChanged = (files: ProjectFiles, toolchain: ToolchainIdentity): boolean =>
{
  return files.project.manifest.rattle !== toolchain.rattle;
};

const loadPinChangeReport = async (params: {
  context: CommandContext;
  // null outside a project.
  files: ProjectFiles | null;
  toolchain: ToolchainIdentity;
}): Promise<UnprovedLockedVersions> =>
{
  const lockfile = params.files?.lockfile ?? null;

  if (params.files === null || lockfile === null || !isPinChanged(params.files, params.toolchain))
  {
    return emptyPinChangeReport;
  }

  const locked = await loadAnsweredLockedVersions({
    loadDocument: buildRunDocumentLoader(params.context),
    lockfile: lockfile,
  });

  return listUnprovedLockedVersions({ locked: locked, toolchain: params.toolchain });
};

const formatPinChangeReport = (report: UnprovedLockedVersions, rattle: RattleRevision): string =>
{
  const unprovedLines = report.unproved.map((unproved) =>
  {
    return `  ${formatPackageDisplayName(unproved.name)} ${formatUnprovedVersion(unproved)}`;
  });
  const uncheckedLines = report.unchecked.map((unchecked) =>
  {
    return `  ${formatPackageDisplayName(unchecked.name)} (unknown, because its index document did not load)`;
  });

  return `${LOCKFILE_FILE_NAME} locks packages that are not known to be proved with Rattle ${rattle}:
${[...unprovedLines, ...uncheckedLines].join('\n')}
The next \`bell install\` moves them to versions proved with that Rattle and fails where there is none. It leaves those of failedProofDependencies and unsafeDependencies as they are, but fails on one of unsafeDependencies that Rattle refused, unless its range holds another version.`;
};

const isYes = (answer: string): boolean =>
{
  return ['y', 'yes'].includes(answer.trim().toLowerCase());
};

const buildPinChangeDeclinedError = (rattle: RattleRevision): BellError =>
{
  return buildUnconfirmedStepError({
    step: `the change of the pin to Rattle ${rattle}`,
    cause: 'the answer was not yes',
    confirmation: `Run \`bell toolchain install ${rattle}\` again at a terminal and answer the question with y.`,
  });
};

// Shows what the change of the pin leaves unproved, and lets a person at a terminal stop it.
const reviewPinChange = async (params: {
  context: CommandContext;
  files: ProjectFiles | null;
  toolchain: ToolchainIdentity;
}): Promise<BellResult<UnprovedLockedVersions>> =>
{
  const report = await loadPinChangeReport(params);

  if (report.unproved.length === 0 && report.unchecked.length === 0)
  {
    return { success: true, value: report };
  }

  const rattle = params.toolchain.rattle;
  params.context.report({ kind: 'notice', text: formatPinChangeReport(report, rattle) });

  if (params.context.askPerson === null)
  {
    return { success: true, value: report };
  }

  const answer = await params.context.askPerson(`Change the pin of the project to Rattle ${rattle}? [y/N]`);

  if (!isYes(answer))
  {
    return { success: false, error: buildPinChangeDeclinedError(rattle) };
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

// A frozen install changes no file and installs what the lockfile locks, without the index.
const findFrozenToolchain = (files: ProjectFiles, rattle: RattleRevision | null): BellResult<LockedToolchain> =>
{
  const match = matchLockedToolchain(files.project.manifest.rattle, files.lockfile?.toolchain);

  if (match.kind === 'not-locked')
  {
    return {
      success: false,
      error: buildFrozenError(`${LOCKFILE_FILE_NAME} locks no toolchain, and a frozen install never writes one.`),
    };
  }

  if (match.kind === 'pin-differs')
  {
    return {
      success: false,
      error: buildFrozenError(
        `${MANIFEST_FILE_NAME} pins Rattle ${match.pin}, but ${LOCKFILE_FILE_NAME} locks ${match.locked.rattle}.`,
      ),
    };
  }

  const locked = match.toolchain;

  if (rattle !== null && rattle !== locked.rattle)
  {
    return {
      success: false,
      error: buildFrozenError(
        `The argument names Rattle ${rattle}, but ${LOCKFILE_FILE_NAME} locks ${locked.rattle}, and a frozen install never changes it.`,
      ),
    };
  }

  return { success: true, value: locked };
};

// null when what the review judged still holds: the pin, and where the pin changes, the locked packages.
const findChangeSinceReview = (params: {
  reviewed: ProjectFiles;
  current: ProjectFiles;
  toolchain: ToolchainIdentity;
}): string | null =>
{
  if (params.current.project.manifest.rattle !== params.reviewed.project.manifest.rattle)
  {
    return `${MANIFEST_FILE_NAME} holds another pin`;
  }

  if (!isPinChanged(params.reviewed, params.toolchain))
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
  toolchain: LockedToolchain;
}): BellResult<ProjectFilesPlan> =>
{
  const change = findChangeSinceReview(params);

  if (change !== null)
  {
    return {
      success: false,
      error: buildChangedProjectError({
        shown: 'The packages the new pin leaves unproved',
        change: change,
        fix:
          `Run \`bell toolchain install ${params.toolchain.rattle}\` again; the toolchain is in the store already, so it downloads nothing.`,
      }),
    };
  }

  const mismatch = findLockedIntegrityMismatch(params.current.lockfile?.toolchain ?? null, params.toolchain);

  if (mismatch !== null)
  {
    return { success: false, error: mismatch };
  }

  return {
    success: true,
    value: {
      manifest: { ...params.current.project.manifest, rattle: params.toolchain.rattle },
      lockfile: {
        ...(params.current.lockfile ?? { formatVersion: 1, packages: {} }),
        toolchain: params.toolchain,
      },
    },
  };
};

const formatTestedInstall = (result: TestedToolchainInstallResult): string =>
{
  const toolchain = result.testedToolchain;

  return [
    `${
      formatInstallState(result.installed)
    }: the tested toolchain of Rattle ${toolchain.rattle} for ${toolchain.target}, from the port ${
      formatToolchainPort(toolchain.port)
    }.`,
    TESTED_NOT_PROVED_TEXT,
    ...(result.grounds === null ? [] : formatTestedToolchainGrounds(result.grounds)),
  ].join('\n');
};

export const toolchainInstallCommand: Command<
  'toolchain install',
  ToolchainInstallResult | TestedToolchainInstallResult
> = {
  run: async (input, context) =>
  {
    const choice = parseToolchainChoice(input.options.target);

    if (!choice.success)
    {
      return choice;
    }

    if (choice.value.kind === 'tested' && input.options['proof-kit'])
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message:
            `A tested toolchain for ${choice.value.target} has no proof kit: bell check runs on x86-64 Linux alone.`,
          fix:
            'Leave out --proof-kit to install the tested toolchain, or leave out --target to install the verified one with its kit.',
        },
      };
    }

    const rattle = parseRattleArgument(input.positionals);

    if (!rattle.success)
    {
      return rattle;
    }

    const files = await findNearestProjectFiles(context.cwd);

    if (!files.success)
    {
      return files;
    }

    const isFrozen = isLockfileFrozen(input.options['frozen-lockfile'], context.env);

    if (choice.value.kind === 'tested')
    {
      return installTestedToolchain({
        context: context,
        target: choice.value.target,
        rattle: rattle.value,
        project: files.value === null
          ? null
          : {
            folderPath: files.value.project.folderPath,
            pin: files.value.project.manifest.rattle,
            lockfile: files.value.lockfile,
          },
        isFrozen: isFrozen,
      });
    }

    if (files.value !== null && isFrozen)
    {
      const frozen = findFrozenToolchain(files.value, rattle.value);

      if (!frozen.success)
      {
        return frozen;
      }

      if (!input.options['proof-kit'])
      {
        const installed = await installIntoStore({
          context: context,
          toolchain: frozen.value,
          expectedSizeBytes: null,
        });

        if (!installed.success)
        {
          return installed;
        }

        return {
          success: true,
          value: {
            toolchain: frozen.value,
            installed: installed.value,
            proofKit: null,
            ...emptyPinChangeReport,
          },
        };
      }

      const frozenIndexToolchain = await findIndexToolchain(context, frozen.value.rattle);

      if (!frozenIndexToolchain.success)
      {
        return frozenIndexToolchain;
      }

      const frozenProofKitPlan = await planProofKitInstall({
        proofKits: context.proofKits,
        indexToolchain: frozenIndexToolchain.value,
      });

      if (!frozenProofKitPlan.success)
      {
        return frozenProofKitPlan;
      }

      const installed = await installListedToolchain({
        context: context,
        indexToolchain: frozenIndexToolchain.value,
        locked: frozen.value,
        proofKitPlan: frozenProofKitPlan.value,
      });

      return installed.success
        ? { success: true, value: { ...installed.value, ...emptyPinChangeReport } }
        : installed;
    }

    const wanted = rattle.value ?? files.value?.project.manifest.rattle ?? null;
    const indexToolchain = await findIndexToolchain(context, wanted);

    if (!indexToolchain.success)
    {
      return indexToolchain;
    }

    const proofKitPlan: BellResult<ProofKitInstallPlan | null> = input.options['proof-kit']
      ? await planProofKitInstall({
        proofKits: context.proofKits,
        indexToolchain: indexToolchain.value,
      })
      : { success: true, value: null };

    if (!proofKitPlan.success)
    {
      return proofKitPlan;
    }

    const pinChange = await reviewPinChange({
      context: context,
      files: files.value,
      toolchain: indexToolchain.value,
    });

    if (!pinChange.success)
    {
      return pinChange;
    }

    const installed = await installListedToolchain({
      context: context,
      indexToolchain: indexToolchain.value,
      locked: files.value?.lockfile?.toolchain ?? null,
      proofKitPlan: proofKitPlan.value,
    });

    if (!installed.success)
    {
      return installed;
    }

    if (files.value !== null)
    {
      const reviewed = files.value;

      const saved = await updateProjectFiles({
        loadInputs: () => loadProjectFiles(reviewed.project.folderPath),
        prepareUpdate: (current) =>
        {
          return Promise.resolve(planProjectToolchain({
            reviewed: reviewed,
            current: current,
            toolchain: installed.value.toolchain,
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
    if ('testedToolchain' in result)
    {
      return formatTestedInstall(result);
    }

    const toolchainState = formatInstallState(result.installed);
    const toolchainText = `the toolchain of Rattle ${result.toolchain.rattle} for ${result.toolchain.target}`;

    if (result.proofKit === null)
    {
      return `${toolchainState}: ${toolchainText}.`;
    }

    if (result.installed === result.proofKit.installed)
    {
      return `${toolchainState}: ${toolchainText}, and its proof kit.`;
    }

    return `${toolchainState}: ${toolchainText}.\n${formatInstallState(result.proofKit.installed)}: its proof kit.`;
  },
};

const formatVerifiedToolchains = (toolchains: ToolchainLsEntry[]): string =>
{
  if (toolchains.length === 0)
  {
    return 'The registry has not verified a toolchain of Rattle yet.';
  }

  return toolchains.map((toolchain) =>
  {
    const columns = [
      toolchain.rattle,
      toolchain.verifiedAt.slice(0, 'YYYY-MM-DD'.length),
      toolchain.installed ? 'installed' : 'not installed',
      proofKitStateLabels[toolchain.proofKit],
    ];

    if (toolchain.pinned !== null)
    {
      columns.push(toolchain.pinned ? 'pinned' : '');
    }

    return columns.join('  ').trimEnd();
  }).join('\n');
};

const TESTED_LIST_HEADING =
  'Tested toolchains, each from a port of Rattle. What they build is tested, not proved, and never counts as accepted:';

const formatTestedLsEntry = (toolchain: TestedToolchainLsEntry): string =>
{
  const columns = [
    toolchain.rattle,
    toolchain.publishedAt.slice(0, 'YYYY-MM-DD'.length),
    toolchain.target,
    toolchain.installed ? 'installed' : 'not installed',
    ...(toolchain.locked === true ? ['locked'] : []),
  ];

  return [
    columns.join('  '),
    `  Port: ${formatToolchainPort(toolchain.port)}.`,
    ...formatTestedToolchainGrounds(toolchain).map((line) => `  ${line}`),
  ].join('\n');
};

export const toolchainLsCommand: Command<'toolchain ls', ToolchainLsResult> = {
  run: async (_, context) =>
  {
    const files = await findNearestProjectFiles(context.cwd);

    if (!files.success)
    {
      return files;
    }

    const index = await context.registry.toolchains.listToolchains({});

    if (!index.success)
    {
      return index;
    }

    const pin = files.value?.project.manifest.rattle ?? null;
    const hostToolchains = index.value.toolchains.filter((toolchain) => toolchain.target === HOST_TOOLCHAIN_TARGET);
    const entries = await Promise.all(hostToolchains.map(async (toolchain): Promise<BellResult<ToolchainLsEntry>> =>
    {
      const key = toListedToolchain(toolchain);
      const proofKit = await loadProofKitState({
        proofKits: context.proofKits,
        toolchain: key,
        listedIntegrity: toolchain.proofKit?.integrity ?? null,
      });

      if (!proofKit.success)
      {
        return proofKit;
      }

      const entry: ToolchainLsEntry = {
        rattle: toolchain.rattle,
        verifiedAt: toolchain.verifiedAt,
        installed: await context.toolchains.has(key),
        proofKit: proofKit.value,
        pinned: files.value === null ? null : toolchain.rattle === pin,
      };

      return { success: true, value: entry };
    }));
    const toolchains = collectResults(entries);

    if (!toolchains.success)
    {
      return toolchains;
    }

    const locked = files.value?.lockfile?.testedToolchain;
    const testedToolchains = await Promise.all(
      index.value.testedToolchains.map(async (toolchain): Promise<TestedToolchainLsEntry> =>
      {
        const key = toLockedTestedToolchain(toolchain);

        return {
          ...key,
          ...toTestedToolchainGrounds(toolchain),
          installed: await context.testedToolchains.has(key),
          locked: files.value === null
            ? null
            : locked?.target === key.target && locked.rattle === key.rattle && locked.integrity === key.integrity,
        };
      }),
    );

    return { success: true, value: { toolchains: toolchains.value, testedToolchains: testedToolchains } };
  },
  text: (result) =>
  {
    const verifiedText = formatVerifiedToolchains(result.toolchains);

    if (result.testedToolchains.length === 0)
    {
      return verifiedText;
    }

    return [verifiedText, '', TESTED_LIST_HEADING, ...result.testedToolchains.map(formatTestedLsEntry)].join('\n');
  },
};
