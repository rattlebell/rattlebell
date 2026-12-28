import manifest from '../package.json' with { type: 'json' };
import { findBellInstall, unknownPackageInstall } from './lib/bell-install.ts';
import { findUnsupportedNodeText } from './lib/node-support.ts';
import { processTerminalOutput } from './terminal/process-terminal.ts';
import { PRINT_ANSWER_ARGUMENT, printAnswer } from './update-notice/print-answer.ts';

const unsupportedNodeText = findUnsupportedNodeText({
  nodeVersion: process.versions.node,
  supportedRange: manifest.engines.node,
});

if (unsupportedNodeText !== null)
{
  processTerminalOutput.writeStderr(unsupportedNodeText);
  process.exitCode = 1;
}
else if (process.argv[2] === PRINT_ANSWER_ARGUMENT)
{
  await printAnswer(process.argv[3] ?? '');
}
else
{
  // Loaded only here, since a module of the program may fail to load on a Node.js outside the range.
  const { runBellProcess } = await import('./main.ts');

  await runBellProcess({
    install: findBellInstall({ fileUrl: import.meta.url, otherwise: unknownPackageInstall }),
    programCommand: [process.execPath, import.meta.filename],
  });
}
