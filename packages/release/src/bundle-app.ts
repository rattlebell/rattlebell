import type { BuildOptions } from 'esbuild';

import type { ThirdPartyNoticesFailure } from './third-party-notices.ts';

import { build } from 'esbuild';
import { rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';

import { loadBundledPackages } from './bundled-packages.ts';
import { codelessDependencies, pinnedNotices } from './pinned-notices.ts';
import { buildThirdPartyNotices, formatThirdPartyNoticesFailure } from './third-party-notices.ts';

const reportNoticesFailures = (failures: ThirdPartyNoticesFailure[]): void =>
{
  for (const failure of failures)
  {
    console.error(formatThirdPartyNoticesFailure(failure));
  }

  process.exitCode = 1;
};

// Bundles the entry with every dependency into one file, and writes the notices of the packages the bundle holds to
// noticesPath. On a notices failure the bundle stays written, the notices file is absent, and the exit code is 1.
export const bundleApp = async (params: {
  // The entry point and the out file are relative to the working directory.
  entryPoint: string;
  // Its whole folder is cleared first, since an app ships that folder and a file of an earlier build would ship with it.
  outFile: string;
  workingDirectory: string;
  noticesPath: string;
  // The options of esbuild that differ per app; the target is the lowest runtime the bundle runs on.
  form:
    & Required<Pick<BuildOptions, 'format' | 'target'>>
    & Pick<BuildOptions, 'banner' | 'external' | 'mainFields' | 'minify'>;
  // By the global name the sources read each under, which stands in the bundle alone.
  textConstants?: Record<string, string>;
}): Promise<void> =>
{
  // A failed build writes no notices, so the notices of an earlier build must not stay to ship.
  await rm(params.noticesPath, { force: true });
  await rm(dirname(resolve(params.workingDirectory, params.outFile)), { recursive: true, force: true });

  const bundle = await build({
    ...params.form,
    absWorkingDir: params.workingDirectory,
    metafile: true,
    entryPoints: [params.entryPoint],
    outfile: params.outFile,
    bundle: true,
    platform: 'node',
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
    reportNoticesFailures(failures);

    return;
  }

  await writeFile(params.noticesPath, notices.text);
};
