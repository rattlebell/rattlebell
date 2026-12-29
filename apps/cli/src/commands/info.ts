import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { ReleaseAgeSettings, ReleaseAgeWait } from '@rattlebell/resolver/version-refusals';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { MINIMUM_RELEASE_AGE_DEFAULT_HOURS } from '@rattlebell/contract/limits';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import {
  findNewestResolvableVersion,
  findPublishedDeprecation,
  getVersionCheckState,
  isVersionResolvable,
} from '@rattlebell/contract/package-document';
import { formatDeprecationLine } from '@rattlebell/contract/version-notice-text';
import {
  defaultReleaseAgeSettings,
  findReleaseAgeWait,
  formatReleaseAgeWait,
} from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext } from '../command.ts';
import type { Block, OutputReader, RichText } from '../output/blocks.ts';

import { formatNumber } from '../lib/format-number.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { formatIsoTime } from '../output/format-iso-time.ts';

// Every version holds a list of advisories, as scripts read it since bell 0.14.0, also where the registry sent none.
type InfoDocument = Omit<PackageDocument, 'versions'> & {
  versions: (PackageVersion & Required<Pick<PackageVersion, 'advisories'>>)[];
};

export type InfoResult = {
  document: InfoDocument;
  // false where the registry sent a version without its advisories, so an empty list says nothing about that version.
  servesAdvisories: boolean;
  // null when the registry did not answer the downloads, such as one that predates their route.
  weeklyDownloads: number | null;
  // The published versions the minimum release age still holds back, by their order in the document, none of them
  // yanked. Whether an install takes one after its wait is a matter of its platform check too.
  tooYoung: YoungInfoVersion[];
};

type YoungInfoVersion = ReleaseAgeWait & {
  version: Version;
};

const NO_VALUE_TEXT = 'none';

// The repository and the keywords of the version the package page details; none without a version that is
// published and not yanked.
const listCurrentVersionRows = (versions: PackageVersion[]): string[][] =>
{
  const current = findNewestResolvableVersion(versions);

  if (current === null)
  {
    return [];
  }

  return [
    ['Newest', current.version],
    ['Repository', current.repository ?? NO_VALUE_TEXT],
    ['Keywords', current.keywords.length === 0 ? NO_VALUE_TEXT : current.keywords.join(', ')],
  ];
};

const buildPackageTable = (result: InfoResult): Block =>
{
  const downloadRows = result.weeklyDownloads === null
    ? []
    : [['Weekly downloads', formatNumber(result.weeklyDownloads)]];

  return {
    kind: 'table',
    header: null,
    rows: [
      ['Owner', result.document.owner],
      ...listCurrentVersionRows(result.document.versions),
      ...downloadRows,
    ],
  };
};

// One deprecation often marks many versions, so its message stands here once and not in their rows.
const listDeprecationBlocks = (versions: PackageVersion[], reader: OutputReader): Block[] =>
{
  const publishedCount = versions.filter((version) => version.state === 'published').length;
  const deprecations = versions.map(findPublishedDeprecation).filter((deprecation) => deprecation !== null);

  if (deprecations.length === 0)
  {
    return [];
  }

  const lines = deprecations.map((deprecation) =>
  {
    return formatDeprecationLine(formatIsoTime(deprecation.deprecatedAt, reader), deprecation);
  });
  const reachText = deprecations.length === publishedCount
    ? 'every published version'
    : `${formatNumber(deprecations.length)} of ${formatNumber(publishedCount)} published versions`;

  return [buildStatus({ state: 'attention', title: `Deprecated: ${reachText}`, lines: [...new Set(lines)] })];
};

const formatPublisher = (version: PackageVersion): string =>
{
  return version.publisher === null
    ? '-'
    : `${version.publisher.githubLogin} (${version.publisher.tokenKind} token)`;
};

const formatPlatformCheck = (version: PackageVersion): RichText =>
{
  const state = getVersionCheckState(version);

  return state === 'refused' ? [{ role: 'broken', text: state }] : state;
};

// What a reader should know of the version beside its platform check; null for nothing. The message of a yank comes last,
// so the words of its author pass for none of bell.
const formatVersionNote = (params: {
  version: PackageVersion;
  wait: ReleaseAgeWait | null;
  reader: OutputReader;
}): string | null =>
{
  const { yank } = params.version;
  const deprecation = findPublishedDeprecation(params.version);
  const notes = [
    params.wait === null ? null : formatReleaseAgeWait(params.wait),
    deprecation === null ? null : `deprecated ${formatIsoTime(deprecation.deprecatedAt, params.reader)}`,
    yank === null
      ? null
      : `yanked ${formatIsoTime(yank.yankedAt, params.reader)}: ${toVersionNoticeLine(yank.message)}`,
  ].filter((note) => note !== null);

  return notes.length === 0 ? null : notes.join(', ');
};

const versionColumns = ['Version', 'State', 'Published', 'Publisher', 'Platform check'];

const buildVersionTable = (result: InfoResult, reader: OutputReader): Block =>
{
  const rows = result.document.versions.map((version): RichText[] =>
  {
    const note = formatVersionNote({
      version: version,
      wait: result.tooYoung.find((young) => young.version === version.version) ?? null,
      reader: reader,
    });
    const cells: RichText[] = [
      version.version,
      version.state,
      formatIsoTime(version.publishedAt, reader),
      formatPublisher(version),
      formatPlatformCheck(version),
    ];

    return note === null ? cells : [...cells, [{ role: 'attention', text: note }]];
  });

  return { kind: 'table', header: versionColumns, rows: rows };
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

const fillAdvisories = (document: PackageDocument): InfoDocument =>
{
  return {
    ...document,
    versions: document.versions.map((version) =>
    {
      return { ...version, advisories: version.advisories ?? [] };
    }),
  };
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
        document: fillAdvisories(document.value),
        servesAdvisories: document.value.versions.every((version) => version.advisories !== undefined),
        weeklyDownloads: downloads.success ? downloads.value.weeklyDownloads : null,
        tooYoung: listYoungVersions({
          document: document.value,
          settings: await loadReleaseAgeSettings(context),
          now: context.now(),
        }),
      },
    };
  },
  blocks: (result, reader) =>
  {
    return [
      buildNote(formatPackageDisplayName(result.document.name)),
      buildPackageTable(result),
      ...listDeprecationBlocks(result.document.versions, reader),
      buildVersionTable(result, reader),
    ];
  },
};
