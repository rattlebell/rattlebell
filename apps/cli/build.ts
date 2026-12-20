import { build } from 'esbuild';
import { copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

// The package ships the whole folder dist, so a file an earlier build left there would ship beside the bundle.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });

// npm packs only the files of the package root, so the licence texts of the repository are copied there.
for (const fileName of ['LICENSE', 'NOTICE'])
{
  await copyFile(join(import.meta.dirname, '../..', fileName), join(import.meta.dirname, fileName));
}

// The bundle is ESM, and a CommonJS dependency such as semver calls require at run time.
const requireShim = `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);`;

await build({
  absWorkingDir: import.meta.dirname,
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
