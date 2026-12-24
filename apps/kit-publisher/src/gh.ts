import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import { formatChildProcessOutcome, hasSucceeded, runChildProcess } from '@rattlebell/child-process/child-process';
import { z } from 'zod';

// The runs of the workflow follow one another, so a hanging upload would hold back every later one. The largest asset
// GitHub takes, just under 2 GiB, passes within the half hour at 1.2 MB/s, which leaves room for a slow day.
const GH_TIMEOUT: ChildProcessTimeout = { afterMs: 30 * 60 * 1000, graceMs: 10_000 };

// Runs gh with the arguments and answers its stdout on one line; throws on every end but the exit code 0.
export type RunGh = (args: string[]) => Promise<string>;

export const createGhRunner = (environment: {
  pathVariable: string;
  home: string;
  token: string;
}): RunGh =>
{
  return async (args) =>
  {
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];

    const outcome = await runChildProcess({
      command: ['gh', ...args],
      folderPath: process.cwd(),
      env: { PATH: environment.pathVariable, HOME: environment.home, GH_TOKEN: environment.token },
      onLine: (stream, line) =>
      {
        (stream === 'stdout' ? stdoutLines : stderrLines).push(line);
      },
      timeout: GH_TIMEOUT,
    });

    if (!hasSucceeded(outcome))
    {
      throw new Error([`gh ${args.join(' ')} ${formatChildProcessOutcome(outcome)}.`, ...stderrLines].join('\n'));
    }

    // The reader of the lines also splits at U+2028 and U+2029, which JSON holds raw in a text, such as that of a
    // release. A line break there would break the JSON; a space is valid wherever the split fell.
    return stdoutLines.join(' ');
  };
};

const repositoryReleaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  assets: z.array(z.object({
    name: z.string(),
    size: z.number(),
    state: z.string(),
    digest: z.string().nullable(),
  })),
}).transform((release) =>
{
  return {
    tag: release.tag_name,
    isDraft: release.draft,
    // An upload that broke off leaves an asset of another state, which nobody can download.
    assets: release.assets
      .filter((asset) => asset.state === 'uploaded')
      .map((asset) =>
      {
        return { name: asset.name, sizeBytes: asset.size, digest: asset.digest };
      }),
  };
});

export type RepositoryRelease = z.infer<typeof repositoryReleaseSchema>;

const releasePagesSchema = z.array(z.array(repositoryReleaseSchema));

// Every release of the repository, the drafts among them, which GitHub lists only for a token that may write them.
export const loadRepositoryReleases = async (runGh: RunGh, repository: string): Promise<RepositoryRelease[]> =>
{
  const pagesText = await runGh(['api', '--paginate', '--slurp', `repos/${repository}/releases?per_page=100`]);

  return releasePagesSchema.parse(JSON.parse(pagesText)).flat();
};
