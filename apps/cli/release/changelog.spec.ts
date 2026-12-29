import { describe, expect, it } from 'vitest';

import type { ChangelogEntry, MergedPullRequest } from './changelog.ts';

import { createSpecRepository, runSpecGit } from '../src/testing/git-repository.ts';
import {
  findChangelogSection,
  findNamedPullRequestNumbers,
  findUnreleasedEntries,
  formatChangelogSection,
  insertChangelogSection,
  mergeLogArguments,
  parseMergeLog,
} from './changelog.ts';

type SpecPullRequest = {
  number: number;
  title: string;
};

// The commit id, subject and body as git prints them with mergeLogArguments.
const buildMergeCommit = (subject: string, bodyLines: string[], commitId = 'a'.repeat(40)): string =>
{
  return `${[commitId, subject, ...bodyLines].join('\n')}\0`;
};

const buildPullRequestMerge = (pullRequest: SpecPullRequest): string =>
{
  return buildMergeCommit(`Merge pull request #${pullRequest.number} from rattlebell/feat/some-branch`, [
    pullRequest.title,
  ]);
};

const buildMergedPullRequests = (pullRequests: SpecPullRequest[]): MergedPullRequest[] =>
{
  return parseMergeLog(pullRequests.map(buildPullRequestMerge).join(''));
};

const buildEntries = (pullRequests: SpecPullRequest[]): ChangelogEntry[] =>
{
  return findUnreleasedEntries({ changelog: '', mergedPullRequests: buildMergedPullRequests(pullRequests) });
};

describe('mergeLogArguments', () =>
{
  it('reads the merges of origin/main, also on a branch that stands behind it', async () =>
  {
    const repositoryFolder = await createSpecRepository();

    runSpecGit(repositoryFolder, ['commit', '--quiet', '--allow-empty', '--message', 'chore(repo): start']);
    runSpecGit(repositoryFolder, ['branch', 'release/next']);
    runSpecGit(repositoryFolder, ['checkout', '--quiet', '-b', 'feat/bell-check']);
    runSpecGit(repositoryFolder, ['commit', '--quiet', '--allow-empty', '--message', 'feat(cli): plan the check (#7)']);
    runSpecGit(repositoryFolder, ['checkout', '--quiet', 'main']);
    runSpecGit(repositoryFolder, [
      'merge',
      '--quiet',
      '--no-ff',
      '--message',
      'Merge pull request #9 from rattlebell/feat/bell-check',
      '--message',
      'feat(cli): add bell check',
      'feat/bell-check',
    ]);
    runSpecGit(repositoryFolder, ['commit', '--quiet', '--allow-empty', '--message', 'fix(cli): read a lock (#10)']);
    runSpecGit(repositoryFolder, ['commit', '--quiet', '--allow-empty', '--message', 'fix(cli): change #3 directly']);
    runSpecGit(repositoryFolder, ['update-ref', 'refs/remotes/origin/main', 'main']);
    runSpecGit(repositoryFolder, ['checkout', '--quiet', 'release/next']);

    expect(parseMergeLog(runSpecGit(repositoryFolder, mergeLogArguments))).toEqual([
      { number: 10, title: 'fix(cli): read a lock' },
      { number: 9, title: 'feat(cli): add bell check' },
    ]);
  });
});

describe('parseMergeLog', () =>
{
  it('finds the unnumbered title commit of a rebased pull request on main by its id alone', () =>
  {
    const title = 'feat(cli): build and run programs natively on a Mac with --target aarch64-darwin';
    const log = buildMergeCommit(title, ['A body.'], '6490f2cacac60c2d61cf052e6517db5f4ad52816')
      + buildMergeCommit(title, ['Related to #104.']);
    const requests = parseMergeLog(log);

    expect(requests).toEqual([{ number: 104, title: title }]);
    expect(findUnreleasedEntries({ changelog: '- native Mac builds (#104)', mergedPullRequests: requests })).toEqual(
      [],
    );
  });

  it('lists a change only once when two rebased commits name the same pull request', () =>
  {
    const log = buildMergeCommit('fix(cli): read a lock (#7)', [])
      + buildMergeCommit('fix(cli): parse a lock (#7)', []);

    expect(findUnreleasedEntries({ changelog: '', mergedPullRequests: parseMergeLog(log) })).toEqual([
      { group: 'fixes', summary: 'read a lock', pullRequestNumber: 7 },
    ]);
  });

  it('reads the number and the title of each merged pull request, in the order of the log', () =>
  {
    const mergeLog = [
      buildPullRequestMerge({ number: 5, title: 'feat(cli): run bell build in docker where the compiler cannot run' }),
      buildPullRequestMerge({ number: 3, title: 'feat(contract): define the platform check of a package version' }),
    ].join('');

    expect(parseMergeLog(mergeLog)).toEqual([
      { number: 5, title: 'feat(cli): run bell build in docker where the compiler cannot run' },
      { number: 3, title: 'feat(contract): define the platform check of a package version' },
    ]);
  });

  it('takes the first line of a body of several lines as the title', () =>
  {
    const mergeLog = buildMergeCommit('Merge pull request #7 from rattlebell/feat/bell-check', [
      'feat(cli): add bell check',
      '',
      'A description the merge carries below the title.',
    ]);

    expect(parseMergeLog(mergeLog)).toEqual([{ number: 7, title: 'feat(cli): add bell check' }]);
  });

  it.each<{ name: string; mergeLog: string; }>([
    { name: 'a number in the body alone', mergeLog: buildMergeCommit('fix(cli): read a lock', ['Some text (#9)']) },
    { name: 'a merge of a branch by hand', mergeLog: buildMergeCommit("Merge branch 'main' into feat/bell-check", []) },
    {
      name: 'a merge of a pull request without a body',
      mergeLog: buildMergeCommit('Merge pull request #7 from rattlebell/feat/bell-check', []),
    },
    { name: 'an empty log', mergeLog: '' },
  ])('reads no pull request from $name', (testCase) =>
  {
    expect(parseMergeLog(testCase.mergeLog)).toEqual([]);
  });
});

describe('findNamedPullRequestNumbers', () =>
{
  it('reads the numbers of the parenthesis that ends a line', () =>
  {
    const changelog = [
      '# Changelog',
      '',
      '## 0.2.1',
      '',
      '- add bell check (#7)',
      '- keep the lock (#12, #14)',
    ].join('\n');

    expect(findNamedPullRequestNumbers(changelog)).toEqual(new Set([7, 12, 14]));
  });

  it.each<{ name: string; line: string; namedNumbers: number[]; }>([
    { name: 'a number a summary mentions', line: '- keep the lock that #3 broke (#12)', namedNumbers: [12] },
    {
      name: 'a number in a parenthesis that does not end the line',
      line: '- keep the lock (#3) on every platform',
      namedNumbers: [],
    },
    { name: 'a number in a sentence a releaser wrote', line: 'See #3 for the steps.', namedNumbers: [] },
  ])('reads no name from $name', (testCase) =>
  {
    expect(findNamedPullRequestNumbers(testCase.line)).toEqual(new Set(testCase.namedNumbers));
  });

  it('reads the digits of a number whole, so #25 does not name #2', () =>
  {
    expect(findNamedPullRequestNumbers('- add bell check (#25)')).toEqual(new Set([25]));
  });
});

describe('findUnreleasedEntries', () =>
{
  it('gives an entry for each title of the scope cli that the changelog reads', () =>
  {
    const entries = findUnreleasedEntries({
      changelog: '# Changelog',
      mergedPullRequests: buildMergedPullRequests([
        { number: 9, title: 'refactor(cli)!: rename the command to bell' },
        { number: 8, title: 'perf(cli): resolve a lockfile in one pass' },
        { number: 7, title: 'fix(cli): keep a yanked lock as the last candidate' },
        { number: 5, title: 'feat(cli): run bell build in docker where the compiler cannot run' },
      ]),
    });

    expect(entries).toEqual([
      { group: 'breaking', summary: 'rename the command to bell', pullRequestNumber: 9 },
      { group: 'performance', summary: 'resolve a lockfile in one pass', pullRequestNumber: 8 },
      { group: 'fixes', summary: 'keep a yanked lock as the last candidate', pullRequestNumber: 7 },
      { group: 'features', summary: 'run bell build in docker where the compiler cannot run', pullRequestNumber: 5 },
    ]);
  });

  it.each<{ name: string; title: string; }>([
    { name: 'a title of another scope', title: 'feat(contract): define the platform check of a package version' },
    { name: 'a title of a type the changelog does not read', title: 'refactor(cli): give the resolver one home' },
    { name: 'a title without a scope', title: 'feat: define the proof kit of a toolchain' },
    { name: 'a title without the form', title: 'Update the README' },
  ])('gives no entry for $name', (testCase) =>
  {
    expect(buildEntries([{ number: 6, title: testCase.title }])).toEqual([]);
  });

  it('gives no entry for a pull request whose line formatChangelogSection wrote', () =>
  {
    const section = formatChangelogSection({
      version: '0.2.1',
      entries: buildEntries([{ number: 2, title: 'feat(cli): ship the licence notices of the bundled packages' }]),
    });

    const entries = findUnreleasedEntries({
      changelog: insertChangelogSection('# Changelog\n', section),
      mergedPullRequests: buildMergedPullRequests([
        { number: 25, title: 'feat(cli): add bell check' },
        { number: 2, title: 'feat(cli): ship the licence notices of the bundled packages' },
      ]),
    });

    expect(entries).toEqual([{ group: 'features', summary: 'add bell check', pullRequestNumber: 25 }]);
  });
});

describe('formatChangelogSection', () =>
{
  it('lists the entries under the heading of their group, the groups in their order', () =>
  {
    const entries = buildEntries([
      { number: 7, title: 'fix(cli): keep a yanked lock as the last candidate' },
      { number: 6, title: 'feat(cli): add bell check' },
      { number: 5, title: 'refactor(cli)!: rename the command to bell' },
      { number: 4, title: 'feat(cli): add bell outdated' },
      { number: 3, title: 'perf(cli): resolve a lockfile in one pass' },
    ]);

    expect(formatChangelogSection({ version: '0.3.0', entries: entries })).toBe([
      '## 0.3.0',
      '',
      '### Breaking changes',
      '',
      '- rename the command to bell (#5)',
      '',
      '### Features',
      '',
      '- add bell check (#6)',
      '- add bell outdated (#4)',
      '',
      '### Performance',
      '',
      '- resolve a lockfile in one pass (#3)',
      '',
      '### Fixes',
      '',
      '- keep a yanked lock as the last candidate (#7)',
    ].join('\n'));
  });

  it('says that a release without an entry changed nothing for a user', () =>
  {
    expect(formatChangelogSection({ version: '0.3.1', entries: [] })).toBe(
      ['## 0.3.1', '', 'No change that a user of `bell` notices.'].join('\n'),
    );
  });
});

describe('findChangelogSection', () =>
{
  const changelog = [
    '# Changelog',
    '',
    'What changed.',
    '',
    '## 0.3.0 (2026-12-21)',
    '',
    '### Features',
    '',
    '- add bell check (#7)',
    '',
    '  It proves a package.',
    '',
    '## 0.2.10',
    '',
    '- add bell outdated (#4)',
    '',
  ].join('\n');

  it('answers the text below the heading of a version, up to the next section', () =>
  {
    expect(findChangelogSection(changelog, '0.2.10')).toBe('- add bell outdated (#4)');
  });

  it('finds a section whose heading goes on after the version', () =>
  {
    expect(findChangelogSection(changelog, '0.3.0'))
      .toBe('### Features\n\n- add bell check (#7)\n\n  It proves a package.');
  });

  it('answers the empty text of a section that holds its heading alone', () =>
  {
    expect(findChangelogSection('## 0.3.0', '0.3.0')).toBe('');
  });

  it.each(['0.2.1', '0.2.10-beta.1', '0.4.0'])('finds no section of %s beside those of 0.3.0 and 0.2.10', (version) =>
  {
    expect(findChangelogSection(changelog, version)).toBeNull();
  });
});

describe('insertChangelogSection', () =>
{
  const section = ['## 0.3.0', '', '### Features', '', '- add bell check (#7)'].join('\n');

  it('puts the section before the first one the changelog holds', () =>
  {
    const changelog = [
      '# Changelog',
      '',
      'What changed.',
      '',
      '## 0.2.1',
      '',
      '- add bell outdated (#4)',
      '',
    ].join('\n');

    expect(insertChangelogSection(changelog, section)).toBe([
      '# Changelog',
      '',
      'What changed.',
      '',
      '## 0.3.0',
      '',
      '### Features',
      '',
      '- add bell check (#7)',
      '',
      '## 0.2.1',
      '',
      '- add bell outdated (#4)',
      '',
    ].join('\n'));
  });

  it('puts the section at the end of a changelog without one', () =>
  {
    const changelog = ['# Changelog', '', 'What changed.', ''].join('\n');

    expect(insertChangelogSection(changelog, section)).toBe([
      '# Changelog',
      '',
      'What changed.',
      '',
      '## 0.3.0',
      '',
      '### Features',
      '',
      '- add bell check (#7)',
      '',
    ].join('\n'));
  });
});
