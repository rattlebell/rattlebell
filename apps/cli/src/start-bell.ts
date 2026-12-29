import type { BellCopy } from './main.ts';

import { withEnvironmentProxy } from './lib/environment-proxy.ts';
import { PRINT_ANSWER_ARGUMENT, printAnswer } from './update-notice/print-answer.ts';

const run = async (copy: BellCopy, startRequest: typeof fetch): Promise<void> =>
{
  if (process.argv[2] === PRINT_ANSWER_ARGUMENT)
  {
    await printAnswer(process.argv[3] ?? '', startRequest);

    return;
  }

  // Loaded only here, since the request above needs none of the program, and a module of the program may fail to load
  // on a Node.js outside the range, which an entry refuses before this call.
  const { runBellProcess } = await import('./main.ts');

  await runBellProcess(copy, startRequest);
};

export const startBell = (copy: BellCopy): Promise<void> =>
{
  return withEnvironmentProxy(process.env, (startRequest) => run(copy, startRequest));
};
