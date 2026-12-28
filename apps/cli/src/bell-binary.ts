import { pathToFileURL } from 'node:url';

import { findBellInstall, standaloneInstall } from './lib/bell-install.ts';
import { PRINT_ANSWER_ARGUMENT, printAnswer } from './update-notice/print-answer.ts';

// The entry of the executable, which is bundled as CommonJS, so nothing here awaits at the top level.
const startBell = async (): Promise<void> =>
{
  if (process.argv[2] === PRINT_ANSWER_ARGUMENT)
  {
    await printAnswer(process.argv[3] ?? '');

    return;
  }

  // Loaded only here, since the request above needs none of the program.
  const { runBellProcess } = await import('./main.ts');

  await runBellProcess({
    install: findBellInstall({ fileUrl: pathToFileURL(process.execPath).href, otherwise: standaloneInstall }),
    programCommand: [process.execPath],
  });
};

void startBell();
