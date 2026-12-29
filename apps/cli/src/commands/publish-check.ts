import type { VersionCheckState } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { getVersionCheckState } from '@rattlebell/contract/package-document';

import type { CommandContext } from '../command.ts';
import type { Block } from '../output/blocks.ts';

import { buildEndingFetch } from '../lib/ending-fetch.ts';
import { formatPackageCall } from '../lib/package-arguments.ts';
import { buildRegistryClient } from '../lib/registry.ts';
import { buildStatus, parseProse } from '../output/blocks.ts';

const WAIT_MS = 10 * 60 * 1000;
const POLL_MS = 10_000;

type PublishCheck =
  | { state: Exclude<VersionCheckState, 'pending'> | 'timed-out' | 'unpublished' | 'mismatch'; }
  | { state: 'unavailable'; error: BellError; };

export type PublishCheckResult = PublishCheck & { infoCommand: string; };

type PublishedArchive = {
  name: PackageName;
  version: Version;
  integrity: Integrity;
};

// A missing row can reflect a delayed read, so wait for it like a queued check.
const readCheck = (document: PackageDocument, published: PublishedArchive): PublishCheck | null =>
{
  const row = document.versions.find((entry) => entry.version === published.version);

  if (document.name !== published.name || (row !== undefined && row.integrity !== published.integrity))
  {
    return { state: 'mismatch' };
  }

  if (row === undefined)
  {
    return null;
  }

  if (row.state === 'unpublished')
  {
    return { state: 'unpublished' };
  }

  const state = getVersionCheckState(row);

  return state === 'pending' ? null : { state: state };
};

// The deadline covers the requests themselves, including any retries of a read.
const pollPackage = async (
  context: CommandContext,
  published: PublishedArchive,
): Promise<PublishCheck> =>
{
  const deadline = new AbortController();
  const endsAt = performance.now() + WAIT_MS;
  const timer = setTimeout(() => deadline.abort(), WAIT_MS);
  const client = buildRegistryClient({
    registryUrl: context.registryUrl,
    fetch: buildEndingFetch(context.fetch, deadline.signal),
  }, context.token);

  try
  {
    while (!deadline.signal.aborted && performance.now() < endsAt)
    {
      const document = await client.packages.getPackageDocument({ name: published.name });

      if (deadline.signal.aborted || performance.now() >= endsAt)
      {
        break;
      }

      if (!document.success && document.error.code !== 'not-found')
      {
        return { state: 'unavailable', error: document.error };
      }

      const check = document.success ? readCheck(document.value, published) : null;

      if (check !== null)
      {
        return check;
      }

      await new Promise<void>((resolve) =>
      {
        setTimeout(resolve, Math.min(POLL_MS, endsAt - performance.now()));
      });
    }

    return { state: 'timed-out' };
  }
  finally
  {
    clearTimeout(timer);
  }
};

export const waitForPublishCheck = async (
  context: CommandContext,
  packed: PublishedArchive,
  receipt: PublishedArchive,
): Promise<PublishCheckResult> =>
{
  const infoCommand = formatPackageCall({
    context: context,
    commandText: 'bell info',
    options: {},
    name: packed.name,
    version: packed.version,
  });

  if (receipt.name !== packed.name || receipt.version !== packed.version || receipt.integrity !== packed.integrity)
  {
    return { state: 'mismatch', infoCommand: infoCommand };
  }

  return { ...await pollPackage(context, packed), infoCommand: infoCommand };
};

const checkTitles = {
  'accepted': 'The platform accepted this version',
  'refused': 'The platform refused this version',
  'uncheckable': 'The platform cannot check this version',
  'undecided': 'The platform reached no verdict',
  'not-checked': 'The registry lists no check of this version',
  'timed-out': 'No answer from the platform within ten minutes',
  'unavailable': 'The platform check could not be read',
  'unpublished': 'This version has since been unpublished',
  'mismatch': 'The registry reported a different package, version or archive',
};

export const buildPublishCheckBlock = (check: PublishCheckResult): Block =>
{
  const accepted = check.state === 'accepted';

  return buildStatus({
    state: accepted ? 'done' : 'broken',
    title: checkTitles[check.state],
    lines: [
      ...(check.state === 'unavailable' ? [check.error.message] : []),
      ...(accepted ? [] : [parseProse(`Read the current state with \`${check.infoCommand}\``)]),
    ],
  });
};
