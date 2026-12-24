import type { RunGh } from './gh.ts';

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { createGhRunner, loadRepositoryReleases } from './gh.ts';

// Runs the script as gh, the only one on the PATH it hands over; null leaves no gh there.
const createSpecGhRunner = async (script: string | null): Promise<RunGh> =>
{
  const folderPath = await createTemporaryFolder();

  if (script !== null)
  {
    await writeFile(join(folderPath, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }

  return createGhRunner({ pathVariable: folderPath, home: '/home/spec', token: 'token-of-the-spec' });
};

describe('createGhRunner', () =>
{
  it('hands each argument over as it is and answers stdout alone, on one line', async () =>
  {
    const runGh = await createSpecGhRunner('echo note >&2; for argument in "$@"; do echo "[$argument]"; done');

    expect(await runGh(['release', 'a title; with $HOME'])).toBe('[release] [a title; with $HOME]');
  });

  it('hands over the home and the token, and no variable of the runner', async () =>
  {
    const runGh = await createSpecGhRunner('echo "$HOME $GH_TOKEN ${VITEST:-unset}"');

    expect(process.env['VITEST']).toBeDefined();
    expect(await runGh([])).toBe('/home/spec token-of-the-spec unset');
  });

  it('throws with the end of gh and its stderr on another exit code than 0', async () =>
  {
    const runGh = await createSpecGhRunner('echo partial; echo "HTTP 502" >&2; echo "try again" >&2; exit 4');

    await expect(runGh(['release', 'delete'])).rejects.toThrow(
      'gh release delete exited with the code 4.\nHTTP 502\ntry again',
    );
  });

  it('throws when no gh stands on the PATH', async () =>
  {
    const runGh = await createSpecGhRunner(null);

    await expect(runGh(['api'])).rejects.toThrow('gh api could not start: ENOENT.');
  });
});

describe('loadRepositoryReleases', () =>
{
  const answerPages = (pages: unknown): RunGh =>
  {
    return () => Promise.resolve(JSON.stringify(pages));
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

      return answerPages(pages)(args);
    }, 'owner/name');

    expect(calls).toEqual([['api', '--paginate', '--slurp', 'repos/owner/name/releases?per_page=100']]);
    expect(releases).toEqual([
      { tag: 'proof-kit-a', isDraft: true, assets: [{ name: 'a.tar.zst', sizeBytes: 7, digest: digest }] },
      { tag: 'cli-v0.7.0', isDraft: false, assets: [{ name: 'old', sizeBytes: 1, digest: null }] },
    ]);
  });

  it.each([0x2028, 0x2029])('reads the releases when the text of one holds the character %i', async (codePoint) =>
  {
    const text = `one${String.fromCodePoint(codePoint)}two`;
    const pages = JSON.stringify([[{ tag_name: 'cli-v0.7.0', draft: false, assets: [], body: text }]]);
    const runGh = await createSpecGhRunner(`printf '%s\\n' '${pages}'`);

    expect(await loadRepositoryReleases(runGh, 'owner/name')).toEqual([
      { tag: 'cli-v0.7.0', isDraft: false, assets: [] },
    ]);
  });

  it('answers no release for a repository without one', async () =>
  {
    expect(await loadRepositoryReleases(answerPages([[]]), 'owner/name')).toEqual([]);
  });

  it.each([
    { case: 'an error in place of the pages', pages: { message: 'Not Found' } },
    { case: 'a release without its draft state', pages: [[{ tag_name: 'proof-kit-a', assets: [] }]] },
  ])('throws for $case', async (testCase) =>
  {
    await expect(loadRepositoryReleases(answerPages(testCase.pages), 'owner/name')).rejects.toThrow();
  });
});
