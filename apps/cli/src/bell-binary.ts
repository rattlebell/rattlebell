import { pathToFileURL } from 'node:url';

import { findBellInstall, standaloneInstall } from './lib/bell-install.ts';
import { startBell } from './start-bell.ts';

// The entry of the executable, which is bundled as CommonJS, so nothing here awaits at the top level.
void startBell({
  install: findBellInstall({
    fileUrl: pathToFileURL(process.execPath).href,
    platform: process.platform,
    otherwise: standaloneInstall,
  }),
  programCommand: [process.execPath],
});
