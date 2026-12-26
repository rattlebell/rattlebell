import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { versionSchema } from '@rattlebell/contract/versions';
import { bundleNodeApp, reportNodeAppBundleFailures } from '@rattlebell/release/bundle-node-app';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';

// The image copies the whole folder dist, so a file an earlier build left there would ship beside the bundle.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });

// The provenance of an answer names the bell of the commit the checker is built from.
const bellVersion = versionSchema.parse(
  await loadManifestVersion(join(import.meta.dirname, '..', 'cli', 'package.json')),
);

const bundle = await bundleNodeApp({
  entryPoint: 'src/main.ts',
  outFile: 'dist/checker.mjs',
  target: 'node24',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'dist', 'THIRD-PARTY-NOTICES'),
  textConstants: { BELL_VERSION: bellVersion },
});

reportNodeAppBundleFailures(bundle);
