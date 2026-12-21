import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { IndexToolchain, RattleRevision } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import type { Command, CommandContext } from '../command.ts';
import type { Project } from '../lib/project.ts';
import type { ProofKitState } from '../resolve/proof-kit-state.ts';
import type { ProofKitInstallPlan, ProofKitInstallResult } from '../toolchain/proof-kit.ts';

import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { loadLockfile, saveLockfile } from '../lib/lockfile.ts';
import { loadProject, saveManifest } from '../lib/project.ts';
import { toArchiveStream } from '../lib/registry.ts';
import { installProofKit, loadProofKitState, planProofKitInstall } from '../toolchain/proof-kit.ts';
import { HOST_TOOLCHAIN_TARGET, matchLockedToolchain } from '../toolchain/rattle-home.ts';

const INSTALL_USAGE = 'bell toolchain install [<rattle>]';

const RATTLE_HOME_FALLBACK =
  'RATTLE_HOME still works: set it to the folder rattle of a checkout of the Rattle repository in which the compiler was built.';

export type ToolchainInstallResult = {
  toolchain: LockedToolchain;
  // false when the store already held the toolchain.
  installed: boolean;
  // null without --proof-kit.
  proofKit: ProofKitInstallResult | null;
};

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

export type ToolchainLsResult = {
  toolchains: ToolchainLsEntry[];
};

type ProjectFiles = {
  project: Project;
  lockfile: Lockfile | null;
};

// null outside a project, where bell installs into the store and writes no file.
const loadProjectFiles = async (cwd: string): Promise<BellResult<ProjectFiles | null>> =>
{
  const project = await loadProject(cwd);

  if (!project.success)
  {
    return project.error.code === 'manifest-not-found' ? { success: true, value: null } : project;
  }

  const lockfile = await loadLockfile(project.value.folderPath);

  if (!lockfile.success)
  {
    return lockfile;
  }

  return { success: true, value: { project: project.value, lockfile: lockfile.value } };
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

const toListedToolchain = (indexToolchain: IndexToolchain): LockedToolchain =>
{
  return { rattle: indexToolchain.rattle, target: indexToolchain.target, integrity: indexToolchain.integrity };
};

// Installs the toolchain the index lists, and the proof kit of the plan, and writes no project file; the caller plans
// the kit first, so a kit the registry lacks refuses before any download, and a refusal of the kit leaves the
// toolchain in the store.
const installListedToolchain = async (params: {
  context: CommandContext;
  listed: LockedToolchain;
  listedSizeBytes: number;
  // null when the lockfile locks no toolchain.
  locked: LockedToolchain | null;
  // null without --proof-kit.
  proofKitPlan: ProofKitInstallPlan | null;
}): Promise<BellResult<ToolchainInstallResult>> =>
{
  const mismatch = findLockedIntegrityMismatch(params.locked, params.listed);

  if (mismatch !== null)
  {
    return { success: false, error: mismatch };
  }

  const installed = await installIntoStore({
    context: params.context,
    toolchain: params.listed,
    expectedSizeBytes: params.listedSizeBytes,
  });

  if (!installed.success)
  {
    return installed;
  }

  if (params.proofKitPlan === null)
  {
    return { success: true, value: { toolchain: params.listed, installed: installed.value, proofKit: null } };
  }

  const proofKit = await installProofKit({
    context: params.context,
    toolchain: params.listed,
    plan: params.proofKitPlan,
  });

  if (!proofKit.success)
  {
    return proofKit;
  }

  return { success: true, value: { toolchain: params.listed, installed: installed.value, proofKit: proofKit.value } };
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

const saveProjectToolchain = async (params: {
  files: ProjectFiles;
  rattle: RattleRevision | null;
  toolchain: LockedToolchain;
}): Promise<BellResult<null>> =>
{
  const pin = params.files.project.manifest.rattle;

  if (pin === null || (params.rattle !== null && params.rattle !== pin))
  {
    const saved = await saveManifest({
      folderPath: params.files.project.folderPath,
      manifest: { ...params.files.project.manifest, rattle: params.toolchain.rattle },
    });

    if (!saved.success)
    {
      return saved;
    }
  }

  const lockfile: Lockfile = { ...(params.files.lockfile ?? { formatVersion: 1, packages: {} }) };
  lockfile.toolchain = params.toolchain;

  return saveLockfile({ projectFolderPath: params.files.project.folderPath, lockfile: lockfile });
};

export const toolchainInstallCommand: Command<'toolchain install', ToolchainInstallResult> = {
  run: async (input, context) =>
  {
    const rattle = parseRattleArgument(input.positionals);

    if (!rattle.success)
    {
      return rattle;
    }

    const files = await loadProjectFiles(context.cwd);

    if (!files.success)
    {
      return files;
    }

    if (files.value !== null && isLockfileFrozen(input.options['frozen-lockfile'], context.env))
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

        return { success: true, value: { toolchain: frozen.value, installed: installed.value, proofKit: null } };
      }

      const frozenIndexToolchain = await findIndexToolchain(context, frozen.value.rattle);

      if (!frozenIndexToolchain.success)
      {
        return frozenIndexToolchain;
      }

      const frozenListed = toListedToolchain(frozenIndexToolchain.value);
      const frozenProofKitPlan = await planProofKitInstall({
        proofKits: context.proofKits,
        toolchain: frozenListed,
        indexToolchain: frozenIndexToolchain.value,
      });

      if (!frozenProofKitPlan.success)
      {
        return frozenProofKitPlan;
      }

      return installListedToolchain({
        context: context,
        listed: frozenListed,
        listedSizeBytes: frozenIndexToolchain.value.sizeBytes,
        locked: frozen.value,
        proofKitPlan: frozenProofKitPlan.value,
      });
    }

    const wanted = rattle.value ?? files.value?.project.manifest.rattle ?? null;
    const indexToolchain = await findIndexToolchain(context, wanted);

    if (!indexToolchain.success)
    {
      return indexToolchain;
    }

    const listed = toListedToolchain(indexToolchain.value);
    const proofKitPlan: BellResult<ProofKitInstallPlan | null> = input.options['proof-kit']
      ? await planProofKitInstall({
        proofKits: context.proofKits,
        toolchain: listed,
        indexToolchain: indexToolchain.value,
      })
      : { success: true, value: null };

    if (!proofKitPlan.success)
    {
      return proofKitPlan;
    }

    const installed = await installListedToolchain({
      context: context,
      listed: listed,
      listedSizeBytes: indexToolchain.value.sizeBytes,
      locked: files.value?.lockfile?.toolchain ?? null,
      proofKitPlan: proofKitPlan.value,
    });

    if (!installed.success)
    {
      return installed;
    }

    if (files.value !== null)
    {
      const saved = await saveProjectToolchain({
        files: files.value,
        rattle: rattle.value,
        toolchain: installed.value.toolchain,
      });

      if (!saved.success)
      {
        return saved;
      }
    }

    return installed;
  },
  text: (result) =>
  {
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

// The first failure in the order of the index.
const gatherToolchainLsEntries = (entries: BellResult<ToolchainLsEntry>[]): BellResult<ToolchainLsEntry[]> =>
{
  const toolchains: ToolchainLsEntry[] = [];

  for (const entry of entries)
  {
    if (!entry.success)
    {
      return entry;
    }

    toolchains.push(entry.value);
  }

  return { success: true, value: toolchains };
};

export const toolchainLsCommand: Command<'toolchain ls', ToolchainLsResult> = {
  run: async (_, context) =>
  {
    const files = await loadProjectFiles(context.cwd);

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
    const toolchains = gatherToolchainLsEntries(entries);

    if (!toolchains.success)
    {
      return toolchains;
    }

    return { success: true, value: { toolchains: toolchains.value } };
  },
  text: (result) =>
  {
    if (result.toolchains.length === 0)
    {
      return 'The registry has not verified a toolchain of Rattle yet.';
    }

    return result.toolchains.map((toolchain) =>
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
  },
};
