import manifest from '../package.json' with { type: 'json' };
import { findUnsupportedNodeText } from './lib/node-support.ts';
import { processTerminalOutput } from './terminal/process-terminal.ts';

const unsupportedNodeText = findUnsupportedNodeText({
  nodeVersion: process.versions.node,
  supportedRange: manifest.engines.node,
  platform: process.platform,
});

if (unsupportedNodeText === null)
{
  // Loaded only here, since a module of the program may fail to load on a Node.js outside the range.
  const { runBellProcess } = await import('./main.ts');

  await runBellProcess();
}
else
{
  processTerminalOutput.writeStderr(unsupportedNodeText);
  process.exitCode = 1;
}
