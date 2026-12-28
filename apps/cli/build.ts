import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { copyLicenceFiles } from '@rattlebell/release/licence-files';

// The package ships the whole folder dist, so a file an earlier build left there would ship beside the bundle.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });

// npm packs only the files of the package root.
await copyLicenceFiles(import.meta.dirname);

await bundleNodeApp({
  entryPoint: 'src/bell.ts',
  outFile: 'dist/bell.mjs',
  target: 'node22.15',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'THIRD-PARTY-NOTICES'),
});
