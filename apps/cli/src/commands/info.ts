import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { MINIMUM_RELEASE_AGE_DEFAULT_HOURS } from '@rattlebell/contract/limits';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import {
  findNewestResolvableVersion,
  getVersionCheckState,
  isVersionResolvable,
} from '@rattlebell/contract/package-document';

import type { Command, CommandContext } from '../command.ts';
import type { ReleaseAgeSettings, ReleaseAgeWait } from '../resolve/version-refusals.ts';

import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { findReleaseAgeWait, formatReleaseAgeWait } from '../resolve/version-refusals.ts';

export type InfoResult = {
  document: PackageDocument;
  // null when the registry did not answer the downloads, such as one that predates their route.
  weeklyDownloads: number | null;
  // The published versions the minimum release age still holds back, by their order in the document, none of them
  // yanked. Whether an install takes one after its wait is a matter of its platform check too.
  tooYoung: YoungInfoVersion[];
};

type YoungInfoVersion = ReleaseAgeWait & {
  version: Version;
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

const formatVersionLine = (version: PackageVersion, wait: ReleaseAgeWait | null): string =>
{
  const line = `${formatVersionPublishLine(version)}, platform check: ${getVersionCheckState(version)}`;

  if (version.yank !== null)
  {
    return `${line}, yanked ${version.yank.yankedAt}: ${version.yank.message}`;
  }

  return wait === null ? line : `${line}, ${formatReleaseAgeWait(wait)}`;
};

const defaultReleaseAgeSettings: ReleaseAgeSettings = {
  minimumReleaseAgeHours: MINIMUM_RELEASE_AGE_DEFAULT_HOURS,
  minimumReleaseAgeExclude: [],
};

// Those of the project around the command. bell info answers outside a project too, and says when it cannot read one.
const loadReleaseAgeSettings = async (context: CommandContext): Promise<ReleaseAgeSettings> =>
{
  const project = await loadProject(context.cwd);

  if (project.success)
  {
    return project.value.manifest;
  }

  if (project.error.code !== 'manifest-not-found')
  {
    context.report({
      kind: 'notice',
      text:
        `The minimum release age counts as ${MINIMUM_RELEASE_AGE_DEFAULT_HOURS} hours here, the default. ${project.error.message}`,
    });
  }

  return defaultReleaseAgeSettings;
};

const listYoungVersions = (params: {
  document: PackageDocument;
  settings: ReleaseAgeSettings;
  now: Date;
}): YoungInfoVersion[] =>
{
  return params.document.versions.filter(isVersionResolvable).flatMap((version): YoungInfoVersion[] =>
  {
    const wait = findReleaseAgeWait({
      settings: params.settings,
      now: params.now,
      name: params.document.name,
      publishedAt: version.publishedAt,
    });

    return wait === null ? [] : [{ version: version.version, ...wait }];
  });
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
        tooYoung: listYoungVersions({
          document: document.value,
          settings: await loadReleaseAgeSettings(context),
          now: context.now(),
        }),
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
      ...result.document.versions.map((version) =>
      {
        return formatVersionLine(version, result.tooYoung.find((young) => young.version === version.version) ?? null);
      }),
    ].join('\n');
  },
};
