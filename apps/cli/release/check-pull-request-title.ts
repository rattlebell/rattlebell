import { formatPullRequestTitleFailure, parsePullRequestTitle } from './pull-request-title.ts';

const title = process.argv[2];

if (title === undefined || process.argv.length !== 3)
{
  throw new Error('Run it as node apps/cli/release/check-pull-request-title.ts <title>.');
}

const parse = parsePullRequestTitle(title);

if (!parse.isAccepted)
{
  console.log(`::error::${formatPullRequestTitleFailure(parse.failure)}`);
  process.exitCode = 1;
}
