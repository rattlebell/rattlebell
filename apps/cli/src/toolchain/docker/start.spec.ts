import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';

import type { CommandEvent } from '../../command.ts';
import type { SpecPerson } from '../../testing/command-context.ts';

import { buildSpecPerson } from '../../testing/command-context.ts';
import { dockerDesktop } from './mac-engine.ts';
import { offerDockerStart } from './start.ts';

const notRunning: BellError = {
  code: 'docker-not-running',
  message: '`docker version` exited with the code 1',
  fix: 'Start Docker Desktop.',
};

type SpecStart = {
  fault: BellError | null;
  openCount: number;
  probeTimeoutsMs: number[];
  waitedMs: number;
  reportedEvents: CommandEvent[];
};

// A machine whose clock moves by the waits alone, and whose engine answers from the given probe on, never for null.
const startSpecDocker = async (params: {
  person: SpecPerson | null;
  fault?: BellError;
  platform?: string;
  opens?: boolean;
  openingMs?: number;
  answeringProbe?: number | null;
}): Promise<SpecStart> =>
{
  const probeTimeoutsMs: number[] = [];
  const reportedEvents: CommandEvent[] = [];
  const answeringProbe = params.answeringProbe ?? null;
  let openCount = 0;
  let waitedMs = 0;

  const fault = await offerDockerStart({
    fault: params.fault ?? notRunning,
    engine: dockerDesktop,
    platform: params.platform ?? 'darwin',
    askPerson: params.person?.askPerson ?? null,
    report: (event) =>
    {
      reportedEvents.push(event);
    },
    machine: {
      openDocker: () =>
      {
        openCount += 1;
        waitedMs += params.openingMs ?? 0;

        return Promise.resolve(params.opens ?? true);
      },
      probe: (timeoutMs) =>
      {
        probeTimeoutsMs.push(timeoutMs);
        const answered = answeringProbe !== null && probeTimeoutsMs.length >= answeringProbe;

        return Promise.resolve({ answered: answered, fault: answered ? null : notRunning });
      },
      now: () => new Date(waitedMs),
      wait: (durationMs) =>
      {
        waitedMs += durationMs;

        return Promise.resolve();
      },
    },
  });

  return {
    fault: fault,
    openCount: openCount,
    probeTimeoutsMs: probeTimeoutsMs,
    waitedMs: waitedMs,
    reportedEvents: reportedEvents,
  };
};

describe('offerDockerStart', () =>
{
  it.each(['', 'yes'])('opens Docker for the answer "%s" and goes on once its engine answers', async (answer) =>
  {
    const person = buildSpecPerson(answer);

    const start = await startSpecDocker({ person: person, answeringProbe: 3 });

    expect(person.questions).toEqual([`
  ▲ Docker is not running
    enter opens it, the command then goes on by itself
`]);
    expect(start).toMatchObject({ fault: null, openCount: 1, waitedMs: 2000 });
    expect(start.reportedEvents).toEqual([{ kind: 'activity', label: 'Waiting for Docker', progress: null }]);
  });

  it('keeps the fault and opens nothing when the input ends', async () =>
  {
    expect(await startSpecDocker({ person: buildSpecPerson(null) })).toEqual({
      fault: notRunning,
      openCount: 0,
      probeTimeoutsMs: [],
      waitedMs: 0,
      reportedEvents: [],
    });
  });

  it('answers the fault after 120 seconds of a Docker that never comes up, no probe outlasting them', async () =>
  {
    const start = await startSpecDocker({ person: buildSpecPerson('') });

    expect(start).toMatchObject({ fault: notRunning, waitedMs: 120_000 });
    expect(start.probeTimeoutsMs[0]).toBe(30_000);
    expect(start.probeTimeoutsMs.at(-1)).toBe(1000);
  });

  it('waits for nothing when the system cannot open Docker', async () =>
  {
    const start = await startSpecDocker({ person: buildSpecPerson(''), opens: false });

    expect(start).toMatchObject({ fault: notRunning, probeTimeoutsMs: [] });
  });

  it('counts the time the start command took towards the two minutes', async () =>
  {
    const start = await startSpecDocker({ person: buildSpecPerson(''), openingMs: 118_500 });

    expect(start).toMatchObject({ fault: notRunning, probeTimeoutsMs: [1500, 500], waitedMs: 120_000 });
  });

  it.each<{ title: string; platform: string; fault: BellError; }>([
    { title: 'on Linux', platform: 'linux', fault: notRunning },
    { title: 'where Docker is missing', platform: 'darwin', fault: { ...notRunning, code: 'docker-not-found' } },
  ])('asks nobody $title', async (testCase) =>
  {
    const person = buildSpecPerson('');

    const start = await startSpecDocker({ person: person, platform: testCase.platform, fault: testCase.fault });

    expect(person.questions).toEqual([]);
    expect(start).toMatchObject({ fault: testCase.fault, openCount: 0 });
  });

  it('keeps the fault without a person', async () =>
  {
    expect(await startSpecDocker({ person: null })).toMatchObject({ fault: notRunning, openCount: 0 });
  });
});
