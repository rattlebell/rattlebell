import type { BuildOptions } from 'esbuild';

import { build } from 'esbuild';
import { rm, writeFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';

import { loadBundledPackages } from './bundled-packages.ts';
import { codelessDependencies, pinnedNotices } from './pinned-notices.ts';
import { buildThirdPartyNotices, formatThirdPartyNoticesFailure } from './third-party-notices.ts';

type BundleExtension = '.mjs' | '.cjs';

const formatOptions: Record<BundleExtension, Pick<BuildOptions, 'format' | 'banner' | 'logOverride'>> = {
  '.mjs': {
    format: 'esm',
    // A CommonJS dependency such as semver calls require at run time, which ESM has not.
    banner: {
      js: `#!/usr/bin/env node
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);`,
    },
  },
  '.cjs': {
    format: 'cjs',
    // import.meta is empty in CommonJS, so code that reads it would fail in this bundle alone.
    logOverride: { 'empty-import-meta': 'error' },
  },
};

// Bundles the entry with every dependency into one file, ESM or CommonJS by its extension, and writes the notices of the
// packages the bundle holds to noticesPath. It throws where a notice is missing: the bundle then stays written, and the
// notices file is absent.
export const bundleNodeApp = async (params: {
  // The entry point and the out file are relative to the working directory.
  entryPoint: string;
  outFile: `${string}${BundleExtension}`;
  // The lowest Node.js the bundle runs on.
  target: `node${number}`;
  workingDirectory: string;
  noticesPath: string;
  // By the global name the sources read each under, which stands in the bundle alone.
  textConstants?: Record<string, string>;
  // For a bundle that another program loads, such as to leave out the modules that program provides.
  hostOptions?: Pick<BuildOptions, 'external' | 'mainFields' | 'minify'>;
}): Promise<void> =>
{
  // The type of outFile names both extensions, which extname answers as a string.
  const extension = extname(params.outFile) as BundleExtension;

  // A failed build writes no notices, so the notices of an earlier build must not stay to ship.
  await rm(params.noticesPath, { force: true });

  const bundle = await build({
    absWorkingDir: params.workingDirectory,
    metafile: true,
    entryPoints: [params.entryPoint],
    outfile: params.outFile,
    bundle: true,
    platform: 'node',
    ...formatOptions[extension],
    ...params.hostOptions,
    target: params.target,
    // esbuild takes each value as the text of an expression.
    define: Object.fromEntries(
      Object.entries(params.textConstants ?? {}).map(([name, text]) => [name, JSON.stringify(text)]),
    ),
  });

  const bundledPackages = await loadBundledPackages({
    metafile: bundle.metafile,
    workingDirectory: params.workingDirectory,
  });
  const notices = buildThirdPartyNotices({
    bundleName: basename(params.outFile),
    packages: bundledPackages.packages,
    pinnedNotices: pinnedNotices,
    codelessDependencies: codelessDependencies,
  });
  const failures = notices.isBuilt ? bundledPackages.failures : [...bundledPackages.failures, ...notices.failures];

  if (failures.length > 0 || !notices.isBuilt)
  {
    throw new Error(failures.map(formatThirdPartyNoticesFailure).join('\n'));
  }

  await writeFile(params.noticesPath, notices.text);
};
