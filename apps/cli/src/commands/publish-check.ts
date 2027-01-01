import type { VersionCheckState } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { buildEndingFetch } from '@rattlebell/contract/bound-fetch';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { getVersionCheckState } from '@rattlebell/contract/package-document';

import type { CommandContext } from '../command.ts';
import type { Block } from '../output/blocks.ts';

import { formatPackageCall } from '../lib/package-arguments.ts';
import { formatLoginCall } from '../lib/registry.ts';
import { buildStatus, parseProse } from '../output/blocks.ts';
import { isScopeReadable } from '../private-packages/member-scopes.ts';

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

// The refusal of a wait for the check of a private package the run could not read, null where it can read it.
export const loadPrivateWaitRefusal = async (params: {
  context: Pick<CommandContext, 'registry' | 'registryUrl' | 'env'>;
  name: PackageName;
}): Promise<BellError | null> =>
{
  const readable = await isScopeReadable(
    params.name,
    () => params.context.registry.members.listMemberScopes({}),
  );

  if (!readable.success)
  {
    return readable.error;
  }

  if (readable.value)
  {
    return null;
  }

  const displayName = formatPackageDisplayName(params.name);
  const loginCall = formatLoginCall(params.context);

  return {
    code: 'not-logged-in',
    message:
      `bell publish --wait cannot read the platform check of ${displayName}: the package is private, and this run has no right to read its scope. Nothing was uploaded.`,
    fix:
      `Set RATTLEBELL_READ_TOKEN to a read token of the scope of ${displayName}, or run \`${loginCall}\` as an account that reads the scope, then run the command again. To publish without waiting for the check, run \`bell publish\` without --wait.`,
  };
};

// The deadline covers the requests themselves, including any retries of a read.
const pollPackage = async (params: {
  context: CommandContext;
  published: PublishedArchive;
  visibility: PackageVisibility;
}): Promise<PublishCheck> =>
{
  const deadline = new AbortController();
  const endsAt = performance.now() + WAIT_MS;
  const timer = setTimeout(() => deadline.abort(), WAIT_MS);
  const client = params.context.registryReading.openClient(buildEndingFetch(params.context.fetch, deadline.signal));
  // The public route would get the name of the private package.
  const { getPackageDocument } = params.visibility === 'private' ? client.members : client.packages;

  try
  {
    while (!deadline.signal.aborted && performance.now() < endsAt)
    {
      const document = await getPackageDocument({ name: params.published.name });

      if (deadline.signal.aborted || performance.now() >= endsAt)
      {
        break;
      }

      if (!document.success && document.error.code !== 'not-found')
      {
        return { state: 'unavailable', error: document.error };
      }

      const check = document.success ? readCheck(document.value, params.published) : null;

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

export const waitForPublishCheck = async (params: {
  context: CommandContext;
  packed: PublishedArchive;
  receipt: PublishedArchive;
  visibility: PackageVisibility;
}): Promise<PublishCheckResult> =>
{
  const infoCommand = formatPackageCall({
    context: params.context,
    commandText: 'bell info',
    options: {},
    name: params.packed.name,
    version: params.packed.version,
  });

  if (
    params.receipt.name !== params.packed.name || params.receipt.version !== params.packed.version
    || params.receipt.integrity !== params.packed.integrity
  )
  {
    return { state: 'mismatch', infoCommand: infoCommand };
  }

  const check = await pollPackage({
    context: params.context,
    published: params.packed,
    visibility: params.visibility,
  });

  return { ...check, infoCommand: infoCommand };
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
