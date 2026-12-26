import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { findNewestResolvableVersion, getVersionCheckState } from '@rattlebell/contract/package-document';

import type { Command } from '../command.ts';

import { parsePackageNameArgument } from '../lib/package-arguments.ts';

export type InfoResult = {
  document: PackageDocument;
  // null when the registry did not answer the downloads, such as one that predates their route.
  weeklyDownloads: number | null;
};

const downloadCountFormat = new Intl.NumberFormat('en-US');

const formatWeeklyDownloadsLines = (weeklyDownloads: number | null): string[] =>
{
  if (weeklyDownloads === null)
  {
    return [];
  }

  return [`Weekly downloads: ${downloadCountFormat.format(weeklyDownloads)}`];
};

// The repository and the keywords of the version the package page details; none without a version that is
// published and not yanked.
const formatCurrentVersionLines = (versions: PackageVersion[]): string[] =>
{
  const current = findNewestResolvableVersion(versions);

  if (current === null)
  {
    return [];
  }

  return [
    `Repository: ${current.repository ?? 'none'}`,
    `Keywords: ${current.keywords.length === 0 ? 'none' : current.keywords.join(', ')}`,
  ];
};

const formatVersionPublishLine = (version: PackageVersion): string =>
{
  const line = `  ${version.version} ${version.state} ${version.publishedAt}`;

  if (version.publisher === null)
  {
    return line;
  }

  return `${line} by ${version.publisher.githubLogin} with a ${version.publisher.tokenKind} token`;
};

const formatVersionLine = (version: PackageVersion): string =>
{
  const line = `${formatVersionPublishLine(version)}, platform check: ${getVersionCheckState(version)}`;

  if (version.yank === null)
  {
    return line;
  }

  return `${line}, yanked ${version.yank.yankedAt}: ${version.yank.message}`;
};

export const infoCommand: Command<'info', InfoResult> = {
  run: async (input, context) =>
  {
    const name = parsePackageNameArgument(input.positionals, commandCatalogue.info.usage);

    if (!name.success)
    {
      return name;
    }

    const [document, downloads] = await Promise.all([
      context.registry.packages.getPackageDocument({ name: name.value }),
      context.registry.downloads.getPackageDownloads({ name: name.value }),
    ]);

    if (!document.success)
    {
      return document;
    }

    return {
      success: true,
      value: {
        document: document.value,
        weeklyDownloads: downloads.success ? downloads.value.weeklyDownloads : null,
      },
    };
  },
  text: (result) =>
  {
    return [
      `${formatPackageDisplayName(result.document.name)}, owned by ${result.document.owner}`,
      ...formatWeeklyDownloadsLines(result.weeklyDownloads),
      ...formatCurrentVersionLines(result.document.versions),
      'Versions:',
      ...result.document.versions.map(formatVersionLine),
    ].join('\n');
  },
};
