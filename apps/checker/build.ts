import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { formatThirdPartyNoticesFailure } from '@rattlebell/release/third-party-notices';

// The image copies the whole folder dist, so a file an earlier build left there would ship beside the bundle.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });

const bundle = await bundleNodeApp({
  entryPoint: 'src/main.ts',
  outFile: 'dist/checker.mjs',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'dist', 'THIRD-PARTY-NOTICES'),
});

if (bundle.outcome === 'notices-failed')
{
  for (const failure of bundle.failures)
  {
    console.error(formatThirdPartyNoticesFailure(failure));
  }

  process.exitCode = 1;
}
