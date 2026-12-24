import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { BellError } from '@rattlebell/contract/errors';

import type { DockerMount, DockerRun } from '../docker/run.ts';
import type { HostUser, VerifiedBuildCommandText } from '../host.ts';

import { BAZEL_INTERRUPTED_EXIT_CODE } from '../../resolve/bazel/end.ts';
import { findIllegalInstructionError } from '../docker/faults.ts';

// The digest of the linux/amd64 manifest of 0.1.4, not of the index; a step of apps/cli/RELEASING.md renews it.
export const BAZEL_CONTAINER_IMAGE =
  'ghcr.io/rattlebell/checker@sha256:93530d03864bb690d65d41a1cd78e4ef04b1f8d6148f06763a0aff5d6be1d157';

// The volume keeps the output base, the repository cache, and the Bazel of Bazelisk between runs.
const BAZEL_VOLUME_PATH = '/var/tmp';

const WORKSPACE_PATH_DIGEST_LENGTH = 12;

// Volumes of this name stand on machines, so it stays though bell prove uses them too.
export const buildBazelVolumeName = (userId: number): string =>
{
  return `rattlebell-check-${userId}`;
};

// Bazel keys its output base by the path of the workspace as well, so one container at a time works on each.
export const buildBazelContainerName = (userId: number, workspacePathSha256Hex: string): string =>
{
  return `rattlebell-check-${userId}-${workspacePathSha256Hex.slice(0, WORKSPACE_PATH_DIGEST_LENGTH)}`;
};

const buildBazelVolumeMount = (userId: number, isReadOnly: boolean): DockerMount =>
{
  return {
    kind: 'volume',
    source: buildBazelVolumeName(userId),
    containerPath: BAZEL_VOLUME_PATH,
    isReadOnly: isReadOnly,
  };
};

export const buildBazelDockerRun = (params: {
  // Of Bazel, or the script it wrote for a trial.
  command: string[];
  containerName: string;
  workspaceFolderPath: string;
  // The folders of the host Bazel reads and writes, without the volume.
  bindMounts: DockerMount[];
  user: HostUser;
}): DockerRun =>
{
  return {
    image: BAZEL_CONTAINER_IMAGE,
    containerName: params.containerName,
    user: params.user,
    network: 'bridge',
    // The user of the host has no passwd entry in the image, which would name both.
    env: { HOME: `${BAZEL_VOLUME_PATH}/home`, USER: 'bell' },
    folderPath: params.workspaceFolderPath,
    mounts: [...params.bindMounts, buildBazelVolumeMount(params.user.userId, false)],
    command: params.command,
  };
};

// Prints the first bytes of a file of the volume as one line of base64, since a run reports lines of text. The path
// comes from code that is not trusted, so it reaches the script as an argument and never as a part of it.
export const buildFileReadDockerRun = (params: {
  path: string;
  byteCount: number;
  user: HostUser;
}): DockerRun =>
{
  return {
    image: BAZEL_CONTAINER_IMAGE,
    containerName: null,
    user: params.user,
    network: 'none',
    env: {},
    folderPath: '/',
    mounts: [buildBazelVolumeMount(params.user.userId, true)],
    command: [
      '/bin/bash',
      '-o',
      'pipefail',
      '-c',
      'head --bytes="$1" -- "$2" | base64 --wrap=0',
      'bash',
      String(params.byteCount),
      params.path,
    ],
  };
};

export const buildVersionMismatchFix = (userId: number, commandText: VerifiedBuildCommandText): string =>
{
  return `Read the output above. Bazelisk downloads Bazel on the first run, so make sure that a container of Docker reaches the network; if it does, remove the volume with \`docker volume rm ${
    buildBazelVolumeName(userId)
  }\`. Then run \`${commandText}\` again.`;
};

export const buildVersionTimedOutFix = (commandText: VerifiedBuildCommandText): string =>
{
  return `Run \`docker pull --platform linux/amd64 ${BAZEL_CONTAINER_IMAGE}\` once, so that the image is on this machine, or give --timeout more seconds, then run \`${commandText}\` again.`;
};

const BAZEL_OUT_OF_MEMORY_EXIT_CODE = 33;
const BAZEL_ENDED_ABNORMALLY_EXIT_CODE = 37;
// 128 plus SIGKILL.
const KILLED_EXIT_CODE = 137;

const buildBuildAbortedError = (observedText: string, commandText: VerifiedBuildCommandText): BellError =>
{
  return {
    code: 'docker-build-aborted',
    message: `In the container, ${observedText}.`,
    fix:
      `Most likely Docker has too little memory; the README of Rattle asks for 16 GiB. Raise it in Docker Desktop under Settings, Resources; Docker Engine on Linux has the memory of the machine. The other cause is a second \`${commandText}\` of the same project, which ends the container of the first, so run one at a time. Then run \`${commandText}\` again.`,
  };
};

// The fault that the exit codes of any program of the container show.
const findProgramHostFault = (params: {
  exitCodes: number[];
  // The program, in the middle of a sentence of the error.
  programText: string;
  platform: string;
  commandText: VerifiedBuildCommandText;
}): BellError | null =>
{
  const illegalInstructionError = findIllegalInstructionError({
    exitCodes: params.exitCodes,
    commandText: params.commandText,
    programText: params.programText,
    platform: params.platform,
  });

  if (illegalInstructionError !== null)
  {
    return illegalInstructionError;
  }

  if (params.exitCodes.includes(KILLED_EXIT_CODE))
  {
    return buildBuildAbortedError(`${params.programText} was killed`, params.commandText);
  }

  return null;
};

// The fault of the machine that the end of a run of Bazel and the exit codes of its failed actions show.
export const findContainerHostFault = (params: {
  end: ChildProcessEnd;
  failedActionExitCodes: number[];
  platform: string;
  commandText: VerifiedBuildCommandText;
}): BellError | null =>
{
  // Bazel kills its own steps when a timeout or an interrupt ends it, so their exit codes show no fault then.
  if (params.end.kind !== 'exited' || params.end.exitCode === BAZEL_INTERRUPTED_EXIT_CODE)
  {
    return null;
  }

  const programHostFault = findProgramHostFault({
    exitCodes: [params.end.exitCode, ...params.failedActionExitCodes],
    programText: 'a program of the build',
    platform: params.platform,
    commandText: params.commandText,
  });

  if (programHostFault !== null)
  {
    return programHostFault;
  }

  // These two are codes of Bazel itself; a program of the build may end with either for a reason of its own.
  if (params.end.exitCode === BAZEL_OUT_OF_MEMORY_EXIT_CODE)
  {
    return buildBuildAbortedError('Bazel ran out of memory', params.commandText);
  }

  if (params.end.exitCode === BAZEL_ENDED_ABNORMALLY_EXIT_CODE)
  {
    return buildBuildAbortedError('Bazel ended abnormally', params.commandText);
  }

  return null;
};

// The fault of the machine that the end of a trial shows, whose exit codes are none of Bazel.
export const findContainerTrialHostFault = (params: {
  end: ChildProcessEnd;
  platform: string;
  commandText: VerifiedBuildCommandText;
}): BellError | null =>
{
  if (params.end.kind !== 'exited')
  {
    return null;
  }

  return findProgramHostFault({
    exitCodes: [params.end.exitCode],
    programText: 'the trial',
    platform: params.platform,
    commandText: params.commandText,
  });
};
