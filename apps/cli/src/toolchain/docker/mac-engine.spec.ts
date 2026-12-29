import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';

import type { CommandEvent } from '../../command.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { buildSpecPerson, SPEC_CONTAINER_HOST } from '../../testing/command-context.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { prepareDocker } from './start.ts';

const VERSION = 'docker version --format {{.Server.Os}}';
const INSPECT = 'docker context inspect --format {{.Endpoints.docker.Host}}';

// A client with a stopped engine. Each start program records its arguments and makes the next
// version probe succeed. In particular, starting Docker Desktop by mistake still leaves a trace.
const prepareOnMac = async (params: {
  host?: string;
  context?: string;
  endpoint?: string;
  profile?: string;
  answer?: string | null;
  server?: string;
  failsToStart?: boolean;
}): Promise<{
  fault: BellError | null;
  calls: string[];
  questions: string[];
  events: CommandEvent[];
}> =>
{
  const home = await createTemporaryFolder();
  const record = 'echo "${0##*/} $*" >> "$HOME/calls"';
  const docker = await createSpecProgram(
    'docker',
    `${record}
case "$1" in
  version)
    if [ -e "$HOME/opened" ]; then echo linux; exit 0; fi
    [ -n "$ANSWER" ] || exit 1
    echo "$ANSWER"
    ;;
  context) [ -n "$ENDPOINT" ] || exit 1; echo "$ENDPOINT" ;;
  *) exit 2 ;;
esac`,
  );
  const programs = [docker];

  for (const name of ['open', 'orb', 'podman', 'colima'])
  {
    programs.push(
      await createSpecProgram(
        name,
        `${record}
${params.failsToStart === true ? 'exit 1' : ': > "$HOME/opened"'}`,
      ),
    );
  }

  if (params.profile !== undefined)
  {
    const folder = join(home, '.colima', params.profile);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'colima.yaml'), 'runtime: docker');
  }

  const person = params.answer === undefined ? null : buildSpecPerson(params.answer);
  const events: CommandEvent[] = [];
  const fault = await prepareDocker({
    context: {
      env: {
        PATH: programs.join(':'),
        HOME: home,
        DOCKER_HOST: (params.host ?? '').replace('~', home),
        DOCKER_CONTEXT: params.context ?? '',
        COLIMA_PROFILE: 'other',
        ENDPOINT: (params.endpoint ?? '').replace('~', home),
        ANSWER: params.server ?? '',
      },
      host: SPEC_CONTAINER_HOST,
      now: () => new Date(),
      askPerson: person?.askPerson ?? null,
      report: (event) =>
      {
        events.push(event);
      },
    },
    commandText: 'bell check',
    folderPath: home,
  });

  return {
    fault: fault,
    calls: (await readFile(join(home, 'calls'), 'utf8')).trim().split('\n'),
    questions: person?.questions ?? [],
    events: events,
  };
};

describe('the engine Docker addresses on a Mac', () =>
{
  it.each([
    { endpoint: 'unix://~/.orbstack/run/docker.sock', name: 'OrbStack', start: 'orb start' },
    { endpoint: 'unix:///var/folders/ab/cd/T/podman/dev-api.sock', name: 'Podman', start: 'podman machine start dev' },
    {
      endpoint: 'unix://~/.colima/team-2/docker.sock',
      profile: 'team-2',
      name: 'Colima',
      start: 'colima start --profile team-2 --activate=false',
    },
  ])('offers to start $name for the selected context, then checks the engine', async (engine) =>
  {
    const result = await prepareOnMac({
      ...engine,
      context: 'chosen',
      host: 'unix://~/.docker/run/docker.sock',
      answer: '',
    });

    expect(result.calls).toEqual([VERSION, INSPECT, engine.start, VERSION]);
    expect(result.fault).toBeNull();
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]).toContain(engine.name);
    expect(result.questions[0]).toContain(engine.start);
    expect(result.events).toEqual([{ kind: 'activity', label: `Waiting for ${engine.name}`, progress: null }]);
  });

  it('takes DOCKER_HOST without another call where no context overrides it', async () =>
  {
    const result = await prepareOnMac({ host: 'unix://~/.colima/default/docker.sock', profile: 'default', answer: '' });

    expect(result.calls).toEqual([VERSION, 'colima start --profile default --activate=false', VERSION]);
    expect(result.fault).toBeNull();
  });

  it.each([
    { title: 'without a terminal' },
    { title: 'when input ends', answer: null },
  ])('names the start command without starting anything $title', async (choice) =>
  {
    const result = await prepareOnMac({ ...choice, endpoint: 'unix://~/.orbstack/run/docker.sock' });

    expect(result.calls).toEqual([VERSION, INSPECT]);
    expect(result.fault?.code).toBe('docker-not-running');
    expect(result.fault?.fix).toContain('orb start');
    expect(result.fault?.fix).toContain('bell check');
    expect(result.events).toEqual([]);
  });

  it('keeps the advice for the selected machine if the start fails', async () =>
  {
    const result = await prepareOnMac({
      host: 'unix:///var/folders/ab/cd/T/podman/docs-api.sock',
      answer: '',
      failsToStart: true,
    });

    expect(result.calls).toEqual([VERSION, 'podman machine start docs']);
    expect(result.fault?.fix).toContain('podman machine start docs');
  });

  it.each([
    { endpoint: 'ssh://private.example' },
    { endpoint: 'tcp://private.example:2376' },
    { endpoint: 'unix://~/.colima/private/docker.sock' },
    { endpoint: 'unix:///tmp/podman/--private-api.sock' },
    { endpoint: 'unix:///tmp/private.sock' },
    { context: 'private' },
  ])('starts nothing for an unknown engine or absent profile %#', async (choice) =>
  {
    const result = await prepareOnMac({ ...choice, answer: '' });

    expect(result.calls).toEqual([VERSION, INSPECT]);
    expect(result.questions).toEqual([]);
    expect(result.fault?.fix).toContain('docker context');
    expect(JSON.stringify(result.fault)).not.toContain('private');
  });

  it.each(['linux', 'windows'])('asks for no context when a %s engine already answers', async (system) =>
  {
    const result = await prepareOnMac({ server: system, answer: '' });

    expect(result.calls).toEqual([VERSION]);
    expect(result.questions).toEqual([]);
    expect(result.fault?.code).toBe(system === 'linux' ? undefined : 'docker-not-running');
  });

  it('still offers Docker Desktop for its own socket', async () =>
  {
    const result = await prepareOnMac({ endpoint: 'unix://~/.docker/run/docker.sock', answer: '' });

    expect(result.calls).toEqual([VERSION, INSPECT, 'open -a Docker', VERSION]);
    expect(result.fault).toBeNull();
  });
});
