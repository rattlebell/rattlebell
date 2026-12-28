import { bundleApp } from './bundle-app.ts';

// The bundle is ESM, and a CommonJS dependency such as semver calls require at run time.
const REQUIRE_SHIM = `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);`;

// Bundles a program that Node.js starts by its shebang, as one ESM file.
export const bundleNodeApp = async (params: {
  entryPoint: string;
  outFile: string;
  // The lowest Node.js the bundle runs on.
  target: `node${number}`;
  workingDirectory: string;
  noticesPath: string;
  textConstants?: Record<string, string>;
}): Promise<void> =>
{
  await bundleApp({
    entryPoint: params.entryPoint,
    outFile: params.outFile,
    workingDirectory: params.workingDirectory,
    noticesPath: params.noticesPath,
    form: {
      format: 'esm',
      target: params.target,
      banner: {
        js: `#!/usr/bin/env node
${REQUIRE_SHIM}`,
      },
    },
    textConstants: params.textConstants ?? {},
  });
};
