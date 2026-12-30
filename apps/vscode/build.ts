import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bundleNodeApp } from '@rattlebell/release/bundle-node-app';
import { copyLicenceFiles } from '@rattlebell/release/licence-files';

import manifest from './package.json' with { type: 'json' };

// The stores know the extension as rattlebell.rattlebell, and an id there never changes. In the workspace that name is
// the one of the CLI, so the packed manifest alone carries it. The paths in package.json count from the packed folder.
const STORE_NAME = 'rattlebell';

// vsce packs this folder whole, so it holds what ships and nothing else.
const EXTENSION_PATH = 'dist/extension';

const extensionFolder = join(import.meta.dirname, EXTENSION_PATH);

// A file an earlier build left there, such as an old .vsix, would stand beside the new ones.
await rm(join(import.meta.dirname, 'dist'), { recursive: true, force: true });
await mkdir(extensionFolder, { recursive: true });

await writeFile(
  join(extensionFolder, 'package.json'),
  `${JSON.stringify({ ...manifest, name: STORE_NAME }, null, 2)}
`,
);
await copyLicenceFiles(extensionFolder);

for (const fileName of ['README.md', 'icon.png'])
{
  await copyFile(join(import.meta.dirname, fileName), join(extensionFolder, fileName));
}

await bundleNodeApp({
  entryPoint: 'src/extension.ts',
  outFile: `${EXTENSION_PATH}/extension.cjs`,
  // The Node.js of the lowest VS Code that engines.vscode in package.json takes.
  target: 'node22.15',
  workingDirectory: import.meta.dirname,
  noticesPath: join(extensionFolder, 'THIRD-PARTY-NOTICES'),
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
  join(extensionFolder, 'rattlebell.schema.json'),
);
