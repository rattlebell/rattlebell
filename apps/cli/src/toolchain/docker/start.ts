import type { BellError } from '@rattlebell/contract/errors';

import type { AskPerson, PersonQuestion, ReportCommandEvent } from '../../command.ts';
import type { CompilerCommandText } from '../host.ts';

import { buildStatus } from '../../output/blocks.ts';
import { DOCKER_PROBE_TIMEOUT_MS } from './client.ts';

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

const commandNouns: Record<CompilerCommandText, string> = {
  'bell build': 'build',
  'bell build --target aarch64-darwin': 'build',
  'bell run': 'run',
  'bell run --target aarch64-darwin': 'run',
  'bell check': 'check',
  'bell prove': 'proof',
};

const buildStartQuestion = (commandText: CompilerCommandText): PersonQuestion =>
{
  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: 'Docker is not running',
        lines: [[
          { role: 'input', text: 'enter' },
          { role: 'aside', text: ` opens it, the ${commandNouns[commandText]} then goes on by itself` },
        ]],
      }),
    ],
    question: null,
  };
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
  commandText: CompilerCommandText;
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

  const answer = await params.askPerson(buildStartQuestion(params.commandText));

  if (answer === null)
  {
    return params.fault;
  }

  params.report({ kind: 'activity', label: 'Waiting for Docker', progress: null });

  const isOpening = await params.machine.openDocker();

  return isOpening ? waitForDocker(params.machine, params.fault) : params.fault;
};
