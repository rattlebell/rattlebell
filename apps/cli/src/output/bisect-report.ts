import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import {
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
} from '@rattlebell/contract/names';
import { formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { LeftOutReason, LeftOutVersion, ReplacedStart } from '../resolve/bisect/bisect-plan.ts';
import type {
  BisectOutcome,
  BisectOutcomeFound,
  BisectResult,
  Culprit,
  CulpritPackage,
} from '../resolve/bisect/bisect-result.ts';
import type { BisectStateRecord } from '../resolve/bisect/found-culprits.ts';
import type { Restore, RestoreNone } from '../resolve/bisect/restore.ts';
import type { Block, OutputReader, RichText, StatusRow } from './blocks.ts';

import { formatCount } from '../lib/format-count.ts';
import { formatPackageArgument } from '../lib/package-arguments.ts';
import { describeCheckAnswer } from '../resolve/answer-text.ts';
import { recordToAnswer } from '../resolve/bisect/found-culprits.ts';
import { isTimedOutPackage, listReachedPackages } from '../resolve/package-answers.ts';
import {
  buildNext,
  buildNote,
  buildStatus,
  buildStatusRow,
  parseAsideProse,
  parseProse,
  PROGRAM_CALL_START,
  shouldShowDetail,
} from './blocks.ts';
import { listContractChangeBlocks } from './contract-changes.ts';
import { listFindingBlocks } from './finding-blocks.ts';
import { buildChangeTable } from './package-changes.ts';
import { getAnswerRowState, listPackageLines, listPersonPackageBlocks } from './proof-report.ts';

const formatVersions = (
  packages: CulpritPackage[],
  getVersion: (found: CulpritPackage) => Version,
): string =>
{
  return packages.map((found) => formatPackageVersionDisplayName(found.name, getVersion(found))).join(' and ');
};

const formatGoodVersions = (culprit: Culprit): string =>
{
  return formatVersions(culprit.packages, (found) => found.lastGoodVersion);
};

const formatBadVersions = (culprit: Culprit): string =>
{
  return formatVersions(culprit.packages, (found) => found.firstBadVersion);
};

const listBroughtAlongLines = (culprit: Culprit): string[] =>
{
  return culprit.broughtAlong.map(({ name, version }) =>
  {
    return `${formatPackageVersionDisplayName(name, version)} came into the project only with ${
      formatBadVersions(culprit)
    }, so it can be at fault as well`;
  });
};

const buildSingleCulpritBlock = (culprit: Culprit): Block =>
{
  const isJoint = culprit.packages.length > 1;
  const breaksText = isJoint ? 'break the proof' : 'breaks the proof';
  const leftOutText = isJoint ? ', or versions left out before them,' : ', or a version left out before it,';
  // No single proof has to have held the last good versions of several packages together.
  const lines: RichText[] = [
    `The last ${isJoint ? 'versions a proof accepted are' : 'version that proves is'} ${formatGoodVersions(culprit)}`,
  ];

  if (isJoint)
  {
    lines.push('No proof told these packages apart, so nothing tells which of them is at fault');
  }

  lines.push(...listBroughtAlongLines(culprit));

  return buildStatus({
    state: 'broken',
    title: `${formatBadVersions(culprit)}${culprit.leftOut.length === 0 ? '' : leftOutText} ${breaksText}`,
    lines: lines,
  });
};

const buildSeveralCulpritsBlock = (culprits: Culprit[]): Block =>
{
  const namesText = culprits
    .map((culprit) => culprit.packages.map(({ name }) => formatPackageDisplayName(name)).join(' with '))
    .join(' and ');
  const culpritLines = culprits.flatMap((culprit) =>
  {
    const jointText = culprit.packages.length > 1 ? '; no proof told these packages apart' : '';

    return [
      `First without a proof: ${formatBadVersions(culprit)}, last with one: ${formatGoodVersions(culprit)}${jointText}`,
      ...listBroughtAlongLines(culprit),
    ];
  });

  return buildStatus({
    state: 'broken',
    title: `${namesText} break the proof only together`,
    lines: [
      ...culpritLines,
      'Each was tried beside the others at their current versions, so it is enough when one of them goes back',
    ],
  });
};

const listGoalBlocks = (culprit: Culprit, reader: OutputReader): Block[] =>
{
  const { unproved } = culprit;

  if (unproved.length === 0)
  {
    return [];
  }

  const body = reader.form === 'plain'
    ? listPackageLines(unproved, describeCheckAnswer)
    : listPersonPackageBlocks({
      packages: unproved,
      describeAnswer: describeCheckAnswer,
      isVerbose: reader.isVerbose,
    });

  return [{ kind: 'section', title: `Not proved with ${formatBadVersions(culprit)}`, body: body }];
};

const buildComparisonBlock = (found: CulpritPackage, reader: OutputReader): Block =>
{
  const { name, lastGoodVersion, firstBadVersion, comparison } = found;
  const title = `What changed from ${formatPackageVersionDisplayName(name, lastGoodVersion)} to ${firstBadVersion}`;

  switch (comparison.kind)
  {
    case 'compared':
      return {
        kind: 'section',
        title: title,
        body: listContractChangeBlocks({
          comparison: comparison,
          sides: { before: lastGoodVersion, after: formatPackageVersionDisplayName(name, firstBadVersion) },
          reader: reader,
        }),
      };
    case 'not-compared':
    {
      const callText = `bell diff ${formatPackageArgument(name, lastGoodVersion)} ${
        formatPackageArgument(name, firstBadVersion)
      }`;

      return {
        kind: 'section',
        title: title,
        body: [
          buildNote(
            parseProse(`Not compared: ${toOneLine(comparison.reason)}`),
            parseProse(`\`${callText}\` repeats the comparison`),
          ),
        ],
      };
    }
  }
};

const formatLeftOutReason = (reason: LeftOutReason): string =>
{
  switch (reason.kind)
  {
    case 'unanswered':
      return `no answer. ${toOneLine(reason.text)}`;
    case 'passed-over':
      return 'not tried, since no versions of the other packages were found that fit beside it';
    case 'not-held':
      return 'not tried, since the last set of versions that proves does not hold the package';
    case 'yanked':
    case 'too-young':
    case 'not-accepted':
    case 'combinations-unlisted':
    case 'not-listed':
    case 'unpublished':
      return formatVersionRefusal(reason);
  }
};

const listLeftOutBlocks = (leftOut: LeftOutVersion[]): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: leftOut,
    formatTitle: (count) =>
    {
      return `Left out: ${
        formatCount(count, 'version', 'versions')
      } between the last that proves and the first that does not`;
    },
    buildLines: ({ name, version, reason }) =>
    {
      return [parseProse(`${formatPackageVersionDisplayName(name, version)}: ${formatLeftOutReason(reason)}`)];
    },
    note: 'The first version that breaks the proof can be one of them',
  });
};

const listOpenPartnerBlocks = (names: PackageName[]): Block[] =>
{
  return names.length === 0
    ? []
    : [
      buildStatus({
        state: 'attention',
        title: 'One more package may belong to it',
        lines: [
          `It can be one of these: ${formatPackageDisplayNames(names)}`,
          'The proofs that would tell gave no answer',
        ],
      }),
    ];
};

const formatRestoreRefusal = (refusal: RestoreNone['refusal']): string =>
{
  switch (refusal.kind)
  {
    case 'no-graph':
      return 'None was found that leads to versions that fit together and that a proof accepted';
    case 'gave-up':
      return 'The search for versions that fit together with the last one that proves gave up; it found none, and it did not prove that there are none';
    case 'yanked':
    case 'too-young':
    case 'not-accepted':
    case 'combinations-unlisted':
    case 'not-listed':
    case 'unpublished':
      return `The last version that proves is held back: ${formatVersionRefusal(refusal)}`;
  }
};

const listRestoreBody = (restore: Restore, reader: OutputReader): Block[] =>
{
  switch (restore.kind)
  {
    case 'command':
    {
      // A person reads the call as the next step.
      const callLines = reader.form === 'plain'
        ? [parseProse(`Run \`${restore.command}\` to go back to the last version that proves; bell does not run it`)]
        : [];
      const addedLines = restore.addsDependencies.map((name) =>
      {
        return `${formatPackageDisplayName(name)} becomes a direct dependency, which the project does not list yet`;
      });
      const lines = [...callLines, ...addedLines];
      const movesBlock: Block = {
        kind: 'section',
        title: 'What moves along with it',
        body: [buildChangeTable(restore.movesAlong)],
      };

      return [
        ...(lines.length === 0 ? [] : [buildNote(...lines)]),
        ...(restore.movesAlong.length === 0 ? [] : [movesBlock]),
      ];
    }
    case 'none':
      return [
        buildNote(
          parseProse('No call of `bell add` brings the project back'),
          formatRestoreRefusal(restore.refusal),
        ),
      ];
    case 'unsettled':
      return [
        buildNote(
          parseProse('Whether a call of `bell add` brings the project back is not known'),
          parseProse(toOneLine(restore.reason)),
        ),
      ];
  }
};

const listRestoreBlocks = (restore: Restore, reader: OutputReader): Block[] =>
{
  const body = listRestoreBody(restore, reader);

  return body.length === 0 ? [] : [{ kind: 'section', title: 'The way back', body: body }];
};

const listNextBlocks = (restore: Restore): Block[] =>
{
  return restore.kind === 'command'
    ? [
      buildNext({
        command: restore.command.slice(PROGRAM_CALL_START.length),
        text: 'go back to the last version that proves',
      }),
    ]
    : [];
};

const listFoundBlocks = (outcome: BisectOutcomeFound, reader: OutputReader): Block[] =>
{
  const { culprits } = outcome;

  return [
    culprits.length === 1 ? buildSingleCulpritBlock(culprits[0]) : buildSeveralCulpritsBlock(culprits),
    ...culprits.flatMap((culprit) => listGoalBlocks(culprit, reader)),
    ...culprits.flatMap((culprit) => culprit.packages.map((found) => buildComparisonBlock(found, reader))),
    ...listLeftOutBlocks(culprits.flatMap((culprit) => culprit.leftOut)),
    ...listOpenPartnerBlocks(outcome.openPartners),
  ];
};

const buildProjectBlock = (hasMovedPackages: boolean): Block =>
{
  const causeText = hasMovedPackages
    ? 'The project is refused with the earlier versions too, so no update is at fault'
    : 'No package moved since the earlier lockfile, so no update is at fault';

  return buildStatus({ state: 'broken', title: 'The change lies in the project itself', lines: [causeText] });
};

const buildUnansweredBlock = (title: string, line: string): Block =>
{
  return buildStatus({ state: 'attention', title: `No answer: ${title}`, lines: [line] });
};

const listOutcomeBlocks = (result: BisectResult, reader: OutputReader): Block[] =>
{
  const { outcome } = result;

  switch (outcome.kind)
  {
    case 'nothing-broken':
      return [
        buildStatus({ state: 'verdict', title: 'Nothing is broken', lines: ['The project proves as it stands'] }),
      ];
    case 'project':
      return [buildProjectBlock(outcome.hasMovedPackages)];
    case 'found':
      return listFoundBlocks(outcome, reader);
    case 'current-unanswered':
      return [
        buildUnansweredBlock(
          'nothing tells whether the project proves as it stands',
          'So nothing tells either whether an update broke it',
        ),
      ];
    case 'earlier-unanswered':
      return [
        buildUnansweredBlock(
          'nothing tells whether the project proves with the earlier versions',
          'The cause can be an update or the project itself',
        ),
      ];
    case 'earlier-unreachable':
      return [
        buildUnansweredBlock(
          'the project could not be tried with all of its earlier versions',
          'It is refused with the versions it could take instead, which does not say how it stood with the earlier ones',
        ),
      ];
    case 'packages-unanswered':
      return [
        buildUnansweredBlock(
          'the proofs that would name the package gave none',
          `It can still be one of these: ${formatPackageDisplayNames(outcome.names)}`,
        ),
      ];
    case 'interrupted':
      return [
        buildUnansweredBlock(
          'the run was interrupted',
          `It had tried ${formatCount(result.states.length, 'set of versions', 'sets of versions')}`,
        ),
      ];
  }
};

const formatReplacedStart = (start: ReplacedStart): string =>
{
  const reasonText = start.refusal === null
    ? 'the ranges of the packages, or what the platform accepted them with, keep it out'
    : formatVersionRefusal(start.refusal);

  return `${
    formatPackageVersionDisplayName(start.name, start.startVersion)
  } instead of ${start.earlierVersion}: ${reasonText}`;
};

const listReplacedStartBlocks = (replacedStarts: ReplacedStart[]): Block[] =>
{
  return listFindingBlocks({
    state: 'attention',
    items: replacedStarts,
    formatTitle: (count) => `Not tried at the earlier version: ${formatCount(count, 'package', 'packages')}`,
    buildLines: (start) => [formatReplacedStart(start)],
    note: null,
  });
};

const formatStateVersions = (record: BisectStateRecord): string =>
{
  return record.versions.length === 0
    ? 'The project as it stands'
    : record.versions.map(({ name, version }) => formatPackageVersionDisplayName(name, version)).join(', ');
};

const listMissingAnswerLines = (record: BisectStateRecord): RichText[] =>
{
  if (record.kind === 'not-proved')
  {
    return [parseProse(toOneLine(record.reason))];
  }

  return listReachedPackages(record.unproved).map((crate) =>
  {
    return `${formatPackageVersionDisplayName(crate.name, crate.version)}: ${describeCheckAnswer(crate.answer).clause}`;
  });
};

const buildStateRow = (record: BisectStateRecord): StatusRow =>
{
  const answer = recordToAnswer(record);

  return buildStatusRow({
    state: record.kind === 'proved' ? getAnswerRowState(record.answer) : 'attention',
    title: `${formatStateVersions(record)}: ${answer === 'none' ? 'no answer' : answer}`,
    lines: answer === 'none' ? listMissingAnswerLines(record) : [],
  });
};

// Whether the outcome rests on the state in a way its own text does not name.
const isDecidingState = (result: BisectResult, record: BisectStateRecord): boolean =>
{
  switch (result.outcome.kind)
  {
    case 'nothing-broken':
    case 'found':
    case 'current-unanswered':
    case 'earlier-unanswered':
      return false;
    case 'project':
    case 'earlier-unreachable':
      return record === result.states.at(-1);
    case 'packages-unanswered':
    case 'interrupted':
      return true;
  }
};

const listStateBlocks = (result: BisectResult, reader: OutputReader): Block[] =>
{
  const shown = result.states.filter((record) =>
  {
    return shouldShowDetail(reader) || recordToAnswer(record) === 'none' || isDecidingState(result, record);
  });

  return shown.length === 0
    ? []
    : [{
      kind: 'section',
      title: 'Versions tried',
      body: [{ kind: 'status', rows: shown.map(buildStateRow), body: [] }],
    }];
};

const listTimeoutBlocks = (result: BisectResult): Block[] =>
{
  const isTimedOut = result.states.some((record) =>
  {
    return record.kind === 'proved' && recordToAnswer(record) === 'none' && record.unproved.some(isTimedOutPackage);
  });

  return isTimedOut
    ? [buildNote(parseAsideProse('The timeout stopped a proof. A higher `--timeout` may answer it'))]
    : [];
};

const listClosingBlocks = (outcome: BisectOutcome, reader: OutputReader): Block[] =>
{
  if (outcome.kind !== 'found')
  {
    return [];
  }

  return [
    ...listRestoreBlocks(outcome.restore, reader),
    buildNote(
      parseAsideProse(
        'The search stopped here and did not judge every other update: if `bell check` still refuses the project after the way back, one more `bell bisect` finds the next',
      ),
    ),
    ...listNextBlocks(outcome.restore),
  ];
};

export const listBisectBlocks = (result: BisectResult, reader: OutputReader): Block[] =>
{
  return [
    ...listOutcomeBlocks(result, reader),
    ...listReplacedStartBlocks(result.replacedStarts),
    ...listStateBlocks(result, reader),
    ...listTimeoutBlocks(result),
    ...listClosingBlocks(result.outcome, reader),
  ];
};
