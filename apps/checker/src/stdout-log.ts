import type { CheckerLog } from './checker/log.ts';

import { formatCheckerLogLine } from './checker/log.ts';

export const readClock = (): number =>
{
  return Date.now();
};

export const createStdoutLog = (runId: string | null): CheckerLog =>
{
  return (event, facts) =>
  {
    process.stdout.write(formatCheckerLogLine({ timeMs: readClock(), runId: runId, event: event, facts: facts }));
  };
};
