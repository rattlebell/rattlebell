import type { BellError } from '@rattlebell/contract/errors';

import type { AskPerson, CommandContext, PersonQuestion, ReportCommandEvent } from '../../command.ts';
import type { CompilerCommandText } from '../host.ts';
import type { DockerCall } from './client.ts';
import type { DockerImageState } from './faults.ts';

import { setTimeout as waitFor } from 'node:timers/promises';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';

import { buildStatus } from '../../output/blocks.ts';
import { DOCKER_PROBE_TIMEOUT_MS, findDockerFault, openDockerDesktop, probeDockerImage } from './client.ts';

const DOCKER_START_TIMEOUT_MS = 120_000;
const PROBE_INTERVAL_MS = 1000;

// What the start of Docker needs of the machine.
export type DockerMachine = {
  // Answers false when the system could not open it.
  openDocker: () => Promise<boolean>;
  // Null once the engine answers.
  findFault: (timeoutMs: number) => Promise<BellError | null>;
  now: () => Date;
  wait: (durationMs: number) => Promise<unknown>;
};

const startQuestion: PersonQuestion = {
  blocks: [
    buildStatus({
      state: 'attention',
      title: 'Docker is not running',
      lines: [[
        { role: 'input', text: 'enter' },
        { role: 'aside', text: ' opens it, the command then goes on by itself' },
      ]],
    }),
  ],
  question: null,
};

const waitForDocker = async (machine: DockerMachine, firstFault: BellError): Promise<BellError | null> =>
{
  const deadlineMs = machine.now().getTime() + DOCKER_START_TIMEOUT_MS;
  let fault = firstFault;
  let leftMs = DOCKER_START_TIMEOUT_MS;

  while (leftMs > 0)
  {
    const nextFault = await machine.findFault(Math.min(DOCKER_PROBE_TIMEOUT_MS, leftMs));

    if (nextFault === null)
    {
      return null;
    }

    fault = nextFault;
    await machine.wait(PROBE_INTERVAL_MS);
    leftMs = deadlineMs - machine.now().getTime();
  }

  return fault;
};

// Offers a person on macOS to open Docker where its engine does not answer, and waits for it. Answers null once it does,
// else the fault that stays.
export const offerDockerStart = async (params: {
  fault: BellError;
  platform: string;
  askPerson: AskPerson | null;
  report: ReportCommandEvent;
  machine: DockerMachine;
}): Promise<BellError | null> =>
{
  if (params.fault.code !== 'docker-not-running' || params.platform !== 'darwin' || params.askPerson === null)
  {
    return params.fault;
  }

  const answer = await params.askPerson(startQuestion);

  if (answer === null)
  {
    return params.fault;
  }

  params.report({ kind: 'activity', label: 'Waiting for Docker', progress: null });

  const isOpening = await params.machine.openDocker();

  return isOpening ? waitForDocker(params.machine, params.fault) : params.fault;
};

// Of a run that opens on the way to something else, which must not wait for it.
export type OpeningBound = {
  getLeftSeconds: () => number;
  // The end of a run whose toolchain Docker holds no copy of, since a copy can take minutes.
  copyRefusal: BellError;
};

type DockerUse = {
  context: Pick<CommandContext, 'env' | 'host' | 'askPerson' | 'report' | 'now'>;
  commandText: CompilerCommandText;
  // Of the docker client.
  folderPath: string;
  // A run without a bound on its opening leaves it out.
  openingBound?: OpeningBound;
};

// What a call of docker may take of its timeout while a run opens.
export const getOpeningTimeoutMs = (timeoutMs: number, openingBound: OpeningBound | null): number =>
{
  return openingBound === null
    ? timeoutMs
    : Math.max(0, Math.min(timeoutMs, Math.ceil(openingBound.getLeftSeconds() * 1000)));
};

export const toDockerCall = (params: DockerUse): DockerCall =>
{
  return {
    commandText: params.commandText,
    platform: params.context.host.platform,
    folderPath: params.folderPath,
    env: buildChildProcessEnv(params.context.env),
  };
};

// Null once Docker answers, also where a person had bell open it.
export const prepareDocker = async (params: DockerUse): Promise<BellError | null> =>
{
  const dockerCall = toDockerCall(params);
  const findFault = (timeoutMs: number): Promise<BellError | null> =>
  {
    return findDockerFault({ ...dockerCall, timeoutMs: timeoutMs });
  };
  const fault = await findFault(getOpeningTimeoutMs(DOCKER_PROBE_TIMEOUT_MS, params.openingBound ?? null));

  if (fault === null)
  {
    return null;
  }

  return offerDockerStart({
    fault: fault,
    platform: params.context.host.platform,
    askPerson: params.context.askPerson,
    report: params.context.report,
    machine: {
      openDocker: () => openDockerDesktop({ folderPath: params.folderPath, env: dockerCall.env }),
      findFault: findFault,
      now: params.context.now,
      wait: waitFor,
    },
  });
};

// It asks an engine that answered prepareDocker before.
export const loadDockerImageState = async (params: DockerUse & { image: string; }): Promise<DockerImageState> =>
{
  return probeDockerImage({
    ...toDockerCall(params),
    image: params.image,
    timeoutMs: getOpeningTimeoutMs(DOCKER_PROBE_TIMEOUT_MS, params.openingBound ?? null),
  });
};
