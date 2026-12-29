import { copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { copyLicenceFiles } from '@rattlebell/release/licence-files';

// A file an earlier build left there, such as an old .vsix, would stand beside the new ones.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });

// vsce packs only the files below the package root.
await copyLicenceFiles(import.meta.dirname);

await bundleNodeApp({
  entryPoint: 'src/extension.ts',
  outFile: 'dist/extension.cjs',
  // The Node.js of the lowest VS Code that engines.vscode in package.json takes.
  target: 'node22.15',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'THIRD-PARTY-NOTICES'),
  hostOptions: {
    // VS Code provides this module itself.
    external: ['vscode'],
    // The main of jsonc-parser is UMD, whose inner calls of require esbuild cannot follow.
    mainFields: ['module', 'main'],
    minify: true,
  },
});

await copyFile(
  join(import.meta.dirname, '../../packages/contract/schema/rattlebell.json'),
  join(import.meta.dirname, 'dist/rattlebell.schema.json'),
);
