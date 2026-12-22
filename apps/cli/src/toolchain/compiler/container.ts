import type { DockerMount, DockerRun } from '../docker/run.ts';
import type { HostUser } from '../host.ts';

// The digest of the linux/amd64 manifest, not of the index; the step of apps/cli/RELEASING.md renews it.
export const COMPILER_CONTAINER_IMAGE =
  'gcr.io/distroless/static-debian13@sha256:7f8dc7b7524fd10b4b855490a1837aacb4fb0be153f80e181c56902210f6a94f';

// The run of one compiler step of bell build, which needs no network and reads no variable.
export const buildCompilerDockerRun = (params: {
  command: string[];
  folderPath: string;
  mounts: DockerMount[];
  user: HostUser;
}): DockerRun =>
{
  return {
    image: COMPILER_CONTAINER_IMAGE,
    containerName: null,
    user: params.user,
    network: 'none',
    env: {},
    folderPath: params.folderPath,
    mounts: params.mounts,
    command: params.command,
  };
};
