import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { CrateAnswer, TruncatedErrors } from '@rattlebell/proof-system/proof-system';

import type { AnswerDescription } from '../resolve/answer-text.ts';
import type { BarPart, Block, OutputReader, RichText, StatusState } from './blocks.ts';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';
import { formatNumber } from '../lib/format-number.ts';
import { describeCheckAnswer, formatTrust } from '../resolve/answer-text.ts';
import { isUnreachedPackage } from '../resolve/package-answers.ts';
import { buildAside, buildNote, buildStatus, buildStatusRow, listBarParts } from './blocks.ts';

// What the commands that prove a project show of their answers, one per package.

type DescribeAnswer = (answer: CheckAnswer) => AnswerDescription;

const answerLooks: Record<CheckAnswer['state'], { label: string; role: BarPart['role']; rowState: StatusState; }> = {
  accepted: { label: 'proved', role: 'done', rowState: 'done' },
  refused: { label: 'refused', role: 'broken', rowState: 'broken' },
  undecided: { label: 'undecided', role: 'attention', rowState: 'attention' },
  uncheckable: { label: 'uncheckable', role: 'aside', rowState: 'attention' },
};

export const getAnswerRowState = (state: CheckAnswer['state']): StatusState =>
{
  return answerLooks[state].rowState;
};

const formatPackageName = (crate: CrateAnswer): string =>
{
  return formatPackageVersionDisplayName(crate.name, crate.version);
};

export const countAnswers = (packages: CrateAnswer[], state: CheckAnswer['state']): number =>
{
  return packages.filter((crate) => crate.answer.state === state).length;
};

export const listPackageRowStates = (packages: CrateAnswer[]): StatusState[] =>
{
  return packages.map((crate) => getAnswerRowState(crate.answer.state));
};

const listAnswerParts = (packages: CrateAnswer[]): BarPart[] =>
{
  return listBarParts(answerLooks, (state) => countAnswers(packages, state));
};

// The headline where every package is accepted, with the bar below it.
export const buildProvedBlock = (params: {
  packages: CrateAnswer[];
  state: StatusState;
  title: string;
}): Block =>
{
  const count = params.packages.length;

  return buildStatus({
    state: params.state,
    title: params.title,
    body: [{
      kind: 'bar',
      parts: listAnswerParts(params.packages),
      caption: `${formatNumber(count)} of ${formatCount(count, 'package', 'packages')} proved`,
    }],
  });
};

const formatTruncatedErrors = ({ found, listed }: TruncatedErrors): string =>
{
  const total = formatCount(found, 'error', 'errors');
  const share = listed === null ? `only some of the ${total}` : `${formatNumber(listed)} of ${total}`;

  return `The compiler listed ${share}. More goals may be open.`;
};

// The headline where a package is not accepted, with the bar below it.
export const buildUnprovedBlock = (
  packages: CrateAnswer[],
  lines: RichText[],
  truncatedErrors: TruncatedErrors | undefined,
): Block =>
{
  const unprovedCount = packages.length - countAnswers(packages, 'accepted');

  return buildStatus({
    state: countAnswers(packages, 'refused') > 0 ? 'broken' : 'attention',
    title: `${formatNumber(unprovedCount)} of ${formatCount(packages.length, 'package', 'packages')} ${
      unprovedCount === 1 ? 'is' : 'are'
    } not proved`,
    lines: truncatedErrors === undefined ? lines : [...lines, formatTruncatedErrors(truncatedErrors)],
    body: [{ kind: 'bar', parts: listAnswerParts(packages), caption: null }],
  });
};

// One line per package, each of its goals below it, and what is known of a goal below the goal.
export const listPackageLines = (packages: CrateAnswer[], describeAnswer: DescribeAnswer): Block[] =>
{
  return packages.map((crate) =>
  {
    const description = describeAnswer(crate.answer);
    const packageText = `${formatPackageName(crate)}: ${description.clause}`;

    if (description.goalLines.length === 0)
    {
      return buildNote(packageText);
    }

    return buildStatus({
      state: getAnswerRowState(crate.answer.state),
      title: `${packageText}:`,
      lines: description.goalLines,
    });
  });
};

export const listUnreachedBlocks = (packages: CrateAnswer[], isNamed: boolean): Block[] =>
{
  const unreached = packages.filter(isUnreachedPackage);

  if (unreached.length === 0)
  {
    return [];
  }

  const nameText = isNamed ? `: ${unreached.map(formatPackageName).join(', ')}` : '';

  return [
    buildNote(
      `The proof ended there, before it decided ${formatCount(unreached.length, 'package', 'packages')}${nameText}`,
    ),
  ];
};

const listTrustBlocks = (packages: CrateAnswer[]): Block[] =>
{
  const rows = packages.flatMap((crate): RichText[][] =>
  {
    const trust = formatTrust(crate.answer);

    return trust === null ? [] : [[formatPackageName(crate), buildAside(trust)]];
  });

  return rows.length === 0
    ? []
    : [{
      kind: 'section',
      title: 'Not proved, but taken on trust',
      body: [{ kind: 'table', header: null, rows: rows }],
    }];
};

// For a person: each package that needs them with its cause and its goals, the others by name only where they ask.
export const listPersonPackageBlocks = (params: {
  packages: CrateAnswer[];
  describeAnswer: DescribeAnswer;
  isVerbose: boolean;
}): Block[] =>
{
  const rows = params.packages
    .filter((crate) => !isUnreachedPackage(crate) && (params.isVerbose || crate.answer.state !== 'accepted'))
    .map((crate) =>
    {
      const description = params.describeAnswer(crate.answer);

      return buildStatusRow({
        state: getAnswerRowState(crate.answer.state),
        title: formatPackageName(crate),
        detail: description.clause,
        lines: description.goalLines,
      });
    });

  return [
    { kind: 'status', rows: rows, body: [] },
    ...listUnreachedBlocks(params.packages, params.isVerbose),
    // With --verbose it stands beside the name of the package.
    ...(params.isVerbose ? [] : listTrustBlocks(params.packages)),
  ];
};

// The answers of a check of a project, as its reader takes them.
export const listCheckedPackageBlocks = (packages: CrateAnswer[], reader: OutputReader): Block[] =>
{
  return reader.form === 'plain'
    ? listPackageLines(packages, describeCheckAnswer)
    : listPersonPackageBlocks({
      packages: packages,
      describeAnswer: describeCheckAnswer,
      isVerbose: reader.isVerbose,
    });
};
