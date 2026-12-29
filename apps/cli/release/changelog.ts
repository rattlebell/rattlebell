import type { PullRequestTitle, PullRequestTitleType } from './pull-request-title.ts';

import { CLI_SCOPE, parsePullRequestTitle } from './pull-request-title.ts';

declare const pullRequestNumberBrand: unique symbol;

// The number GitHub gives a pull request, as its merge commit or a line of the changelog names it.
type PullRequestNumber = number & { [pullRequestNumberBrand]: true; };

export type MergedPullRequest = {
  number: PullRequestNumber;
  title: string;
};

// The groups in the order a section lists them.
const changelogGroups = ['breaking', 'features', 'performance', 'fixes'] as const;

type ChangelogGroup = (typeof changelogGroups)[number];

export type ChangelogEntry = {
  group: ChangelogGroup;
  summary: string;
  pullRequestNumber: PullRequestNumber;
};

const changelogGroupOfType: Record<PullRequestTitleType, ChangelogGroup | null> = {
  feat: 'features',
  fix: 'fixes',
  perf: 'performance',
  refactor: null,
  test: null,
  ci: null,
  chore: null,
  docs: null,
  build: null,
  style: null,
  revert: null,
  release: null,
};

const changelogGroupHeadings: Record<ChangelogGroup, string> = {
  breaking: 'Breaking changes',
  features: 'Features',
  performance: 'Performance',
  fixes: 'Fixes',
};

const SECTION_HEADING_PREFIX = '## ';

const EMPTY_SECTION_TEXT = 'No change that a user of `bell` notices.';

// A release branch may stand behind origin/main. Follow its first parents to include squashes and rebases without
// reading the commits within a merged branch too. -z ends each id, subject and body together with a NUL.
export const mergeLogArguments = ['log', '-z', '--first-parent', '--format=%H%n%s%n%b', 'origin/main'];

const mergeSubjectPattern = /^Merge pull request #(?<number>[0-9]+) from \S+$/u;
const numberedSubjectPattern = /^(?<title>.+) \(#(?<number>[0-9]+)\)$/u;

// A rebase may leave no pull request number in git. Record the id on main of the commit that carries the title.
const rebasedPullRequestNumbers = new Map([
  ['6490f2cacac60c2d61cf052e6517db5f4ad52816', '104'],
]);

// How a line of a section names its pull requests, as the parenthesis that ends it: formatNamedNumber writes the one
// of an entry, and the pattern reads it, and the list a releaser writes where one line takes up several pull
// requests, such as (#12, #14).
const namedNumbersPattern = /\((?<numbers>#[0-9]+(?:, #[0-9]+)*)\)$/u;

const formatNamedNumber = (pullRequestNumber: PullRequestNumber): string =>
{
  return `(#${pullRequestNumber})`;
};

const toPullRequestNumber = (digits: string): PullRequestNumber =>
{
  // Each caller hands over the run of digits a pattern matched, which the type of a match does not show.
  return Number(digits) as PullRequestNumber;
};

const parseMergeCommit = (commit: string): MergedPullRequest | null =>
{
  const [id = '', subject = '', firstBodyLine = ''] = commit.split('\n', 3);
  const mergeNumber = mergeSubjectPattern.exec(subject)?.groups?.['number'];

  // GitHub writes the title into the first line of the body of a merge commit.
  if (mergeNumber !== undefined)
  {
    return firstBodyLine === '' ? null : { number: toPullRequestNumber(mergeNumber), title: firstBodyLine };
  }

  const numberedSubject = numberedSubjectPattern.exec(subject)?.groups;
  const number = numberedSubject?.['number'] ?? rebasedPullRequestNumbers.get(id);
  const title = numberedSubject?.['title'] ?? subject;

  return number === undefined || title === '' ? null : { number: toPullRequestNumber(number), title: title };
};

// mergeLog is the output of git with mergeLogArguments.
export const parseMergeLog = (mergeLog: string): MergedPullRequest[] =>
{
  return mergeLog.split('\0').flatMap((commit) =>
  {
    const mergedPullRequest = parseMergeCommit(commit);

    return mergedPullRequest === null ? [] : [mergedPullRequest];
  });
};

// A #<number> outside the parenthesis that ends a line names none, so a pull request that only a summary mentions
// still gets its own entry.
export const findNamedPullRequestNumbers = (changelog: string): Set<PullRequestNumber> =>
{
  const numbers = changelog.split('\n').flatMap((line) =>
  {
    const numbersText = namedNumbersPattern.exec(line)?.groups?.['numbers'] ?? '';

    return Array.from(numbersText.matchAll(/[0-9]+/gu), (match) => toPullRequestNumber(match[0]));
  });

  return new Set(numbers);
};

const findChangelogGroup = (title: PullRequestTitle): ChangelogGroup | null =>
{
  return title.isBreaking ? 'breaking' : changelogGroupOfType[title.type];
};

const toChangelogEntry = (mergedPullRequest: MergedPullRequest): ChangelogEntry | null =>
{
  const parse = parsePullRequestTitle(mergedPullRequest.title);

  if (!parse.isAccepted || parse.title.scope !== CLI_SCOPE)
  {
    return null;
  }

  const group = findChangelogGroup(parse.title);

  if (group === null)
  {
    return null;
  }

  return { group: group, summary: parse.title.summary, pullRequestNumber: mergedPullRequest.number };
};

// The entries of the merged pull requests the changelog does not name yet.
export const findUnreleasedEntries = (params: {
  changelog: string;
  mergedPullRequests: MergedPullRequest[];
}): ChangelogEntry[] =>
{
  const namedNumbers = findNamedPullRequestNumbers(params.changelog);

  return params.mergedPullRequests.flatMap((mergedPullRequest) =>
  {
    const entry = namedNumbers.has(mergedPullRequest.number) ? null : toChangelogEntry(mergedPullRequest);

    if (entry === null)
    {
      return [];
    }

    // Several commits of a rebase may name the same pull request. Take its newest eligible title.
    namedNumbers.add(entry.pullRequestNumber);

    return [entry];
  });
};

const formatSectionHeading = (version: string): string =>
{
  return `${SECTION_HEADING_PREFIX}${version}`;
};

// Ends without a line break.
export const formatChangelogSection = (params: {
  version: string;
  entries: ChangelogEntry[];
}): string =>
{
  const heading = formatSectionHeading(params.version);

  if (params.entries.length === 0)
  {
    return [heading, EMPTY_SECTION_TEXT].join('\n\n');
  }

  const groupBlocks = changelogGroups.flatMap((group) =>
  {
    const lines = params.entries
      .filter((entry) => entry.group === group)
      .map((entry) => `- ${entry.summary} ${formatNamedNumber(entry.pullRequestNumber)}`);

    return lines.length === 0 ? [] : [`### ${changelogGroupHeadings[group]}`, lines.join('\n')];
  });

  return [heading, ...groupBlocks].join('\n\n');
};

// The Markdown below the heading of the version; null when the changelog holds no section of it.
export const findChangelogSection = (changelog: string, version: string): string | null =>
{
  const [, ...sectionTexts] = `\n${changelog}`.split(`\n${SECTION_HEADING_PREFIX}`);

  for (const sectionText of sectionTexts)
  {
    const [headingText = '', ...bodyLines] = sectionText.split('\n');

    // A heading may go on after its version, such as with the date a releaser adds by hand.
    if (headingText.split(' ')[0] === version)
    {
      return bodyLines.join('\n').trim();
    }
  }

  return null;
};

// The newest section stands first: before the first section the changelog holds, else at its end.
export const insertChangelogSection = (changelog: string, section: string): string =>
{
  const lines = changelog.split('\n');
  const firstSectionIndex = lines.findIndex((line) => line.startsWith(SECTION_HEADING_PREFIX));

  if (firstSectionIndex === -1)
  {
    return [changelog.trimEnd(), '', section, ''].join('\n');
  }

  return [...lines.slice(0, firstSectionIndex), section, '', ...lines.slice(firstSectionIndex)].join('\n');
};
