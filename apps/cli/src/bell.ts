import manifest from '../package.json' with { type: 'json' };
import { findBellInstall, unknownPackageInstall } from './lib/bell-install.ts';
import { findUnsupportedNodeText } from './lib/node-support.ts';
import { startBell } from './start-bell.ts';
import { processTerminalOutput } from './terminal/process-terminal.ts';

const unsupportedNodeText = findUnsupportedNodeText({
  nodeVersion: process.versions.node,
  supportedRange: manifest.engines.node,
  platform: process.platform,
});

if (unsupportedNodeText !== null)
{
  processTerminalOutput.writeStderr(unsupportedNodeText);
  process.exitCode = 1;
}
else
{
  await startBell({
    install: findBellInstall({
      fileUrl: import.meta.url,
      platform: process.platform,
      otherwise: unknownPackageInstall,
    }),
    programCommand: [process.execPath, import.meta.filename],
  });
}
