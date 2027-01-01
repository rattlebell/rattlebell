import type { CheckRun, PackageCheck, ProgramSet } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { PackageScoreReading } from '@rattlebell/contract/package-scores';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';
import type { Version } from '@rattlebell/contract/versions';
import type { CandidateContext, ReleaseAgeWait } from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import {
  compilerTargetSchema,
  compilerTargetTexts,
  DEFAULT_COMPILER_DISTRIBUTION,
  formatCompilerKey,
  formatCompilerText,
  isSameCompiler,
  sortCompilersNewestFirst,
} from '@rattlebell/contract/compilers';
import { toOneLine, toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { formatChoices } from '@rattlebell/contract/format-choices';
import { MINIMUM_RELEASE_AGE_DEFAULT_HOURS, SIMILAR_PACKAGE_MAX_COUNT } from '@rattlebell/contract/limits';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import {
  findCountingCheck,
  findNewestResolvableVersion,
  findPublishedDeprecation,
  getVersionCheckState,
  isVersionResolvable,
} from '@rattlebell/contract/package-document';
import { formatDeprecationLine } from '@rattlebell/contract/version-notice-text';
import {
  buildCandidateContext,
  findBindingReleaseAgeWait,
  findListedVersion,
  formatReleaseAgeWait,
} from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext } from '../command.ts';
import type { Block, OutputReader, RichText, Span } from '../output/blocks.ts';

import { buildEndingFetch } from '../lib/ending-fetch.ts';
import { formatNumber } from '../lib/format-number.ts';
import { formatPackageScore } from '../lib/format-package-score.ts';
import { loadLockfile } from '../lib/lockfile.ts';
import { formatPackageArgument, formatPackageCall, parsePackageArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { formatIsoTime } from '../output/format-iso-time.ts';
import { describeCheckAnswer } from '../resolve/answer-text.ts';
import { listAvailableTargets } from '../resolve/published-program.ts';

// Every version holds a list of advisories, as scripts read it since bell 0.14.0, also where the registry sent none.
type InfoDocument = Omit<PackageDocument, 'versions'> & {
  versions: (PackageVersion & Required<Pick<PackageVersion, 'advisories'>>)[];
};

type PackageStats = {
  // Each null means the registry did not answer that request or the command ran offline.
  score: PackageScoreReading | null;
  // null for a private package too, which has no likes.
  likeCount: number | null;
  // Follows from likeCount, and stays because scripts read it from the --json result.
  starCount: number | null;
};

export type InfoResult = {
  document: InfoDocument;
  // null when the command ran offline.
  visibility: PackageVisibility | null;
  // false where the registry sent a version without its advisories, so an empty list says nothing about that version.
  servesAdvisories: boolean;
  // null when the registry did not answer the downloads, such as one that predates their route, and for a private
  // package, which has none.
  weeklyDownloads: number | null;
  // Only for --stats. A score names the version it measures, even for an enquiry about another version.
  stats?: PackageStats;
  // The published versions the minimum release age still holds back, by their order in the document, none of them
  // yanked and none a fix that skips that age. Whether an install takes one after its wait is a matter of its platform
  // check too.
  tooYoung: YoungInfoVersion[];
  // Only for a call naming an exact version. A later run can still be in the queue while the version has a verdict.
  versionDetail?: { version: Version; latestCheck: CheckRun | null; };
};

type YoungInfoVersion = ReleaseAgeWait & {
  version: Version;
};

const NO_VALUE_TEXT = 'none';

// The version named, or the newest published version that is not yanked.
const findShownVersion = (result: InfoResult): PackageVersion | null =>
{
  const { versions } = result.document;

  return result.versionDetail === undefined ? findNewestResolvableVersion(versions) : versions[0] ?? null;
};

const listCurrentVersionRows = (result: InfoResult): string[][] =>
{
  const current = findShownVersion(result);

  if (current === null)
  {
    return [];
  }

  return [
    [result.versionDetail === undefined ? 'Newest' : 'Version', current.version],
    ['Repository', current.repository ?? NO_VALUE_TEXT],
    ['Keywords', current.keywords.length === 0 ? NO_VALUE_TEXT : current.keywords.join(', ')],
  ];
};

const formatScoreReading = (reading: PackageScoreReading | null): string =>
{
  if (reading === null)
  {
    return 'unavailable';
  }

  switch (reading.state)
  {
    case 'not-scored':
      return 'not scored yet';
    case 'no-public-functions':
      return `no public functions (${reading.version})`;
    case 'scored':
      return `${formatPackageScore(reading)} (${reading.version})`;
  }
};

const listStatsRows = (result: InfoResult): string[][] =>
{
  const { stats } = result;

  if (stats === undefined)
  {
    return [];
  }

  const scoreRow = ['Contract score', formatScoreReading(stats.score)];

  return result.visibility === 'private'
    ? [scoreRow]
    : [scoreRow, ['Package likes', stats.likeCount === null ? 'unavailable' : formatNumber(stats.likeCount)]];
};

const buildPackageTable = (result: InfoResult): Block =>
{
  const downloadRows = result.weeklyDownloads === null
    ? []
    : [[
      result.versionDetail === undefined ? 'Weekly downloads' : 'Weekly package downloads',
      formatNumber(result.weeklyDownloads),
    ]];

  return {
    kind: 'table',
    header: null,
    rows: [
      ['Owner', result.document.owner],
      ...(result.visibility === 'private' ? [['Visibility', result.visibility]] : []),
      ...listCurrentVersionRows(result),
      ...downloadRows,
      ...listStatsRows(result),
    ],
  };
};

// For one accepted combination, show the files and the local builds bell x knows about on any machine.
const listProgramRows = (set: ProgramSet): string[][] =>
{
  const rows: string[][] = [];

  for (const [name, entries] of Map.groupBy(set.programs, (program) => program.name))
  {
    const available = listAvailableTargets(entries, compilerTargetSchema.options);
    const blocked = entries.some((entry) => entry.state === 'withheld' && entry.cause?.kind === 'blocked');

    for (const target of compilerTargetSchema.options)
    {
      const entry = entries.find((candidate) => candidate.target === target);

      if (available.includes(target))
      {
        rows.push([name, compilerTargetTexts[target], entry?.state === 'served' ? 'proved file' : 'local build']);
      }
      else if (entry !== undefined)
      {
        rows.push([name, compilerTargetTexts[target], blocked ? 'blocked' : 'withheld']);
      }
    }
  }

  return rows;
};

const listProgramBlocks = (version: PackageVersion | null): Block[] =>
{
  const check = version === null || !isVersionResolvable(version) ? null : findCountingCheck(version, null);

  if (check?.state !== 'accepted' || check.programSets === undefined)
  {
    return [];
  }

  // A package can offer different programs with different versions below it. Count the combinations for each row.
  const counts = Map.groupBy(check.programSets.flatMap(listProgramRows), (row) => row.join(' '));
  const total = check.acceptedCombinations.length;
  const header = ['Program', 'Target', 'Source', ...(total > 1 ? ['Combinations'] : [])];
  const rows = [...counts].toSorted(([left], [right]) => compareCodeUnits(left, right)).flatMap(([, matches]) =>
  {
    const [row] = matches;

    return row === undefined ? [] : [[...row, ...(total > 1 ? [`${matches.length} of ${total}`] : [])]];
  });

  return rows.length === 0 ? [] : [{ kind: 'table', header: header, rows: rows }];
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
  if (version.publisher !== null)
  {
    return `${version.publisher.githubLogin} (${version.publisher.tokenKind} token)`;
  }

  return version.trustedPublisher === null ? '-' : 'GitHub Actions';
};

// Keep the variable-length workflow details in the last column, the one a terminal wraps.
const listVersionDetails = (version: PackageVersion, note: string | null): Span[] =>
{
  const details: Span[] = [];
  const workflow = version.trustedPublisher;

  if (version.publisher === null && workflow !== null)
  {
    const environment = workflow.environment === null ? '' : `, environment ${workflow.environment}`;

    details.push({ role: 'content', text: toOneLine(`${workflow.repository}, ${workflow.workflow}${environment}`) });
  }

  if (note !== null)
  {
    details.push({ role: 'attention', text: details.length === 0 ? note : `, ${note}` });
  }

  return details;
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

    const details = listVersionDetails(version, note);

    return details.length === 0 ? cells : [...cells, details];
  });

  return { kind: 'table', header: versionColumns, rows: rows };
};

// That of the project around the command, as an update of it judges. bell info answers outside a project too, and says
// which file of one it cannot read.
const loadJudgingContext = async (context: CommandContext): Promise<CandidateContext> =>
{
  const now = context.now();
  const project = await loadProject(context.cwd);

  if (!project.success)
  {
    if (project.error.code !== 'manifest-not-found')
    {
      context.report({
        kind: 'notice',
        text:
          `The minimum release age counts as ${MINIMUM_RELEASE_AGE_DEFAULT_HOURS} hours here, the default. ${project.error.message}`,
      });
    }

    return buildCandidateContext({ now: now });
  }

  const { folderPath, manifest } = project.value;
  const lockfile = await loadLockfile(folderPath);

  if (!lockfile.success)
  {
    context.report({
      kind: 'notice',
      text: `The minimum release age counts here as in a project without a lockfile. ${lockfile.error.message}`,
    });

    return buildCandidateContext({ root: manifest, now: now });
  }

  return buildCandidateContext({
    root: manifest,
    compiler: lockfile.value?.toolchain?.compiler ?? null,
    now: now,
    locked: lockfile.value,
  });
};

const listYoungVersions = (params: {
  context: CandidateContext;
  // Whole, since the versions around a version decide whether it waits.
  document: PackageDocument;
  shownVersions: PackageVersion[];
}): YoungInfoVersion[] =>
{
  return params.shownVersions.filter(isVersionResolvable).flatMap((version): YoungInfoVersion[] =>
  {
    const wait = findBindingReleaseAgeWait({ context: params.context, document: params.document, version: version });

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

// Match the verdict of the table. With no verdict, ask about the newest check in the state the table shows.
const findListedCheck = (version: PackageVersion): PackageCheck | null =>
{
  const check = findCountingCheck(version, null);

  if (check !== null)
  {
    return check;
  }

  const state = getVersionCheckState(version);

  return sortCompilersNewestFirst(version.checks).find((candidate) =>
  {
    return candidate.compiler.distribution === DEFAULT_COMPILER_DISTRIBUTION && candidate.state === state;
  }) ?? null;
};

const loadLatestCheck = async (
  context: CommandContext,
  name: PackageName,
  version: PackageVersion,
): Promise<CheckRun | null> =>
{
  const check = findListedCheck(version);

  if (context.offline !== null || check === null)
  {
    return null;
  }

  const run = await context.registry.packages.getCheckRun({
    name: name,
    version: version.version,
    compiler: formatCompilerKey(check.compiler),
  });

  if (
    run.success && run.value.name === name && run.value.version === version.version
    && isSameCompiler(run.value.compiler, check.compiler)
  )
  {
    return run.value;
  }

  const reason = run.success ? 'The registry answered for a different check.' : run.error.message;

  context.report({
    kind: 'notice',
    text: `The latest check of ${formatPackageVersionDisplayName(name, version.version)} is unavailable. ${reason}`,
  });

  return null;
};

const listLatestCheckBlocks = (run: CheckRun | null): Block[] =>
{
  if (run === null)
  {
    return [];
  }

  const title = `Latest check with ${formatCompilerText(run.compiler)}`;

  if (run.progress !== 'finished')
  {
    return [buildStatus({ state: 'attention', title: title, detail: run.progress })];
  }

  const description = describeCheckAnswer(run.answer);

  return [buildStatus({
    state: run.answer.state === 'accepted' ? 'done' : 'attention',
    title: title,
    lines: [description.clause, ...description.goalLines.map((goal) => goal.text)],
  })];
};

// A search can also match descriptions and keywords. Only the similar names answer a spelling mistake.
const loadPackageError = async (context: CommandContext, name: PackageName, error: BellError): Promise<BellError> =>
{
  if (error.code !== 'not-found' || context.offline !== null)
  {
    return error;
  }

  // The missing package is already known. Give a slow search only a short time to add a hint.
  const client = context.registryReading.openClient(buildEndingFetch(context.fetch, AbortSignal.timeout(2000)));
  const found = await client.search.findPackages({ query: name, keyword: null });

  if (!found.success)
  {
    return error;
  }

  const alternatives = new Set(found.value.similarPackages.map((listing) => listing.name));
  alternatives.delete(name);

  if (alternatives.size === 0)
  {
    return error;
  }

  const names = [...alternatives].slice(0, SIMILAR_PACKAGE_MAX_COUNT).map(formatPackageDisplayName);

  return { ...error, fix: `${error.fix} Did you mean ${formatChoices(names)}?`.trimStart() };
};

const loadPackageStats = async (context: CommandContext, name: PackageName): Promise<PackageStats> =>
{
  if (context.offline !== null)
  {
    return { score: null, likeCount: null, starCount: null };
  }

  const [score, stars] = await Promise.all([
    context.registry.packages.getPackageScore({ name: name }),
    context.registry.stars.getPackageStars({ name: name }),
  ]);
  const likeCount = stars.success ? stars.value.starCount : null;

  return { score: score.success ? score.value : null, likeCount: likeCount, starCount: likeCount };
};

export const infoCommand: Command<'info', InfoResult> = {
  run: async (input, context) =>
  {
    const argument = parsePackageArgument(input.positionals, commandCatalogue.info.usage);

    if (!argument.success)
    {
      return argument;
    }

    const { name, version } = argument.value;
    const [document, downloads] = await Promise.all([
      context.registry.packages.getPackageDocument({ name: name }),
      context.registry.downloads.getPackageDownloads({ name: name }),
    ]);

    if (!document.success)
    {
      return { success: false, error: await loadPackageError(context, name, document.error) };
    }

    const selected = version === null ? null : findListedVersion(document.value, version);

    if (version !== null && selected === null)
    {
      const list = formatPackageCall({
        context: context,
        commandText: 'bell info',
        options: {},
        name: name,
        version: null,
      });

      return {
        success: false,
        error: {
          code: 'version-unsatisfied',
          message: `The registry does not list ${formatPackageArgument(name, version)}.`,
          fix: `Run \`${list}\` to see the versions it lists.`,
        },
      };
    }

    const shown = selected === null ? document.value : { ...document.value, versions: [selected] };
    const [stats, latestCheck, judgingContext] = await Promise.all([
      input.options.stats ? loadPackageStats(context, name) : null,
      selected === null ? null : loadLatestCheck(context, name, selected),
      loadJudgingContext(context),
    ]);

    return {
      success: true,
      value: {
        ...selected === null ? {} : { versionDetail: { version: selected.version, latestCheck: latestCheck } },
        ...stats === null ? {} : { stats: stats },
        document: fillAdvisories(shown),
        visibility: context.registryReading.findVisibility(name),
        servesAdvisories: shown.versions.every((entry) => entry.advisories !== undefined),
        weeklyDownloads: downloads.success ? downloads.value.weeklyDownloads : null,
        tooYoung: listYoungVersions({
          context: judgingContext,
          document: document.value,
          shownVersions: shown.versions,
        }),
      },
    };
  },
  blocks: (result, reader) =>
  {
    return [
      buildNote(formatPackageDisplayName(result.document.name)),
      buildPackageTable(result),
      ...listProgramBlocks(findShownVersion(result)),
      ...listDeprecationBlocks(result.document.versions, reader),
      buildVersionTable(result, reader),
      ...listLatestCheckBlocks(result.versionDetail?.latestCheck ?? null),
    ];
  },
};
