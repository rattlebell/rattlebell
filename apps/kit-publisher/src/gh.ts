import type { Result } from '@rattlebell/contract/errors';

import { toErrorMessage } from '@rattlebell/archive/error-message';
import { formatChildProcessOutcome, hasSucceeded, runChildProcess } from '@rattlebell/child-process/child-process';
import { formatInvalidFields } from '@rattlebell/contract/errors';
import { z } from 'zod';

const GH_TIMEOUT_GRACE_MS = 10_000;

// Runs gh with the arguments and answers its stdout on one line; every end but the exit code 0 is a failure, whose text
// is that end with the stderr of gh.
export type RunGh = (args: string[]) => Promise<Result<string, string>>;

export const createGhRunner = (params: {
  pathVariable: string;
  home: string;
  token: string;
  timeoutMs: number;
}): RunGh =>
{
  return async (args) =>
  {
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];

    const outcome = await runChildProcess({
      command: ['gh', ...args],
      folderPath: process.cwd(),
      env: { PATH: params.pathVariable, HOME: params.home, GH_TOKEN: params.token },
      onLine: (stream, line) =>
      {
        (stream === 'stdout' ? stdoutLines : stderrLines).push(line);
      },
      timeout: { afterMs: params.timeoutMs, graceMs: GH_TIMEOUT_GRACE_MS },
    });

    if (!hasSucceeded(outcome))
    {
      return {
        success: false,
        error: [`gh ${args.join(' ')} ${formatChildProcessOutcome(outcome)}.`, ...stderrLines].join('\n'),
      };
    }

    // The reader of the lines also splits at U+2028 and U+2029, which JSON holds raw in a text, such as that of a
    // release. A line break there would break the JSON; a space is valid wherever the split fell.
    return { success: true, value: stdoutLines.join(' ') };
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

const parseReleasePages = (pagesText: string): Result<RepositoryRelease[], string> =>
{
  let json: unknown;

  try
  {
    json = JSON.parse(pagesText);
  }
  catch (e)
  {
    return { success: false, error: `The answer of gh is no JSON: ${toErrorMessage(e)}` };
  }

  const pages = releasePagesSchema.safeParse(json);

  if (!pages.success)
  {
    return {
      success: false,
      error: `The answer of gh is no list of releases: ${formatInvalidFields(pages.error.issues)}`,
    };
  }

  return { success: true, value: pages.data.flat() };
};

// Every release of the repository, the drafts among them, which GitHub lists only for a token that may write them.
export const loadRepositoryReleases = async (
  runGh: RunGh,
  repository: string,
): Promise<Result<RepositoryRelease[], string>> =>
{
  const answer = await runGh(['api', '--paginate', '--slurp', `repos/${repository}/releases?per_page=100`]);

  return answer.success ? parseReleasePages(answer.value) : answer;
};
