import type { BellError, BellErrorCode, BellResult } from '@rattlebell/contract/errors';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from './locked-packages.ts';
import type { PackageStore } from './store.ts';

import { isCiEnvironment } from './ci-environment.ts';
import { startCountedActivity } from './counted-activity.ts';
import { findNotStoredError } from './offline.ts';
import { formatPackageArgument } from './package-arguments.ts';

export type TarballFetchContext = Pick<CommandContext, 'registry' | 'registryReading' | 'store' | 'env'>;

export type DownloadContext = TarballFetchContext & Pick<CommandContext, 'report' | 'offline'>;

const TARBALL_FETCH_CONCURRENCY = 8;

// The faults of the store that no other address of the tarball mends. A failed write of the archive is not among them:
// it answers internal, as a download that breaks off does.
const machineFaultCodes: BellErrorCode[] = ['disk-space-insufficient', 'file-system-failed'];

// A version the store holds under another integrity counts as missing: its archive is not the one the caller asks for.
export const findMissingTarballs = async (
  store: PackageStore,
  versions: LockedRegistryVersion[],
): Promise<LockedRegistryVersion[]> =>
{
  const stored = await Promise.all(versions.map((version) => store.has(version)));

  return versions.filter((_, index) =>
  {
    return stored[index] !== true;
  });
};

export const formatTarballText = (version: Pick<LockedRegistryVersion, 'name' | 'version'>): string =>
{
  return `the tarball of ${formatPackageArgument(version.name, version.version)}`;
};

// What an error calls each tarball the package store lacks, for a run that downloads none.
export const findMissingTarballTexts = async (
  store: PackageStore,
  versions: LockedRegistryVersion[],
): Promise<string[]> =>
{
  return (await findMissingTarballs(store, versions)).map(formatTarballText);
};

const fetchTarballAtPath = async (params: {
  context: TarballFetchContext;
  tarball: LockedRegistryVersion;
  isCi: boolean;
}): Promise<BellResult<null>> =>
{
  const archive = toServedFileStream({
    answer: await params.context.registry.fetchTarball({
      name: params.tarball.name,
      version: params.tarball.version,
      isCi: params.isCi,
    }),
    fileText: formatTarballText(params.tarball),
  });

  if (!archive.success)
  {
    return archive;
  }

  const added = await params.context.store.add({
    name: params.tarball.name,
    version: params.tarball.version,
    archive: archive.value,
    expectedIntegrity: params.tarball.integrity,
    // Read after the download, which says of a package without a document where it lives.
    mayBePrivate: params.context.registryReading.mayBePrivate(params.tarball.name),
  });

  if (!added.success)
  {
    return added;
  }

  return { success: true, value: null };
};

export const fetchTarballIntoStore = async (params: {
  context: TarballFetchContext;
  tarball: LockedRegistryVersion;
}): Promise<BellResult<null>> =>
{
  if (isCiEnvironment(params.context.env))
  {
    const marked = await fetchTarballAtPath({ context: params.context, tarball: params.tarball, isCi: true });

    // The mark serves the count of downloads alone, so no failure of it may fail an install, and a registry can fail to
    // serve the path in many ways: a 403, a 502 of a proxy, or a web page with status 200. After one of
    // machineFaultCodes a second download would fail as well, and count as one without CI. The download of a private
    // package carries no mark, so a second one would be the same again.
    if (
      marked.success
      || machineFaultCodes.includes(marked.error.code)
      || params.context.registryReading.findVisibility(params.tarball.name) === 'private'
    )
    {
      return marked;
    }
  }

  return fetchTarballAtPath({ context: params.context, tarball: params.tarball, isCi: false });
};

// After the first failure no item starts; the running ones are awaited, and the first failure is the answer.
const runEachUntilFirstFailure = async <TItem>(params: {
  items: TItem[];
  concurrency: number;
  runItem: (item: TItem) => Promise<BellResult<null>>;
}): Promise<BellResult<null>> =>
{
  const pending = params.items.values();
  const outcome: { firstFailure: BellError | null; } = { firstFailure: null };

  const runWorker = async (): Promise<void> =>
  {
    for (const item of pending)
    {
      if (outcome.firstFailure !== null)
      {
        return;
      }

      const itemOutcome = await params.runItem(item);

      if (!itemOutcome.success && outcome.firstFailure === null)
      {
        outcome.firstFailure = itemOutcome.error;
      }
    }
  };

  const workerCount = Math.min(params.concurrency, params.items.length);

  await Promise.all(Array.from({ length: workerCount }, runWorker));

  if (outcome.firstFailure !== null)
  {
    return { success: false, error: outcome.firstFailure };
  }

  return { success: true, value: null };
};

// Brings the versions the package store lacks into it, and answers those it downloaded. Offline, the error names each
// of them.
export const downloadMissingTarballs = async (params: {
  context: DownloadContext;
  versions: LockedRegistryVersion[];
}): Promise<BellResult<LockedRegistryVersion[]>> =>
{
  const missingTarballs = await findMissingTarballs(params.context.store, params.versions);
  const notStoredError = params.context.offline === null
    ? null
    : findNotStoredError(missingTarballs.map(formatTarballText));

  if (notStoredError !== null)
  {
    return { success: false, error: notStoredError };
  }

  const countDownloadedTarball = startCountedActivity({
    report: params.context.report,
    label: 'Downloading',
    total: missingTarballs.length,
  });

  const fetched = await runEachUntilFirstFailure({
    items: missingTarballs,
    concurrency: TARBALL_FETCH_CONCURRENCY,
    runItem: async (tarball) =>
    {
      const added = await fetchTarballIntoStore({ context: params.context, tarball: tarball });

      if (added.success)
      {
        countDownloadedTarball();
      }

      return added;
    },
  });

  return fetched.success ? { success: true, value: missingTarballs } : fetched;
};
