import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { LoadDocument } from '../resolve/resolve.ts';

import { isEnvironmentFlagSet, isEnvironmentSwitchOff } from './environment-switch.ts';
import { formatRelativeTime } from './format-relative-time.ts';

export const OFFLINE_SWITCH = 'RATTLEBELL_OFFLINE';

// What an error calls the list of the toolchains the registry offers.
export const TOOLCHAIN_LIST_TEXT = 'the list of the toolchains';

// A run that sends no request.
export type OfflineRun = {
  // When the oldest saved answer the run took was loaded; null while it took none.
  getOldestLoadTime: () => Date | null;
};

const pieceListFormat = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

// The option stands before the variable, which like every switch of bell also takes off.
export const isOfflineChosen = (option: boolean | null, env: Record<string, string>): boolean =>
{
  return option ?? (isEnvironmentFlagSet(env, OFFLINE_SWITCH) && !isEnvironmentSwitchOff(env, OFFLINE_SWITCH));
};

// Each text names a piece as its caller knows it, such as `the document of @acme/http`.
export const buildNotStoredError = (pieceTexts: [string, ...string[]]): BellError =>
{
  return {
    code: 'not-stored',
    message: `This run is offline, and this machine does not hold ${pieceListFormat.format(pieceTexts)}.`,
    fix:
      'Once the network is there, run `bell fetch --no-offline` in the project, which loads everything rattlebell.lock names, then run the command again. For what no lockfile names, run the command itself once with --no-offline in place of --offline.',
  };
};

// null where no piece is missing.
export const findNotStoredError = (pieceTexts: string[]): BellError | null =>
{
  const [firstText, ...furtherTexts] = pieceTexts;

  return firstText === undefined ? null : buildNotStoredError([firstText, ...furtherTexts]);
};

export const buildNetworkRequiredError = (): BellError =>
{
  return {
    code: 'network-required',
    message: 'This run is offline, and the command needs the network, so bell sent nothing.',
    fix: 'Once the network is there, run the command again with --no-offline in place of --offline.',
  };
};

export const formatDocumentText = (name: PackageName): string =>
{
  return `the document of ${formatPackageDisplayName(name)}`;
};

const formatMinuteUtc = (time: Date): string =>
{
  return `${time.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

export const formatOfflineAge = (loadedAt: Date, now: Date): string =>
{
  const ageText = formatRelativeTime(loadedAt.getTime() - now.getTime());

  return `Offline: what the registry said comes from the store, as of ${formatMinuteUtc(loadedAt)}, ${ageText}.`;
};

// Runs a resolution, which asks for several documents side by side and ends with the first error alone. Where a document
// that is not stored ended it, the error names every such document the resolution asked for.
export const nameEachMissingDocument = async <T>(
  loadDocument: LoadDocument,
  resolve: (loadDocument: LoadDocument) => Promise<BellResult<T>>,
): Promise<BellResult<T>> =>
{
  const missingNames = new Set<PackageName>();

  const outcome = await resolve(async (name) =>
  {
    const document = await loadDocument(name);

    if (!document.success && document.error.code === 'not-stored')
    {
      missingNames.add(name);
    }

    return document;
  });

  if (outcome.success || outcome.error.code !== 'not-stored')
  {
    return outcome;
  }

  return {
    success: false,
    // Sorted, since the reads end in any order.
    error: findNotStoredError([...missingNames].toSorted().map(formatDocumentText)) ?? outcome.error,
  };
};
