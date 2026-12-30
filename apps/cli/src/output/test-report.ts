import type { PackageName } from '@rattlebell/contract/names';
import type {
  ListedTest,
  TestAnswer,
  TestAnswerTarget,
  TestFailure,
  TestListing,
  TestResult,
} from '@rattlebell/contract/test-command';

import type { Block, OutputReader, RichText } from './blocks.ts';

import { quoteForeignText, toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { cutMessage, cutToMessageEnd } from '@rattlebell/contract/reported-text';

import { formatCount } from '../lib/format-count.ts';
import { formatDuration } from '../lib/format-duration.ts';
import { formatNumber } from '../lib/format-number.ts';
import { formatSourceMessage, formatSourcePlace, formatTrust, splitForeignLines } from '../resolve/answer-text.ts';
import { buildAside, buildNote, buildStatus, parseAsideProse, parseProse } from './blocks.ts';
import { countAnswers } from './proof-report.ts';

const SHOWN_LINE_MAX_COUNT = 20;

const PRINTED_LINE_INDENT = '  ';

// Which part of a text a reader without --verbose sees.
type TextBound = {
  cutText: (text: string) => string;
  cutLines: (lines: string[]) => string[];
};

// A message says first what is wrong.
const messageBound: TextBound = {
  cutText: cutMessage,
  cutLines: (lines) => lines.slice(0, SHOWN_LINE_MAX_COUNT),
};

// What stands right above a failure is what its reader looks for.
const printedTextBound: TextBound = {
  cutText: cutToMessageEnd,
  cutLines: (lines) => lines.slice(-SHOWN_LINE_MAX_COUNT),
};

const formatTarget = (target: TestAnswerTarget): string =>
{
  switch (target.kind)
  {
    case 'library':
      return 'the library';
    case 'program':
      return `the program ${target.name}`;
    case 'test-file':
      return `tests/${target.name}`;
    case 'internal-crate':
      return `the internal crate ${target.name}`;
    case 'documentation':
      return 'the docs';
  }
};

// How much the shown lines lack of all of them; null where they lack nothing. The one at the cut may be a part of its
// line.
const formatHiddenPart = (lines: string[], shownLines: string[]): string | null =>
{
  const hiddenLineCount = lines.length - shownLines.length;

  if (hiddenLineCount > 0)
  {
    return formatCount(hiddenLineCount, 'line', 'lines');
  }

  const hiddenLength = lines.join('\n').length - shownLines.join('\n').length;

  return hiddenLength > 0 ? formatCount(hiddenLength, 'character', 'characters') : null;
};

type ShownText = {
  lines: string[];
  // Says that something is left out; empty where nothing is.
  hiddenNotes: RichText[];
};

const boundForeignText = (text: string, bound: TextBound, isVerbose: boolean): ShownText =>
{
  const lines = splitForeignLines(text);

  if (isVerbose)
  {
    return { lines: lines, hiddenNotes: [] };
  }

  const shownLines = bound.cutLines(bound.cutText(lines.join('\n')).split('\n'));
  const hiddenText = formatHiddenPart(lines, shownLines);

  return {
    lines: shownLines,
    hiddenNotes: hiddenText === null ? [] : [parseAsideProse(`${hiddenText} left out, \`--verbose\` shows all`)],
  };
};

const listPrintedLines = (printedText: string, isVerbose: boolean): RichText[] =>
{
  const text = printedText.trimEnd();

  if (text === '')
  {
    return [];
  }

  const shownText = boundForeignText(text, printedTextBound, isVerbose);

  return [
    buildAside('It printed:'),
    ...shownText.hiddenNotes,
    ...shownText.lines.map((line) => line.trim() === '' ? '' : `${PRINTED_LINE_INDENT}${line}`),
  ];
};

export const formatFailureOrigin = (failure: TestFailure, projectName: PackageName): string =>
{
  // A place is relative to its package, so one of another package is named with it.
  const packageText = failure.crateName === projectName ? '' : `${formatPackageDisplayName(failure.crateName)} `;
  const placeText = failure.place === null ? '' : formatSourcePlace(failure.place);

  return `${packageText}${placeText}`.trim();
};

const listMessageLines = (failure: TestFailure, projectName: PackageName, isVerbose: boolean): RichText[] =>
{
  const originText = formatFailureOrigin(failure, projectName);
  const shownText = boundForeignText(failure.message, messageBound, isVerbose);
  const messageText = formatSourceMessage(shownText.lines.join('\n'));

  return [originText === '' ? messageText : `${originText}: ${messageText}`, ...shownText.hiddenNotes];
};

export const formatFailureTitle = (test: ListedTest): string =>
{
  return `${toOneLine(test.name)} in ${formatTarget(test.target)} failed`;
};

const listFailureBlocks = (report: TestResult, reader: OutputReader): Block[] =>
{
  return report.tests.flatMap((test): Block[] =>
  {
    return test.outcome === 'failed'
      ? [buildStatus({
        state: 'broken',
        title: formatFailureTitle(test),
        lines: [
          ...listMessageLines(test.failure, report.name, reader.isVerbose),
          ...listPrintedLines(test.failure.printedText, reader.isVerbose),
        ],
      })]
      : [];
  });
};

const buildProofLine = (report: TestResult): RichText =>
{
  if (report.proof === null)
  {
    return parseProse('Nothing here is proved, as far as bell knows: `bell prove` tries it');
  }

  const { packages, provedBy } = report.proof;
  const provedCount = countAnswers(packages, 'accepted');
  const originText = `by a \`${provedBy}\` of these sources`;
  const isProjectProved = packages.some((crate) => crate.name === report.name && crate.answer.state === 'accepted');

  if (!isProjectProved)
  {
    return parseProse(
      `${formatPackageDisplayName(report.name)} itself is not proved: only ${
        formatCount(provedCount, 'package it depends on is', 'packages it depends on are')
      }, ${originText}`,
    );
  }

  const trustText = packages.some((crate) => formatTrust(crate.answer) !== null) ? ', some of it on trust' : '';

  return parseProse(
    `Proved for all inputs: ${formatNumber(provedCount)} of ${
      formatCount(packages.length, 'package', 'packages')
    }, ${originText}${trustText}`,
  );
};

const formatNoTestTitle = (report: TestResult | TestListing): string =>
{
  if (report.shard?.targets.length === 0)
  {
    return 'No targets in this shard';
  }

  const test = report.ignoredOnly === true ? 'ignored test' : 'test';

  if (report.skipFilters !== undefined)
  {
    return `No ${test} matches the selection after --skip`;
  }

  if (report.nameFilter !== null)
  {
    const targetText = report.target === null ? '' : ` of ${formatTarget(report.target)}`;
    const name = quoteForeignText(report.nameFilter);

    return report.exact === true
      ? `No ${test}${targetText} is named ${name}`
      : `No ${test}${targetText} has ${name} in its name`;
  }

  if (report.target?.kind === 'documentation')
  {
    return 'The docs have no example yet';
  }

  if (report.shard !== undefined)
  {
    return `No ${test} in this shard`;
  }

  const targetText = report.target === null ? 'the project' : formatTarget(report.target);
  const title = targetText.replace(/^the /u, 'The ');

  return report.ignoredOnly === true ? `${title} has no ignored test` : `${title} has no test yet`;
};

type Headline = {
  state: 'done' | 'attention' | 'broken';
  title: string;
};

const buildHeadline = (counts: TestResult['counts']): Headline =>
{
  const ranCount = counts.passed + counts.failed;

  if (counts.failed > 0)
  {
    return {
      state: 'broken',
      title: `${formatNumber(counts.failed)} of ${formatCount(ranCount, 'test', 'tests')} failed`,
    };
  }

  return ranCount === 0
    ? { state: 'attention', title: `No test ran, ${formatCount(counts.leftOut, 'test is', 'tests are')} left out` }
    : {
      state: 'done',
      title: formatCount(ranCount, 'test passed, on the inputs it tries', 'tests passed, on the inputs they try'),
    };
};

const buildSummaryBlock = (report: TestResult): Block =>
{
  const { counts } = report;
  const proofLine = buildProofLine(report);
  const lines = report.emptyRunFailed === true
    ? [parseProse('`--fail-on-empty` requires at least one test to run'), proofLine]
    : [proofLine];

  if (
    report.failFast === true && report.tests.some((test) =>
    {
      return test.outcome === 'failed' && test.target.kind !== 'documentation';
    })
  )
  {
    lines.unshift(
      parseProse(
        '`--fail-fast` stopped the run after the first failing target. The counts cover only the targets that ran.',
      ),
    );
  }

  if (report.tests.length === 0)
  {
    const title = formatNoTestTitle(report);

    if (report.emptyRunFailed === true)
    {
      return buildStatus({ state: 'broken', title: title, lines: lines });
    }

    // A name no test has is most likely mistyped, while nothing is wrong with a project that has no test yet.
    return report.nameFilter === null
      ? buildNote(title, proofLine)
      : buildStatus({ state: 'attention', title: title, lines: lines });
  }

  const headline = buildHeadline(counts);

  return buildStatus({
    state: report.emptyRunFailed === true ? 'broken' : headline.state,
    title: headline.title,
    detail: buildAside(formatDuration(report.durationMs)),
    lines: lines,
    body: [{
      kind: 'bar',
      parts: [
        { role: 'done', label: 'passed', count: counts.passed },
        { role: 'broken', label: 'failed', count: counts.failed },
        { role: 'aside', label: 'left out', count: counts.leftOut },
      ],
      caption: null,
    }],
  });
};

const buildTestNameTable = (tests: ListedTest[]): Block =>
{
  return {
    kind: 'table',
    header: null,
    rows: tests.map((test): RichText[] => [toOneLine(test.name), buildAside(`in ${formatTarget(test.target)}`)]),
  };
};

const listLeftOutBlocks = (tests: TestAnswer[], reader: OutputReader): Block[] =>
{
  const testsByReason = Map.groupBy(tests.filter((test) => test.outcome === 'left-out'), (test) => test.reason);
  const groups = [...testsByReason].map(([reason, leftOut]) => ({ reason: reason, leftOut: leftOut }));

  if (groups.length === 0)
  {
    return [];
  }

  if (!reader.isVerbose)
  {
    return groups.map(({ reason, leftOut }) =>
    {
      const countText = `${formatCount(leftOut.length, 'test is', 'tests are')} left out`;
      const wayText = `\`--verbose\` names ${leftOut.length === 1 ? 'it' : 'them'}`;

      return reason === null
        ? buildNote(parseAsideProse(`${countText}, ${wayText}`))
        : buildNote(parseAsideProse(`${countText}: ${reason}`), parseAsideProse(wayText));
    });
  }

  return groups.map(({ reason, leftOut }): Block =>
  {
    const table = buildTestNameTable(leftOut);

    return {
      kind: 'section',
      title: 'Left out',
      body: reason === null ? [table] : [buildNote(parseAsideProse(reason)), table],
    };
  });
};

// What a run of the tests shows, which is never a proof: each failed test, the counts with what is proved of the same
// sources, and the tests left out.
export const listTestBlocks = (report: TestResult | TestListing, reader: OutputReader): Block[] =>
{
  const shard = report.shard;
  const selection = shard === undefined
    ? []
    : [
      buildNote(
        `Shard ${shard.index} of ${shard.count} · ${shard.targets.length} of ${
          formatCount(shard.totalCount, 'target group', 'target groups')
        }`,
      ),
    ];

  if (report.listed === true)
  {
    if (report.tests.length === 0)
    {
      return [...selection, buildNote(formatNoTestTitle(report))];
    }

    return [
      ...selection,
      buildTestNameTable(report.tests),
      buildNote(formatCount(report.tests.length, 'test listed', 'tests listed')),
    ];
  }

  return [
    ...selection,
    ...listFailureBlocks(report, reader),
    buildSummaryBlock(report),
    ...listLeftOutBlocks(report.tests, reader),
    ...report.junitFile === undefined ? [] : [buildNote(`Wrote the JUnit report to ${toOneLine(report.junitFile)}`)],
  ];
};
