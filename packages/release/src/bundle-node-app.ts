import type { ThirdPartyNoticesFailure } from './third-party-notices.ts';

import { build } from 'esbuild';
import { rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { loadBundledPackages } from './bundled-packages.ts';
import { codelessDependencies, pinnedNotices } from './pinned-notices.ts';
import { buildThirdPartyNotices, formatThirdPartyNoticesFailure } from './third-party-notices.ts';

type NodeAppBundleWritten = {
  outcome: 'written';
};

type NodeAppBundleNoticesFailed = {
  outcome: 'notices-failed';
  failures: ThirdPartyNoticesFailure[];
};

export type NodeAppBundle = NodeAppBundleWritten | NodeAppBundleNoticesFailed;

// The bundle is ESM, and a CommonJS dependency such as semver calls require at run time.
const REQUIRE_SHIM = `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);`;

// Bundles the entry with every dependency into one ESM file, and writes the notices of the packages the bundle holds to
// noticesPath. On a notices failure the bundle stays written and the notices file is absent.
export const bundleNodeApp = async (params: {
  // The entry point and the out file are relative to the working directory.
  entryPoint: string;
  outFile: string;
  // The lowest Node.js the bundle runs on.
  target: `node${number}`;
  workingDirectory: string;
  noticesPath: string;
  // By the global name the sources read each under, which stands in the bundle alone.
  textConstants?: Record<string, string>;
}): Promise<NodeAppBundle> =>
{
  // A failed build writes no notices, so the notices of an earlier build must not stay to ship.
  await rm(params.noticesPath, { force: true });

  const bundle = await build({
    absWorkingDir: params.workingDirectory,
    metafile: true,
    entryPoints: [params.entryPoint],
    outfile: params.outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: params.target,
    // esbuild takes each value as the text of an expression.
    define: Object.fromEntries(
      Object.entries(params.textConstants ?? {}).map(([name, text]) => [name, JSON.stringify(text)]),
    ),
    banner: {
      js: `#!/usr/bin/env node
${REQUIRE_SHIM}`,
    },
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
    return { outcome: 'notices-failed', failures: failures };
  }

  await writeFile(params.noticesPath, notices.text);

  return { outcome: 'written' };
};

export const reportNodeAppBundleFailures = (bundle: NodeAppBundle): void =>
{
  if (bundle.outcome !== 'notices-failed')
  {
    return;
  }

  for (const failure of bundle.failures)
  {
    console.error(formatThirdPartyNoticesFailure(failure));
  }

  process.exitCode = 1;
};
