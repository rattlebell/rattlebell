import { describe, expect, it } from 'vitest';

import type { PullRequestTitleFailure, PullRequestTitleParse } from './pull-request-title.ts';

import { formatPullRequestTitleFailure, parsePullRequestTitle } from './pull-request-title.ts';

describe('parsePullRequestTitle', () =>
{
  it.each<{ name: string; title: string; parse: PullRequestTitleParse; }>([
    {
      name: 'a title with a type, a scope, and a summary',
      title: 'feat(cli): add bell outdated',
      parse: {
        isAccepted: true,
        title: { type: 'feat', scope: 'cli', isBreaking: false, summary: 'add bell outdated' },
      },
    },
    {
      name: 'a breaking title',
      title: 'refactor(cli)!: rename the command to bell',
      parse: {
        isAccepted: true,
        title: { type: 'refactor', scope: 'cli', isBreaking: true, summary: 'rename the command to bell' },
      },
    },
    {
      name: 'a scope of letters, digits, and hyphens',
      title: 'ci(node-24): pin the runner',
      parse: {
        isAccepted: true,
        title: { type: 'ci', scope: 'node-24', isBreaking: false, summary: 'pin the runner' },
      },
    },
    {
      name: 'the type release, which this repository uses',
      title: 'release(cli): 0.3.0',
      parse: {
        isAccepted: true,
        title: { type: 'release', scope: 'cli', isBreaking: false, summary: '0.3.0' },
      },
    },
  ])('accepts $name', (testCase) =>
  {
    expect(parsePullRequestTitle(testCase.title)).toEqual(testCase.parse);
  });

  it.each<{ name: string; title: string; failure: PullRequestTitleFailure; }>([
    { name: 'a title without a scope', title: 'feat: search packages by keyword', failure: 'scope-missing' },
    { name: 'a breaking title without a scope', title: 'feat!: drop the command b', failure: 'scope-missing' },
    { name: 'a type outside the list', title: 'feature(cli): add bell outdated', failure: 'type-unknown' },
    { name: 'a type outside the list before a missing scope', title: 'bugfix: keep the lock', failure: 'type-unknown' },
    { name: 'a list of scopes', title: 'feat(api,cli): search packages by keyword', failure: 'not-conventional' },
    { name: 'an empty scope', title: 'feat(): add bell outdated', failure: 'not-conventional' },
    { name: 'a scope in upper case', title: 'feat(CLI): add bell outdated', failure: 'not-conventional' },
    { name: 'a type in upper case', title: 'Feat(cli): add bell outdated', failure: 'not-conventional' },
    { name: 'no blank after the colon', title: 'feat(cli):add bell outdated', failure: 'not-conventional' },
    { name: 'no summary', title: 'feat(cli): ', failure: 'not-conventional' },
    {
      name: 'the title of a revert as GitHub writes it',
      title: 'Revert "feat(cli): add bell outdated"',
      failure: 'not-conventional',
    },
    { name: 'a plain sentence', title: 'Update the README', failure: 'not-conventional' },
    { name: 'an empty title', title: '', failure: 'not-conventional' },
  ])('refuses $name', (testCase) =>
  {
    expect(parsePullRequestTitle(testCase.title)).toEqual({ isAccepted: false, failure: testCase.failure });
  });
});

describe('formatPullRequestTitleFailure', () =>
{
  it.each<{ failure: PullRequestTitleFailure; line: string; }>([
    {
      failure: 'not-conventional',
      line:
        'The title is no Conventional Commit of the form <type>(<scope>): <summary> with one scope in lower case, such as feat(cli): add bell outdated.',
    },
    {
      failure: 'type-unknown',
      line:
        'The type of the title is none of feat, fix, perf, refactor, test, ci, chore, docs, build, style, revert, release.',
    },
    {
      failure: 'scope-missing',
      line:
        'The title names no scope: write <type>(<scope>): <summary>, with the scope cli when a user of bell notices the change, else with the part the change works on.',
    },
  ])('formats $failure', (testCase) =>
  {
    expect(formatPullRequestTitleFailure(testCase.failure)).toBe(testCase.line);
  });
});
