const pullRequestTitleTypes = [
  'feat',
  'fix',
  'perf',
  'refactor',
  'test',
  'ci',
  'chore',
  'docs',
  'build',
  'style',
  'revert',
  'release',
] as const;

export type PullRequestTitleType = (typeof pullRequestTitleTypes)[number];

export type PullRequestTitle = {
  type: PullRequestTitleType;
  scope: string;
  isBreaking: boolean;
  summary: string;
};

export type PullRequestTitleFailure = 'not-conventional' | 'type-unknown' | 'scope-missing';

type PullRequestTitleParseAccepted = {
  isAccepted: true;
  title: PullRequestTitle;
};

type PullRequestTitleParseRefused = {
  isAccepted: false;
  failure: PullRequestTitleFailure;
};

export type PullRequestTitleParse = PullRequestTitleParseAccepted | PullRequestTitleParseRefused;

// A title takes this scope when a user of the CLI notices its change, wherever the code of the change lies.
export const CLI_SCOPE = 'cli';

// Exactly one scope: the changelog of the CLI takes a title by its scope, so a list such as api,cli has no form here.
const titlePattern = /^(?<type>[a-z]+)(?:\((?<scope>[a-z0-9-]+)\))?(?<breaking>!)?: (?<summary>\S.*)$/u;

const findTitleType = (type: string): PullRequestTitleType | null =>
{
  return pullRequestTitleTypes.find((knownType) => knownType === type) ?? null;
};

export const parsePullRequestTitle = (title: string): PullRequestTitleParse =>
{
  const groups: Record<string, string | undefined> = titlePattern.exec(title)?.groups ?? {};
  const typeText = groups['type'];
  const scope = groups['scope'];
  const summary = groups['summary'];

  if (typeText === undefined || summary === undefined)
  {
    return { isAccepted: false, failure: 'not-conventional' };
  }

  const type = findTitleType(typeText);

  if (type === null)
  {
    return { isAccepted: false, failure: 'type-unknown' };
  }

  if (scope === undefined)
  {
    return { isAccepted: false, failure: 'scope-missing' };
  }

  return {
    isAccepted: true,
    title: { type: type, scope: scope, isBreaking: groups['breaking'] !== undefined, summary: summary },
  };
};

export const formatPullRequestTitleFailure = (failure: PullRequestTitleFailure): string =>
{
  switch (failure)
  {
    case 'not-conventional':
      return 'The title is no Conventional Commit of the form <type>(<scope>): <summary> with one scope in lower case, such as feat(cli): add bell outdated.';
    case 'type-unknown':
      return `The type of the title is none of ${pullRequestTitleTypes.join(', ')}.`;
    case 'scope-missing':
      return `The title names no scope: write <type>(<scope>): <summary>, with the scope ${CLI_SCOPE} when a user of bell notices the change, else with the part the change works on.`;
  }
};
