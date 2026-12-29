import type { RunGh } from './gh.ts';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { createGhRunner, loadRepositoryReleases } from './gh.ts';

// Runs the script as gh, the only one on the PATH it hands over; null leaves no gh there.
const createSpecGhRunner = async (script: string | null): Promise<RunGh> =>
{
  const folderPath = script === null ? await createTemporaryFolder() : await createSpecProgram('gh', script);

  return createGhRunner({
    pathVariable: folderPath,
    home: '/home/spec',
    token: 'token-of-the-spec',
    timeoutMs: 10_000,
  });
};

describe('createGhRunner', () =>
{
  it('hands each argument over as it is and answers stdout alone, unchanged', async () =>
  {
    const runGh = await createSpecGhRunner('echo note >&2; for argument in "$@"; do echo "[$argument]"; done');

    expect(await runGh(['release', 'a title; with $HOME'])).toEqual({
      success: true,
      value: '[release]\n[a title; with $HOME]\n',
    });
  });

  it('hands over the home and the token, and no variable of the runner', async () =>
  {
    const runGh = await createSpecGhRunner('echo "$HOME $GH_TOKEN ${VITEST:-unset}"');

    expect(process.env['VITEST']).toBeDefined();
    expect(await runGh([])).toEqual({ success: true, value: '/home/spec token-of-the-spec unset\n' });
  });

  it('answers the end of gh and its stderr as the failure on another exit code than 0', async () =>
  {
    const runGh = await createSpecGhRunner('echo partial; echo "HTTP 502" >&2; echo "try again" >&2; exit 4');

    expect(await runGh(['release', 'delete'])).toEqual({
      success: false,
      error: 'gh release delete exited with the code 4.\nHTTP 502\ntry again',
    });
  });

  it('answers a failure when no gh stands on the PATH', async () =>
  {
    const runGh = await createSpecGhRunner(null);

    expect(await runGh(['api'])).toEqual({ success: false, error: 'gh api could not start: ENOENT.' });
  });
});

describe('loadRepositoryReleases', () =>
{
  const answerText = (text: string): RunGh =>
  {
    return () => Promise.resolve({ success: true, value: text });
  };

  it('asks for every page and joins the releases of all, with the uploaded assets alone', async () =>
  {
    const calls: string[][] = [];
    const digest = `sha256:${'0'.repeat(64)}`;
    const pages = [
      [{
        id: 1,
        tag_name: 'proof-kit-a',
        draft: true,
        assets: [
          { id: 2, name: 'a.tar.zst', size: 7, state: 'uploaded', digest: digest },
          { id: 3, name: 'b.tar.zst', size: 0, state: 'starter', digest: null },
        ],
      }],
      [{
        id: 4,
        tag_name: 'cli-v0.7.0',
        draft: false,
        assets: [{ id: 5, name: 'old', size: 1, state: 'uploaded', digest: null }],
      }],
    ];

    const releases = await loadRepositoryReleases((args) =>
    {
      calls.push(args);

      return answerText(JSON.stringify(pages))(args);
    }, 'owner/name');

    expect(calls).toEqual([['api', '--paginate', '--slurp', 'repos/owner/name/releases?per_page=100']]);
    expect(releases).toEqual({
      success: true,
      value: [
        { tag: 'proof-kit-a', isDraft: true, assets: [{ name: 'a.tar.zst', sizeBytes: 7, digest: digest }] },
        { tag: 'cli-v0.7.0', isDraft: false, assets: [{ name: 'old', sizeBytes: 1, digest: null }] },
      ],
    });
  });

  it.each([0x2028, 0x2029])('reads the releases when the text of one holds the character %i', async (codePoint) =>
  {
    const text = `one${String.fromCodePoint(codePoint)}two`;
    const pages = JSON.stringify([[{ tag_name: 'cli-v0.7.0', draft: false, assets: [], body: text }]]);
    const runGh = await createSpecGhRunner(`printf '%s\\n' '${pages}'`);

    expect(await loadRepositoryReleases(runGh, 'owner/name')).toEqual({
      success: true,
      value: [{ tag: 'cli-v0.7.0', isDraft: false, assets: [] }],
    });
  });

  it('answers no release for a repository without one', async () =>
  {
    expect(await loadRepositoryReleases(answerText('[[]]'), 'owner/name')).toEqual({ success: true, value: [] });
  });

  it('passes the failure of gh on', async () =>
  {
    const failure = { success: false as const, error: 'gh api exited with the code 1.' };

    expect(await loadRepositoryReleases(() => Promise.resolve(failure), 'owner/name')).toEqual(failure);
  });

  it.each([
    { case: 'a text that is no JSON', text: '[[', error: 'The answer of gh is no JSON: ' },
    {
      case: 'an error in place of the pages',
      text: '{"message":"Not Found"}',
      error: 'The answer of gh is no list of releases: (root): ',
    },
    {
      case: 'a release without its draft state',
      text: '[[{"tag_name":"proof-kit-a","assets":[]}]]',
      error: 'The answer of gh is no list of releases: 0.0.draft: ',
    },
  ])('answers a failure that says what was wrong for $case', async (testCase) =>
  {
    const releases = await loadRepositoryReleases(answerText(testCase.text), 'owner/name');

    expect(releases.success).toBe(false);
    expect(releases).toHaveProperty('error', expect.stringContaining(testCase.error));
  });
});
