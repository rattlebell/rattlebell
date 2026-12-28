import type { PackageName } from '@rattlebell/contract/names';
import type { TestAnswer, TestAnswerTarget, TestFailure, TestTarget } from '@rattlebell/proof-system/proof-system';

import type { KnownProof } from '../resolve/known-proof.ts';
import type { Block, OutputReader, RichText } from './blocks.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';

import { formatCount } from '../lib/format-count.ts';
import { formatDuration } from '../lib/format-duration.ts';
import { formatNumber } from '../lib/format-number.ts';
import { formatSourceMessage, formatSourcePlace, formatTrust, splitForeignLines } from '../resolve/answer-text.ts';
import { quoteForeignText, toOneLine } from '../resolve/foreign-text.ts';
import { buildAside, buildNote, buildStatus, parseAsideProse, parseProse } from './blocks.ts';
import { countAnswers } from './proof-report.ts';

type TestCounts = {
  passed: number;
  failed: number;
  leftOut: number;
};

type TestReport = {
  // Of the package at the root of the project.
  name: PackageName;
  target: TestTarget | null;
  nameFilter: string | null;
  durationMs: number;
  counts: TestCounts;
  tests: TestAnswer[];
  proof: Pick<KnownProof, 'provedBy' | 'packages'> | null;
};

const PRINTED_LINE_MAX_COUNT = 20;

const PRINTED_LINE_INDENT = '  ';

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
    case 'documentation':
      return 'the docs';
  }
};

// How much the shown lines lack of all of them; null where they lack nothing. The last one shown may be a part of its
// line.
const formatHiddenPart = (lines: string[], shownLines: string[]): string | null =>
{
  const hiddenLineCount = lines.length - shownLines.length;

  if (hiddenLineCount > 0)
  {
    return formatCount(hiddenLineCount, 'more line', 'more lines');
  }

  const hiddenLength = (lines.at(-1)?.length ?? 0) - (shownLines.at(-1)?.length ?? 0);

  return hiddenLength > 0 ? formatCount(hiddenLength, 'more character', 'more characters') : null;
};

// The start of it for a reader without --verbose: its end is mostly the message of the failure, which stands above it.
const listPrintedLines = (printedText: string, isVerbose: boolean): RichText[] =>
{
  const text = printedText.trimEnd();

  if (text === '')
  {
    return [];
  }

  const lines = splitForeignLines(text);
  const shownLines = isVerbose ? lines : splitForeignLines(cutMessage(text)).slice(0, PRINTED_LINE_MAX_COUNT);
  const hiddenText = formatHiddenPart(lines, shownLines);

  return [
    buildAside('It printed:'),
    ...shownLines.map((line) => line.trim() === '' ? '' : `${PRINTED_LINE_INDENT}${line}`),
    ...(hiddenText === null ? [] : [parseAsideProse(`${hiddenText} left out, \`--verbose\` shows all`)]),
  ];
};

const formatFailure = (failure: TestFailure, projectName: PackageName): string =>
{
  // A place is relative to its package, so one of another package is named with it.
  const packageText = failure.crateName === projectName ? '' : `${formatPackageDisplayName(failure.crateName)} `;
  const placeText = failure.place === null ? '' : formatSourcePlace(failure.place);
  const originText = `${packageText}${placeText}`.trim();
  const messageText = formatSourceMessage(cutMessage(failure.message));

  return originText === '' ? messageText : `${originText}: ${messageText}`;
};

const listFailureBlocks = (report: TestReport, reader: OutputReader): Block[] =>
{
  return report.tests.flatMap((test): Block[] =>
  {
    return test.outcome === 'failed'
      ? [buildStatus({
        state: 'broken',
        title: `${toOneLine(test.name)} in ${formatTarget(test.target)} failed`,
        lines: [
          formatFailure(test.failure, report.name),
          ...listPrintedLines(test.failure.printedText, reader.isVerbose),
        ],
      })]
      : [];
  });
};

const buildProofLine = (report: TestReport): RichText =>
{
  if (report.proof === null)
  {
    return parseProse('Nothing here is proved, as far as bell knows: `bell prove` tries it');
  }

  const { packages, provedBy } = report.proof;
  const provedCount = countAnswers(packages, 'accepted');
  const originText = `by the last \`${provedBy}\` of these sources`;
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

const formatNoTestTitle = (report: TestReport): string =>
{
  if (report.nameFilter !== null)
  {
    const targetText = report.target === null ? '' : ` of ${formatTarget(report.target)}`;

    return `No test${targetText} has ${quoteForeignText(report.nameFilter)} in its name`;
  }

  if (report.target === null)
  {
    return 'The project has no test yet';
  }

  const targetText = formatTarget(report.target);

  return `${targetText.replace(/^the /u, 'The ')} has no test yet`;
};

type Headline = {
  state: 'done' | 'attention' | 'broken';
  title: string;
};

const buildHeadline = (counts: TestCounts): Headline =>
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

const buildSummaryBlock = (report: TestReport): Block =>
{
  const { counts } = report;

  if (report.tests.length === 0)
  {
    return buildStatus({
      state: 'attention',
      title: formatNoTestTitle(report),
      lines: [buildProofLine(report)],
    });
  }

  return buildStatus({
    ...buildHeadline(counts),
    detail: buildAside(formatDuration(report.durationMs)),
    lines: [buildProofLine(report)],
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

const listLeftOutBlocks = (tests: TestAnswer[], reader: OutputReader): Block[] =>
{
  const leftOut = tests.filter((test) => test.outcome === 'left-out');

  if (leftOut.length === 0)
  {
    return [];
  }

  if (!reader.isVerbose)
  {
    const pronoun = leftOut.length === 1 ? 'it' : 'them';

    return [
      buildNote(parseAsideProse(
        `${formatCount(leftOut.length, 'test is', 'tests are')} left out, \`--verbose\` names ${pronoun}`,
      )),
    ];
  }

  return [{
    kind: 'section',
    title: 'Left out',
    body: [{
      kind: 'table',
      header: null,
      rows: leftOut.map((test): RichText[] => [toOneLine(test.name), buildAside(`in ${formatTarget(test.target)}`)]),
    }],
  }];
};

// What a run of the tests shows, which is never a proof: each failed test, the counts with what is proved of the same
// sources, and the tests left out.
export const listTestBlocks = (report: TestReport, reader: OutputReader): Block[] =>
{
  return [
    ...listFailureBlocks(report, reader),
    buildSummaryBlock(report),
    ...listLeftOutBlocks(report.tests, reader),
  ];
};
