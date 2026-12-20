import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { IndexToolchain, RattleRevision } from '@rattlebell/contract/toolchains';
import type { Integrity } from '@rattlebell/contract/versions';

import { Readable } from 'node:stream';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import type { Command, CommandContext } from '../command.ts';
import type { Project } from '../lib/project.ts';

import { isLockfileFrozen } from '../lib/frozen-lockfile.ts';
import { loadLockfile, saveLockfile } from '../lib/lockfile.ts';
import { loadProject, saveManifest } from '../lib/project.ts';
import { HOST_TOOLCHAIN_TARGET, matchLockedToolchain } from '../toolchain/rattle-home.ts';

const INSTALL_USAGE = 'bell toolchain install [<rattle>]';

const RATTLE_HOME_FALLBACK =
  'RATTLE_HOME still works: set it to the folder rattle of a checkout of the Rattle repository in which the compiler was built.';

export type ToolchainInstallResult = {
  toolchain: LockedToolchain;
  // false when the store already held the toolchain.
  installed: boolean;
};

type ToolchainLsEntry = {
  rattle: RattleRevision;
  verifiedAt: string;
  installed: boolean;
  // null outside a project.
  pinned: boolean | null;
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

  const body = answer.value.body;

  if (body === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: `The registry answered the toolchain of Rattle ${params.toolchain.rattle} with no archive.`,
        fix: 'Run the command again; if it fails again, the registry is at fault.',
      },
    };
  }

  const added = await params.context.toolchains.add({
    key: params.toolchain,
    archive: Readable.fromWeb(body),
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

      const installed = await installIntoStore({ context: context, toolchain: frozen.value, expectedSizeBytes: null });

      if (!installed.success)
      {
        return installed;
      }

      return { success: true, value: { toolchain: frozen.value, installed: installed.value } };
    }

    const wanted = rattle.value ?? files.value?.project.manifest.rattle ?? null;
    const indexToolchain = await findIndexToolchain(context, wanted);

    if (!indexToolchain.success)
    {
      return indexToolchain;
    }

    const toolchain: LockedToolchain = {
      rattle: indexToolchain.value.rattle,
      target: indexToolchain.value.target,
      integrity: indexToolchain.value.integrity,
    };
    const locked = files.value?.lockfile?.toolchain;

    if (locked !== undefined && locked.rattle === toolchain.rattle && locked.integrity !== toolchain.integrity)
    {
      return { success: false, error: buildIntegrityMismatchError(locked, toolchain.integrity) };
    }

    const installed = await installIntoStore({
      context: context,
      toolchain: toolchain,
      expectedSizeBytes: indexToolchain.value.sizeBytes,
    });

    if (!installed.success)
    {
      return installed;
    }

    if (files.value !== null)
    {
      const saved = await saveProjectToolchain({ files: files.value, rattle: rattle.value, toolchain: toolchain });

      if (!saved.success)
      {
        return saved;
      }
    }

    return { success: true, value: { toolchain: toolchain, installed: installed.value } };
  },
  text: (result) =>
  {
    const state = result.installed ? 'Installed' : 'Found in the store';

    return `${state}: the toolchain of Rattle ${result.toolchain.rattle} for ${result.toolchain.target}.`;
  },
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
    const toolchains = await Promise.all(hostToolchains.map(async (toolchain): Promise<ToolchainLsEntry> =>
    {
      return {
        rattle: toolchain.rattle,
        verifiedAt: toolchain.verifiedAt,
        installed: await context.toolchains.has({
          rattle: toolchain.rattle,
          target: toolchain.target,
          integrity: toolchain.integrity,
        }),
        pinned: files.value === null ? null : toolchain.rattle === pin,
      };
    }));

    return { success: true, value: { toolchains: toolchains } };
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
      ];

      if (toolchain.pinned !== null)
      {
        columns.push(toolchain.pinned ? 'pinned' : '');
      }

      return columns.join('  ').trimEnd();
    }).join('\n');
  },
};
