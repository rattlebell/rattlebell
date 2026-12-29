import { readlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import type { DockerClientPlace } from './client.ts';

import { hasSucceeded } from '@rattlebell/child-process/child-process';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

import { loadEntryStats } from '../../lib/file-system.ts';
import { runDockerCommand } from './client.ts';

export type MacEngine = {
  name: 'Docker' | 'Colima' | 'OrbStack' | 'Podman';
  command: string[];
};

export const dockerDesktop: MacEngine = { name: 'Docker', command: ['open', '-a', 'Docker'] };

// Accept only a plain profile or machine name. Nothing else from a context belongs in an
// argument or on the terminal.
const machineName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/u;

const engineAtSocket = async (socket: string, env: Record<string, string>): Promise<MacEngine | null> =>
{
  const folder = dirname(socket);
  const home = env.HOME ?? '';

  if (basename(folder) === 'podman' && socket.endsWith('-api.sock'))
  {
    const name = basename(socket, '-api.sock');

    return machineName.test(name) ? { name: 'Podman', command: ['podman', 'machine', 'start', name] } : null;
  }

  if (!isAbsolute(home) || basename(socket) !== 'docker.sock')
  {
    return null;
  }

  if (folder === join(home, '.docker', 'run'))
  {
    return dockerDesktop;
  }

  if (folder === join(home, '.orbstack', 'run'))
  {
    return { name: 'OrbStack', command: ['orb', 'start'] };
  }

  const root = env.COLIMA_HOME || join(home, '.colima');
  const profile = folder === root ? 'default' : basename(folder);

  if ((folder === root || dirname(folder) === root) && machineName.test(profile))
  {
    // Colima creates a profile on start if it does not exist. A stale Docker context is no
    // reason to create a machine or change the current context.
    const config = await loadEntryStats(join(folder, 'colima.yaml'));

    if (config.success && config.value?.isFile() === true)
    {
      return { name: 'Colima', command: ['colima', 'start', '--profile', profile, '--activate=false'] };
    }
  }

  return null;
};

// A context takes precedence over DOCKER_HOST. Ask the client for just its active socket,
// without a connection to the engine. A remote or unknown endpoint has no local start command.
export const loadMacEngine = async (place: DockerClientPlace): Promise<MacEngine | null> =>
{
  const context = place.env.DOCKER_CONTEXT ?? '';
  let endpoint = place.env.DOCKER_HOST ?? '';

  if (context !== '' || endpoint === '')
  {
    const inspect = await runDockerCommand(
      { ...place, timeout: { afterMs: 2000, graceMs: 200 } },
      { name: 'context inspect', arguments: ['--format', '{{.Endpoints.docker.Host}}'] },
    );

    if (!hasSucceeded(inspect.outcome))
    {
      // Clients without context support used to get the Desktop offer.
      return context === '' ? dockerDesktop : null;
    }

    endpoint = inspect.outputLines.length === 1 ? inspect.outputLines[0]?.trim() ?? '' : '';
  }

  if (!endpoint.startsWith('unix:///'))
  {
    return null;
  }

  const socket = endpoint.slice('unix://'.length);

  if (socket === '/var/run/docker.sock')
  {
    // Other engines can also leave their link here. Follow its name even when the target is down.
    const link = await attemptSystemCall(() => readlink(socket));

    return link.success ? engineAtSocket(resolve(dirname(socket), link.value), place.env) : dockerDesktop;
  }

  return engineAtSocket(socket, place.env);
};
