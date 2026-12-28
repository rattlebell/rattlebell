import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bundleApp } from '@rattlebell/release/bundle-app';
import { copyLicenceTexts } from '@rattlebell/release/licence-texts';

await copyLicenceTexts(import.meta.dirname);

await bundleApp({
  entryPoint: 'src/extension.ts',
  outFile: 'dist/extension.cjs',
  workingDirectory: import.meta.dirname,
  noticesPath: join(import.meta.dirname, 'THIRD-PARTY-NOTICES'),
  form: {
    format: 'cjs',
    // The Node.js of the lowest VS Code that engines.vscode in package.json takes.
    target: 'node22.15',
    // VS Code provides this module itself.
    external: ['vscode'],
    // The main of jsonc-parser is UMD, whose inner calls of require esbuild cannot follow.
    mainFields: ['module', 'main'],
    minify: true,
  },
});

// bundleApp clears dist, so the schema comes after it.
await copyFile(
  join(import.meta.dirname, '../../packages/contract/schema/rattlebell.json'),
  join(import.meta.dirname, 'dist/rattlebell.schema.json'),
);
