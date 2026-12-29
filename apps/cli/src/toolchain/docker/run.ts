import type { HostUser, ImagePull } from '../host.ts';

// Where every container of the compiler finds the two folders of its run, on each system alike.
export const compilerContainerFolders = {
  toolchainFolderPath: '/rattlebell/toolchain',
  workFolderPath: '/rattlebell/work',
} as const;

type DockerMountTarget = {
  containerPath: string;
  isReadOnly: boolean;
};

export type DockerMountBind = DockerMountTarget & {
  kind: 'bind';
  // The real path of a folder or a file of the host, as the host writes it.
  sourcePath: string;
};

type DockerMountVolume = DockerMountTarget & {
  kind: 'volume';
  volumeName: string;
};

export type DockerMount = DockerMountBind | DockerMountVolume;

// What a container has beyond the folders it mounts.
export type DockerReach = {
  // The default network of Docker, or none at all.
  network: 'none' | 'bridge';
  // Ports of the container, each published on a free port of 127.0.0.1 of the host.
  publishedPorts: number[];
  // As --add-host takes them, such as host.docker.internal:host-gateway.
  addedHosts: string[];
  // Folders of the container kept in memory, writable beside its read-only file system.
  memoryFolderPaths: string[];
  // Variables the container takes from the environment of the docker client, so no value stands in the process list.
  passedVariableNames: string[];
  // How the container reads the stdin of the docker client.
  stdin: 'closed' | 'open' | 'terminal';
};

// The reach of a run that needs nothing but its folders, such as one of the compiler.
export const isolatedDockerReach: DockerReach = {
  network: 'none',
  publishedPorts: [],
  addedHosts: [],
  memoryFolderPaths: [],
  passedVariableNames: [],
  stdin: 'closed',
};

export type DockerRun = {
  image: string;
  imagePull: ImagePull;
  // One container of a name runs at a time.
  containerName: string;
  user: HostUser;
  env: Record<string, string>;
  // The folder of the container the program runs in.
  folderPath: string;
  mounts: DockerMount[];
  reach: DockerReach;
  // The program and its arguments; the program replaces the entrypoint of the image.
  command: string[];
};

// Of every image, for its pull and its run alike: a run that pulls nothing finds only the platform that was pulled.
export const DOCKER_PLATFORM = 'linux/amd64';

// Docker reads the value of --mount as one record of CSV.
const quoteCsvField = (field: string): string =>
{
  if (!/[",\r\n]/u.test(field))
  {
    return field;
  }

  return `"${field.replaceAll('"', '""')}"`;
};

const getMountSource = (mount: DockerMount): string =>
{
  switch (mount.kind)
  {
    case 'bind':
      return mount.sourcePath;
    case 'volume':
      return mount.volumeName;
  }
};

const formatMountOption = (mount: DockerMount): string =>
{
  const fields = [`type=${mount.kind}`, `source=${getMountSource(mount)}`, `target=${mount.containerPath}`];

  if (mount.isReadOnly)
  {
    fields.push('readonly');
  }

  return fields.map(quoteCsvField).join(',');
};

// The first is the default of Docker.
const imagePullArguments: Record<ImagePull, string[]> = {
  missing: [],
  never: ['--pull', 'never'],
};

const stdinArguments: Record<DockerReach['stdin'], string[]> = {
  closed: [],
  open: ['--interactive'],
  terminal: ['--interactive', '--tty'],
};

const planReachArguments = (reach: DockerReach): string[] =>
{
  return [
    '--network',
    reach.network,
    ...reach.publishedPorts.flatMap((port) => ['--publish', `127.0.0.1::${port}`]),
    ...reach.addedHosts.flatMap((host) => ['--add-host', host]),
    ...reach.memoryFolderPaths.flatMap((folderPath) => ['--tmpfs', folderPath]),
    ...reach.passedVariableNames.flatMap((name) => ['--env', name]),
    ...stdinArguments[reach.stdin],
  ];
};

// The arguments of docker that create a container which never runs: `docker cp` fills its mount.
export const planDockerCopy = (
  copy: Pick<DockerRun, 'image' | 'imagePull' | 'containerName'> & { mount: DockerMount; },
): string[] =>
{
  return [
    'create',
    '--name',
    copy.containerName,
    '--quiet',
    ...imagePullArguments[copy.imagePull],
    '--platform',
    DOCKER_PLATFORM,
    '--network',
    'none',
    '--mount',
    formatMountOption(copy.mount),
    copy.image,
  ];
};

export const planDockerRun = (run: DockerRun): string[] =>
{
  const [program, ...programArguments] = run.command;

  if (program === undefined)
  {
    throw new Error('A docker run holds no command.');
  }

  const envArguments = Object.entries(run.env).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
  const mountArguments = run.mounts.flatMap((mount) => ['--mount', formatMountOption(mount)]);

  return [
    'docker',
    'run',
    '--rm',
    '--name',
    run.containerName,
    // The program would run as PID 1, which ignores a SIGINT it has no handler for. The init passes it on, and with
    // the variable to every process of the group, so a stop reaches what the program started as well.
    '--init',
    '--env',
    'TINI_KILL_PROCESS_GROUP=1',
    '--quiet',
    ...imagePullArguments[run.imagePull],
    '--platform',
    DOCKER_PLATFORM,
    ...planReachArguments(run.reach),
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    `${run.user.userId}:${run.user.groupId}`,
    '--workdir',
    run.folderPath,
    ...envArguments,
    ...mountArguments,
    '--entrypoint',
    program,
    run.image,
    ...programArguments,
  ];
};
