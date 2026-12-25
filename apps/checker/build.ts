import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { bundleNodeApp, reportNodeAppBundleFailures } from '@rattlebell/release/bundle-node-app';

// The image copies the whole folder dist, so a file an earlier build left there would ship beside the bundle.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });

const bundle = await bundleNodeApp({
  entryPoint: 'src/main.ts',
  outFile: 'dist/checker.mjs',
  target: 'node24',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'dist', 'THIRD-PARTY-NOTICES'),
});

reportNodeAppBundleFailures(bundle);
