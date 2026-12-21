import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { HostUser } from './host.ts';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';

import { compilerStepOutcomeToError } from './compiler-step.ts';

// The digest of the linux/amd64 manifest, not of the index; the step of apps/cli/RELEASING.md renews it.
export const COMPILER_CONTAINER_IMAGE =
  'gcr.io/distroless/static-debian13@sha256:7f8dc7b7524fd10b4b855490a1837aacb4fb0be153f80e181c56902210f6a94f';

export type ContainerMount = {
  hostPath: string;
  containerPath: string;
};

export const dockerProbeCommand = ['docker', 'version', '--format', '{{.Server.Version}}'];

export const EXEC_FORMAT_ERROR_TEXT = 'exec format error';

const findCommaPath = (paths: string[]): string | null =>
{
  return paths.find((path) => path.includes(',')) ?? null;
};

const buildCommaPathError = (params: { path: string; }): BellError =>
{
  return {
    code: 'build-failed',
    message:
      `bell build cannot mount ${params.path} into the Docker container, because a comma in a path ends the --mount option of docker run.`,
    fix: `Rename the folders of ${params.path} so that the path holds no comma, then run \`bell build\` again.`,
  };
};

export const planContainerRun = (params: {
  command: string[];
  folderPath: string;
  readMounts: ContainerMount[];
  outputMount: ContainerMount;
  user: HostUser;
}): BellResult<string[]> =>
{
  const paths = [
    params.folderPath,
    params.outputMount.hostPath,
    params.outputMount.containerPath,
    ...params.readMounts.flatMap((mount) => [mount.hostPath, mount.containerPath]),
  ];

  const commaPath = findCommaPath(paths);

  if (commaPath !== null)
  {
    return { success: false, error: buildCommaPathError({ path: commaPath }) };
  }

  const readMountArguments = params.readMounts.flatMap((mount) =>
  {
    return [
      '--mount',
      `type=bind,source=${mount.hostPath},target=${mount.containerPath},readonly`,
    ];
  });

  return {
    success: true,
    value: [
      'docker',
      'run',
      '--rm',
      // The compiler would run as PID 1, which ignores a SIGINT it has no handler for; an init passes it on.
      '--init',
      '--quiet',
      '--platform',
      'linux/amd64',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      `${params.user.userId}:${params.user.groupId}`,
      '--workdir',
      params.folderPath,
      ...readMountArguments,
      '--mount',
      `type=bind,source=${params.outputMount.hostPath},target=${params.outputMount.containerPath}`,
      COMPILER_CONTAINER_IMAGE,
      ...params.command,
    ],
  };
};

const buildDockerNotRunningError = (outcome: ChildProcessOutcome): BellError =>
{
  const outcomeText = formatChildProcessOutcome(outcome);

  return {
    code: 'docker-not-running',
    message:
      `bell build runs the Rattle compiler in Docker on this machine, and \`docker version\` ${outcomeText}, so Docker answers without its engine.`,
    fix:
      'Start Docker Desktop or the Docker engine and wait until `docker version` shows a Server. On Linux, if Docker reports a permission denied on its socket, add the user to the group docker. Then run `bell build` again.',
  };
};

export const dockerProbeOutcomeToError = (outcome: ChildProcessOutcome): BellError | null =>
{
  switch (outcome.kind)
  {
    case 'exited':
      if (outcome.exitCode === 0)
      {
        return null;
      }

      return buildDockerNotRunningError(outcome);
    case 'killed':
    case 'timed-out':
      return buildDockerNotRunningError(outcome);
    case 'not-started':
      if (outcome.errorCode === 'ENOENT')
      {
        return {
          code: 'docker-not-found',
          message: 'bell build runs the Rattle compiler in Docker on this machine, and finds no `docker` on the PATH.',
          fix:
            'Install Docker Desktop, or Docker Engine on Linux, so that `docker` is on the PATH, then run `bell build` again.',
        };
      }

      return buildDockerNotRunningError(outcome);
  }
};

const buildExecFormatError = (params: { crateName: PackageName; platform: string; }): BellError =>
{
  return {
    code: 'host-unsupported',
    message:
      `Docker on this machine runs no x86-64 Linux program, so the compiler of the crate ${params.crateName} could not start in the container (exec format error).`,
    fix: params.platform === 'darwin'
      ? 'Turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop, then run `bell build` again.'
      : 'Register amd64 emulation for Docker with `docker run --privileged --rm tonistiigi/binfmt --install amd64`, then run `bell build` again.',
  };
};

const buildSigillError = (params: { crateName: PackageName; platform: string; }): BellError =>
{
  return {
    code: 'host-unsupported',
    message:
      `The compiler of the crate ${params.crateName} stopped in the container on an instruction the emulated x86-64 CPU lacks, most likely AVX2.`,
    fix: params.platform === 'darwin'
      ? 'Turn on Rosetta for x86-64/amd64 emulation in Docker Desktop on macOS 15 or later, then run `bell build` again; otherwise build on an x86-64 Linux machine with AVX2.'
      : 'Renew the amd64 emulation with `docker run --privileged --rm tonistiigi/binfmt --install amd64`, then run `bell build` again, since QEMU emulates AVX2 from version 7.2 on; otherwise build on an x86-64 Linux machine with AVX2.',
  };
};

const buildContainerRunFailedError = (params: { crateName: PackageName; exitCode: number; }): BellError =>
{
  return {
    code: 'build-failed',
    message:
      `Docker could not run the compiler of the crate ${params.crateName} in the container: docker run exited with the code ${params.exitCode}.`,
    fix: 'Read the Docker output bell build reported before this error, fix its cause, then run `bell build` again.',
  };
};

export const containerOutcomeToError = (params: {
  outcome: ChildProcessOutcome;
  crateName: PackageName;
  platform: string;
  hasExecFormatError: boolean;
}): BellError | null =>
{
  if (params.outcome.kind === 'exited')
  {
    if (params.outcome.exitCode === 255 && params.hasExecFormatError)
    {
      return buildExecFormatError({ crateName: params.crateName, platform: params.platform });
    }

    if (params.outcome.exitCode === 132)
    {
      return buildSigillError({ crateName: params.crateName, platform: params.platform });
    }

    if (params.outcome.exitCode === 125 || params.outcome.exitCode === 126 || params.outcome.exitCode === 127)
    {
      return buildContainerRunFailedError({ crateName: params.crateName, exitCode: params.outcome.exitCode });
    }
  }

  return compilerStepOutcomeToError({ outcome: params.outcome, crateName: params.crateName });
};
