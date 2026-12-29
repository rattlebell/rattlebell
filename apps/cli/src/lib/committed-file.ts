import { z } from 'zod';

import type {
  ChildProcessOutcome,
  ChildProcessTimeout,
  GatheredChildProcess,
} from '@rattlebell/child-process/child-process';

import { buildChildProcessEnv, gatherChildProcess, hasSucceeded } from '@rattlebell/child-process/child-process';

// Git answers from the disk alone; one that hangs, such as on a network share, must not hold the command.
const gitTimeout: ChildProcessTimeout = { afterMs: 30_000, graceMs: 1000 };

// The full id of an object of a git repository, by SHA-1 or by SHA-256.
export const gitObjectIdSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u).brand<'GitObjectId'>();

export type GitObjectId = z.infer<typeof gitObjectIdSchema>;

// Git exits with 128 for every fatal fault, so only this text tells a missing repository from another one, such as a
// repository of another user. The rest of the line names the folders git looked in.
const NO_REPOSITORY_LINE_START = 'fatal: not a git repository (or any ';

type CommittedFileFound = {
  kind: 'found';
  commit: GitObjectId;
  text: string;
};

type CommittedFileGitMissing = {
  kind: 'git-missing';
};

type CommittedFileNoRepository = {
  kind: 'no-repository';
};

type CommittedFileCommitUnknown = {
  kind: 'commit-unknown';
};

type CommittedFileFileMissing = {
  kind: 'file-missing';
  commit: GitObjectId;
};

type CommittedFileGitFailed = {
  kind: 'git-failed';
  // Such as `git rev-parse`.
  commandText: string;
  outcome: ChildProcessOutcome;
  // What git wrote on stderr.
  errorLines: string[];
};

export type CommittedFileUnsuccessful =
  | CommittedFileGitMissing
  | CommittedFileNoRepository
  | CommittedFileCommitUnknown
  | CommittedFileFileMissing
  | CommittedFileGitFailed;

export type CommittedFile = CommittedFileFound | CommittedFileUnsuccessful;

type GitPlace = {
  folderPath: string;
  env: Record<string, string>;
};

type GitCommand = {
  name: 'rev-parse' | 'cat-file' | 'ls-tree';
  arguments: string[];
};

// Git reads these before the folder it runs in. A hook of git sets GIT_DIR alone, and then takes the folder for the top
// of the repository.
const repositoryVariableNames = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'];

const removeRepositoryVariables = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(Object.entries(env).filter(([name]) => !repositoryVariableNames.includes(name)));
};

const runGitCommand = (place: GitPlace, command: GitCommand): Promise<GatheredChildProcess> =>
{
  return gatherChildProcess({
    command: ['git', command.name, ...command.arguments],
    folderPath: place.folderPath,
    env: {
      ...removeRepositoryVariables(buildChildProcessEnv(place.env)),
      // The untranslated messages.
      LC_ALL: 'C',
      // A partial clone would download a missing object into the repository.
      GIT_NO_LAZY_FETCH: '1',
      GIT_OPTIONAL_LOCKS: '0',
    },
    timeout: gitTimeout,
  });
};

const hasExitedWith = (run: GatheredChildProcess, exitCode: number): boolean =>
{
  return run.outcome.kind === 'exited' && run.outcome.exitCode === exitCode;
};

const buildGitFailed = (commandName: GitCommand['name'], run: GatheredChildProcess): CommittedFileGitFailed =>
{
  return {
    kind: 'git-failed',
    commandText: `git ${commandName}`,
    outcome: run.outcome,
    errorLines: run.errorLines,
  };
};

type ObjectSearchFound = {
  kind: 'object';
  id: GitObjectId;
};

type ObjectSearch =
  | ObjectSearchFound
  | CommittedFileGitMissing
  | CommittedFileNoRepository
  | CommittedFileCommitUnknown
  | CommittedFileGitFailed;

const findObject = async (place: GitPlace, objectName: string): Promise<ObjectSearch> =>
{
  const run = await runGitCommand(place, {
    name: 'rev-parse',
    arguments: ['--verify', '--quiet', '--end-of-options', objectName],
  });

  if (run.outcome.kind === 'not-started' && run.outcome.errorCode === 'ENOENT')
  {
    return { kind: 'git-missing' };
  }

  if (hasExitedWith(run, 1))
  {
    return { kind: 'commit-unknown' };
  }

  if (hasExitedWith(run, 128) && run.errorLines.some((line) => line.startsWith(NO_REPOSITORY_LINE_START)))
  {
    return { kind: 'no-repository' };
  }

  if (!hasSucceeded(run.outcome))
  {
    return buildGitFailed('rev-parse', run);
  }

  const id = gitObjectIdSchema.safeParse(run.outputLines[0]);

  // For a name such as ^main, which excludes a commit, git succeeds and writes the id behind a caret.
  return id.success ? { kind: 'object', id: id.data } : { kind: 'commit-unknown' };
};

const findCommit = async (place: GitPlace, commitName: string): Promise<ObjectSearch> =>
{
  // The name alone, since git reads what follows a name such as `:/words of a message` as part of the words.
  const named = await findObject(place, commitName);

  // The id of an annotated tag leads to its commit, and that of a file or a folder to none.
  return named.kind === 'object' ? findObject(place, `${named.id}^{commit}`) : named;
};

// Reads the file of the name in the folder, as the commit holds it, and changes nothing in the repository.
export const loadCommittedFile = async (params: {
  // Any name git takes for a commit, such as a branch or HEAD~1.
  commitName: string;
  folderPath: string;
  fileName: string;
  env: Record<string, string>;
}): Promise<CommittedFile> =>
{
  const place: GitPlace = { folderPath: params.folderPath, env: params.env };
  const commit = await findCommit(place, params.commitName);

  if (commit.kind !== 'object')
  {
    return commit;
  }

  const content = await runGitCommand(place, {
    name: 'cat-file',
    arguments: ['blob', `${commit.id}:./${params.fileName}`],
  });

  if (hasSucceeded(content.outcome))
  {
    return { kind: 'found', commit: commit.id, text: content.outputText };
  }

  // The exit code 128 of cat-file also stands for an object the clone lacks. ls-tree succeeds without a line only where
  // the commit holds no such file.
  const listing = await runGitCommand(place, {
    name: 'ls-tree',
    arguments: [commit.id, '--', `./${params.fileName}`],
  });

  return hasSucceeded(listing.outcome) && listing.outputLines.length === 0
    ? { kind: 'file-missing', commit: commit.id }
    : buildGitFailed('cat-file', content);
};
