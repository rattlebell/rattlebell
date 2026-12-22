import type { HostUser } from '../host.ts';

export type DockerMount = {
  kind: 'bind' | 'volume';
  // The real path of a folder of the host, or the name of a volume.
  source: string;
  containerPath: string;
  isReadOnly: boolean;
};

export type DockerRun = {
  image: string;
  // One container of a name runs at a time; null leaves the name to Docker.
  containerName: string | null;
  user: HostUser;
  network: 'none' | 'bridge';
  env: Record<string, string>;
  // The folder the program runs in; it exists on the host as well, where the docker client runs in it.
  folderPath: string;
  mounts: DockerMount[];
  // The program and its arguments; the program replaces the entrypoint of the image.
  command: string[];
};

// Docker reads the value of --mount as one record of CSV.
const quoteCsvField = (field: string): string =>
{
  if (!/[",\r\n]/u.test(field))
  {
    return field;
  }

  return `"${field.replaceAll('"', '""')}"`;
};

const formatMountOption = (mount: DockerMount): string =>
{
  const fields = [`type=${mount.kind}`, `source=${mount.source}`, `target=${mount.containerPath}`];

  if (mount.isReadOnly)
  {
    fields.push('readonly');
  }

  return fields.map(quoteCsvField).join(',');
};

export const planDockerRun = (run: DockerRun): string[] =>
{
  const [program, ...programArguments] = run.command;

  if (program === undefined)
  {
    throw new Error('A docker run holds no command.');
  }

  const nameArguments = run.containerName === null ? [] : ['--name', run.containerName];
  const envArguments = Object.entries(run.env).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
  const mountArguments = run.mounts.flatMap((mount) => ['--mount', formatMountOption(mount)]);

  return [
    'docker',
    'run',
    '--rm',
    ...nameArguments,
    // The program would run as PID 1, which ignores a SIGINT it has no handler for. The init passes it on, and with
    // the variable to every process of the group, so a stop reaches what the program started as well.
    '--init',
    '--env',
    'TINI_KILL_PROCESS_GROUP=1',
    '--quiet',
    '--platform',
    'linux/amd64',
    '--network',
    run.network,
    '--read-only',
    '--tmpfs',
    '/tmp',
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
