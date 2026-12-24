import { createRegistryClient } from '@rattlebell/contract/client';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { createDeadlineFetch } from './deadline-fetch.ts';
import { createGhRunner } from './gh.ts';
import { publishProofKits } from './publish-proof-kits.ts';

// The runs of the workflow follow one another, so a hanging transfer would hold back every later one. The largest asset
// GitHub takes, just under 2 GiB, passes within the half hour at 1.2 MB/s, which leaves room for a slow day.
const ARCHIVE_TRANSFER_TIMEOUT_MS = 30 * 60 * 1000;

const pathVariable = process.env['PATH'];
const home = process.env['HOME'];
const token = process.env['GITHUB_TOKEN'];

if (pathVariable === undefined || home === undefined || token === undefined)
{
  throw new Error('PATH, HOME, and GITHUB_TOKEN name what gh runs with.');
}

const end = await publishProofKits({
  registry: createRegistryClient({
    baseUrl: PRODUCTION_ORIGIN,
    fetch: createDeadlineFetch(ARCHIVE_TRANSFER_TIMEOUT_MS),
    token: null,
  }),
  runGh: createGhRunner({
    pathVariable: pathVariable,
    home: home,
    token: token,
    timeoutMs: ARCHIVE_TRANSFER_TIMEOUT_MS,
  }),
  writeLine: (line) =>
  {
    console.log(line);
  },
});

process.exitCode = end === 'complete' ? 0 : 1;
