import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';

import type { CommandEvent } from '../../command.ts';
import type { SpecPerson } from '../../testing/command-context.ts';
import type { CompilerCommandText } from '../host.ts';

import { buildSpecPerson } from '../../testing/command-context.ts';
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
  commandText?: CompilerCommandText;
  opens?: boolean;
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
    commandText: params.commandText ?? 'bell build',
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

        return Promise.resolve(params.opens ?? true);
      },
      findFault: (timeoutMs) =>
      {
        probeTimeoutsMs.push(timeoutMs);

        return Promise.resolve(
          answeringProbe !== null && probeTimeoutsMs.length >= answeringProbe ? null : notRunning,
        );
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
    enter opens it, the build then goes on by itself
`]);
    expect(start).toMatchObject({ fault: null, openCount: 1, waitedMs: 2000 });
    expect(start.reportedEvents).toEqual([{ kind: 'activity', label: 'Waiting for Docker', progress: null }]);
  });

  it.each<{ commandText: CompilerCommandText; noun: string; }>([
    { commandText: 'bell run', noun: 'run' },
    { commandText: 'bell check', noun: 'check' },
    { commandText: 'bell prove', noun: 'proof' },
  ])('says for $commandText that the $noun goes on', async (testCase) =>
  {
    const person = buildSpecPerson(null);

    await startSpecDocker({ person: person, commandText: testCase.commandText });

    expect(person.questions[0]).toContain(`the ${testCase.noun} then goes on by itself`);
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
