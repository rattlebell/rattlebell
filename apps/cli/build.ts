import { build } from 'esbuild';
import { copyFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { loadBundledPackages } from './notices/bundled-packages.ts';
import { pinnedNotices } from './notices/pinned-notices.ts';
import { buildThirdPartyNotices, formatThirdPartyNoticesFailure } from './notices/third-party-notices.ts';

const noticesPath = join(import.meta.dirname, 'THIRD-PARTY-NOTICES');

// The package ships the whole folder dist, so a file an earlier build left there would ship beside the bundle.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });
// A failed build writes no notices, so the notices of an earlier build must not stay to ship.
await rm(noticesPath, { force: true });

// npm packs only the files of the package root, so the licence texts of the repository are copied there.
for (const fileName of ['LICENSE', 'NOTICE'])
{
  await copyFile(join(import.meta.dirname, '../..', fileName), join(import.meta.dirname, fileName));
}

// The bundle is ESM, and a CommonJS dependency such as semver calls require at run time.
const requireShim = `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);`;

const bundle = await build({
  absWorkingDir: import.meta.dirname,
  metafile: true,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/bell.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  banner: {
    js: `#!/usr/bin/env node
${requireShim}`,
  },
});

const bundledPackages = await loadBundledPackages({
  metafile: bundle.metafile,
  workingDirectory: import.meta.dirname,
});
const notices = buildThirdPartyNotices({ packages: bundledPackages.packages, pinnedNotices: pinnedNotices });
const failures = notices.isBuilt ? bundledPackages.failures : [...bundledPackages.failures, ...notices.failures];

if (failures.length > 0 || !notices.isBuilt)
{
  for (const failure of failures)
  {
    console.error(formatThirdPartyNoticesFailure(failure));
  }

  process.exitCode = 1;
}
else
{
  await writeFile(noticesPath, notices.text);
}
