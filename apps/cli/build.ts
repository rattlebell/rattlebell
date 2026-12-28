import { join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { copyLicenceTexts } from '@rattlebell/release/licence-texts';

await copyLicenceTexts(import.meta.dirname);

await bundleNodeApp({
  entryPoint: 'src/bell.ts',
  outFile: 'dist/bell.mjs',
  target: 'node22.15',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'THIRD-PARTY-NOTICES'),
});
