import type { CheckerLog } from './checker-log.ts';

import { createCheckerLog } from './checker-log.ts';

export const readClock = (): number =>
{
  return Date.now();
};

export const createStdoutLog = (runId: string | null): CheckerLog =>
{
  return createCheckerLog({
    runId: runId,
    now: readClock,
    writeLine: (line) =>
    {
      process.stdout.write(line);
    },
  });
};
