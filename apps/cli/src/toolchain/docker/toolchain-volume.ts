import { sep } from 'node:path';

import type { ChildProcessLineReporter, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { ImagePull } from '../host.ts';
import type { DockerCall } from './client.ts';
import type { DockerCommandText } from './faults.ts';

import { runNotingInterrupt } from '@rattlebell/child-process/interrupt';

import { runInClaimedFolder } from '../../lib/folder-claim.ts';
import { buildFolderDigest, removeDockerContainer, runDockerCommand } from './client.ts';
import { dockerTaskOutcomeToError } from './faults.ts';
import { compilerContainerFolders, planDockerCopy } from './run.ts';

// Each volume of bell carries it, with the folder of the toolchain as its value.
const TOOLCHAIN_LABEL = 'com.rattlebell.toolchain';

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

type ToolchainVolumeParams = DockerCall & {
  toolchainFolderPath: string;
  // Of the container that takes the copy and never runs.
  image: string;
  imagePull: ImagePull;
  // Called before a copy, which takes from seconds to minutes; never where the volume stands.
  reportCopy: () => void;
  onLine: ChildProcessLineReporter;
};

type VolumeWork = ToolchainVolumeParams & {
  names: ToolchainVolumeNames;
  isInterrupted: () => boolean;
};

type DockerStep = {
  commandText: DockerCommandText;
  arguments: string[];
  // null where the disk or the network alone says how long it takes.
  timeout: ChildProcessTimeout | null;
};

// Answers what the step wrote on stdout. A SIGINT ends the work as an error, whatever the docker client made of it.
const runDockerStep = async (work: VolumeWork, step: DockerStep): Promise<BellResult<string[]>> =>
{
  const end = work.isInterrupted() ? null : await runDockerCommand({ ...work, timeout: step.timeout }, step.arguments);
  const error = dockerTaskOutcomeToError({
    task: 'toolchain-copy',
    dockerCommandText: step.commandText,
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
    commandText: 'docker volume ls',
    arguments: ['volume', 'ls', '--quiet', '--filter', `label=${TOOLCHAIN_LABEL}`],
    timeout: volumeCommandTimeout,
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
    commandText: 'docker volume rm',
    arguments: ['volume', 'rm', '--force', names.whole, names.toolchain],
    timeout: volumeCommandTimeout,
  };
};

const planVolumeCreation = (work: VolumeWork, volumeName: string): DockerStep =>
{
  return {
    commandText: 'docker volume create',
    arguments: ['volume', 'create', '--label', `${TOOLCHAIN_LABEL}=${work.toolchainFolderPath}`, volumeName],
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
      commandText: 'docker create',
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
      commandText: 'docker cp',
      // The dot copies what the folder holds, and not the folder itself.
      arguments: ['cp', `${work.toolchainFolderPath}${sep}.`, `${containerName}:${containerFolderPath}/`],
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

    await runDockerCommand({ ...work, timeout: removal.timeout }, removal.arguments);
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

// Null once the volume of the toolchain folder holds the whole toolchain, which it does from its first copy on.
export const prepareToolchainVolume = async (params: ToolchainVolumeParams): Promise<BellError | null> =>
{
  return runNotingInterrupt(async (isInterrupted) =>
  {
    const work: VolumeWork = {
      ...params,
      names: buildToolchainVolumeNames(params.toolchainFolderPath),
      isInterrupted: isInterrupted,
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
