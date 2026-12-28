import { createRegistryClient } from '@rattlebell/contract/client';
import { createDeadlineFetch } from '@rattlebell/contract/deadline-fetch';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { createGhRunner } from './gh.ts';
import { publishProofKits } from './publish-proof-kits.ts';

// The runs of the workflow follow one another, so a hanging transfer would hold back every later one. One upload takes
// both archives of a release: even two of the largest assets GitHub takes, each just under 2 GiB, pass within the half
// hour at 2.4 MB/s, which leaves room for a slow day.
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
