import { join } from 'node:path';

import { versionSchema } from '@rattlebell/contract/versions';
import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';

// The provenance of an answer names the bell of the commit the checker is built from.
const bellVersion = versionSchema.parse(
  await loadManifestVersion(join(import.meta.dirname, '..', 'cli', 'package.json')),
);

await bundleNodeApp({
  entryPoint: 'src/main.ts',
  outFile: 'dist/checker.mjs',
  target: 'node24',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'dist', 'THIRD-PARTY-NOTICES'),
  textConstants: { BELL_VERSION: bellVersion },
});
