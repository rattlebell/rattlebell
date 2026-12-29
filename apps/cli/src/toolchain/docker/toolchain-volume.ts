import { stat } from 'node:fs/promises';
import { sep } from 'node:path';

import type { ChildProcessLineReporter, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { ImagePull } from '../host.ts';
import type { DockerCall, DockerCommand } from './client.ts';
import type { OpeningBound } from './start.ts';

import { runNotingInterrupt } from '@rattlebell/child-process/interrupt';

import { attemptFileSystemCall } from '../../lib/file-system.ts';
import { runInClaimedFolder } from '../../lib/folder-claim.ts';
import { buildFolderDigest, removeDockerContainer, runDockerCommand } from './client.ts';
import { dockerTaskOutcomeToError } from './faults.ts';
import { compilerContainerFolders, planDockerCopy } from './run.ts';
import { getOpeningTimeoutMs } from './start.ts';

// Each volume of bell carries it, with the path of the toolchain folder as its value, so a person finds them all by it.
const TOOLCHAIN_LABEL = 'com.rattlebell.toolchain';

// Beside it, with the identity of the folder the volume was copied from. A toolchain that is installed again has the
// same path, and its volumes the same names.
const FOLDER_IDENTITY_LABEL = 'com.rattlebell.toolchain-identity';

// The engine answers for a volume within a second, and takes longer to delete one of gigabytes.
const volumeCommandTimeout: ChildProcessTimeout = { afterMs: 120_000, graceMs: 1000 };

type ToolchainVolumeNames = {
  toolchain: string;
  // An empty volume, made once the copy is whole. Without it, the other one may hold a part of the toolchain.
  whole: string;
};

export const buildToolchainVolumeNames = (toolchainFolderPath: string): ToolchainVolumeNames =>
{
  const name = `rattlebell-toolchain-${buildFolderDigest(toolchainFolderPath)}`;

  return { toolchain: name, whole: `${name}-whole` };
};

// Neither part by itself tells a folder from one made again at the same path: Linux may give the inode again, and
// Windows gives the birth time again within 15 seconds.
const loadFolderIdentity = (folderPath: string): Promise<BellResult<string>> =>
{
  return attemptFileSystemCall({
    action: 'read the identity of',
    path: folderPath,
    call: async () =>
    {
      const stats = await stat(folderPath, { bigint: true });

      return `${stats.ino}-${stats.birthtimeNs}`;
    },
  });
};

type ToolchainVolumeParams = DockerCall & {
  toolchainFolderPath: string;
  // Of the container that takes the copy and never runs.
  image: string;
  imagePull: ImagePull;
  // null for a run that may wait for a copy.
  openingBound: OpeningBound | null;
  // Whether an interrupt came before this work, which then starts nothing; null for a command that one simply ends.
  isInterrupted: (() => boolean) | null;
  // Called before a copy, which takes from seconds to minutes; never where the volume stands.
  reportCopy: () => void;
  onLine: ChildProcessLineReporter;
};

type VolumeWork = ToolchainVolumeParams & {
  names: ToolchainVolumeNames;
  // Read before the copy, so a folder that is replaced meanwhile leads to a new copy.
  folderIdentity: string;
  isInterrupted: () => boolean;
};

type DockerStep = DockerCommand & {
  // null where the disk or the network alone says how long it takes.
  timeout: ChildProcessTimeout | null;
};

// Answers what the step wrote on stdout. A SIGINT ends the work as an error, whatever the docker client made of it.
const runDockerStep = async (work: VolumeWork, step: DockerStep): Promise<BellResult<string[]>> =>
{
  const end = work.isInterrupted() ? null : await runDockerCommand({ ...work, timeout: step.timeout }, step);
  const error = dockerTaskOutcomeToError({
    task: 'toolchain-copy',
    dockerCommandName: step.name,
    outcome: end === null || work.isInterrupted() ? { kind: 'killed', signal: 'SIGINT' } : end.outcome,
    errorLines: end?.errorLines ?? [],
    commandText: work.commandText,
    platform: work.platform,
  });

  return error === null ? { success: true, value: end?.outputLines ?? [] } : { success: false, error: error };
};

const loadVolumeWholeness = async (work: VolumeWork): Promise<BellResult<boolean>> =>
{
  const volumeNames = await runDockerStep(work, {
    name: 'volume ls',
    arguments: ['--quiet', '--filter', `label=${FOLDER_IDENTITY_LABEL}=${work.folderIdentity}`],
    timeout: {
      ...volumeCommandTimeout,
      afterMs: getOpeningTimeoutMs(volumeCommandTimeout.afterMs, work.openingBound),
    },
  });

  return volumeNames.success
    ? {
      success: true,
      value: volumeNames.value.includes(work.names.toolchain) && volumeNames.value.includes(work.names.whole),
    }
    : volumeNames;
};

const getCopyContainerName = (names: ToolchainVolumeNames): string =>
{
  return `${names.toolchain}-copy`;
};

const removeCopyContainer = (work: VolumeWork): Promise<boolean> =>
{
  return removeDockerContainer({ ...work, containerName: getCopyContainerName(work.names) });
};

// The mark goes first, so a removal that ends in between leaves no volume that counts as whole. Docker passes over what
// is not there.
const planVolumeRemoval = (names: ToolchainVolumeNames): DockerStep =>
{
  return {
    name: 'volume rm',
    arguments: ['--force', names.whole, names.toolchain],
    timeout: volumeCommandTimeout,
  };
};

const planVolumeCreation = (work: VolumeWork, volumeName: string): DockerStep =>
{
  return {
    name: 'volume create',
    arguments: [
      '--label',
      `${TOOLCHAIN_LABEL}=${work.toolchainFolderPath}`,
      '--label',
      `${FOLDER_IDENTITY_LABEL}=${work.folderIdentity}`,
      volumeName,
    ],
    timeout: volumeCommandTimeout,
  };
};

const fillVolume = async (work: VolumeWork): Promise<BellError | null> =>
{
  const containerName = getCopyContainerName(work.names);
  const containerFolderPath = compilerContainerFolders.toolchainFolderPath;
  const steps: DockerStep[] = [
    planVolumeRemoval(work.names),
    planVolumeCreation(work, work.names.toolchain),
    {
      name: 'create',
      arguments: planDockerCopy({
        image: work.image,
        imagePull: work.imagePull,
        containerName: containerName,
        mount: {
          kind: 'volume',
          volumeName: work.names.toolchain,
          containerPath: containerFolderPath,
          isReadOnly: false,
        },
      }),
      timeout: null,
    },
    {
      name: 'cp',
      // The dot copies what the folder holds, and not the folder itself.
      arguments: [`${work.toolchainFolderPath}${sep}.`, `${containerName}:${containerFolderPath}/`],
      timeout: null,
    },
  ];

  for (const step of steps)
  {
    const end = await runDockerStep(work, step);

    if (!end.success)
    {
      return end.error;
    }
  }

  await removeCopyContainer(work);

  const marked = await runDockerStep(work, planVolumeCreation(work, work.names.whole));

  return marked.success ? null : marked.error;
};

// Copies the toolchain, or leaves neither a container nor a volume of it. What a killed bell left goes first.
const copyToolchain = async (work: VolumeWork): Promise<BellError | null> =>
{
  work.reportCopy();
  await removeCopyContainer(work);

  const error = await fillVolume(work);

  if (error !== null)
  {
    await removeCopyContainer(work);

    // The error says what went wrong, and the next copy removes what stays here.
    const removal = planVolumeRemoval(work.names);

    await runDockerCommand({ ...work, timeout: removal.timeout }, removal);
  }

  return error;
};

const copyMissingToolchain = async (work: VolumeWork): Promise<BellResult<null>> =>
{
  // Another bell may have made the copy since the first look.
  const wholeness = await loadVolumeWholeness(work);

  if (!wholeness.success)
  {
    return wholeness;
  }

  const error = wholeness.value ? null : await copyToolchain(work);

  return error === null ? { success: true, value: null } : { success: false, error: error };
};

// Null once the volume of the toolchain folder holds the whole toolchain, which it does from its first copy on, until
// another folder stands at the path. A run with a bound on its opening makes no copy.
export const prepareToolchainVolume = async (params: ToolchainVolumeParams): Promise<BellError | null> =>
{
  const folderIdentity = await loadFolderIdentity(params.toolchainFolderPath);

  if (!folderIdentity.success)
  {
    return folderIdentity.error;
  }

  return runNotingInterrupt(async (isInterrupted) =>
  {
    const work: VolumeWork = {
      ...params,
      names: buildToolchainVolumeNames(params.toolchainFolderPath),
      folderIdentity: folderIdentity.value,
      isInterrupted: () => isInterrupted() || params.isInterrupted?.() === true,
    };
    const wholeness = await loadVolumeWholeness(work);

    if (!wholeness.success)
    {
      return wholeness.error;
    }

    if (wholeness.value)
    {
      return null;
    }

    if (params.openingBound !== null)
    {
      return params.openingBound.copyRefusal;
    }

    const copied = await runInClaimedFolder({
      folderPath: params.toolchainFolderPath,
      held: {
        code: 'toolchain-busy',
        holderClause: 'Another bell copies the toolchain into its Docker volume',
        rerunText: `\`${params.commandText}\``,
      },
      run: () => copyMissingToolchain(work),
    });

    return copied.success ? null : copied.error;
  });
};
