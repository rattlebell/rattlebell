import { copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { formatThirdPartyNoticesFailure } from '@rattlebell/release/third-party-notices';

// The package ships the whole folder dist, so a file an earlier build left there would ship beside the bundle.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });

// npm packs only the files of the package root, so the licence texts of the repository are copied there.
for (const fileName of ['LICENSE', 'NOTICE'])
{
  await copyFile(join(import.meta.dirname, '../..', fileName), join(import.meta.dirname, fileName));
}

const bundle = await bundleNodeApp({
  entryPoint: 'src/main.ts',
  outFile: 'dist/bell.mjs',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'THIRD-PARTY-NOTICES'),
});

if (bundle.outcome === 'notices-failed')
{
  for (const failure of bundle.failures)
  {
    console.error(formatThirdPartyNoticesFailure(failure));
  }

  process.exitCode = 1;
}
