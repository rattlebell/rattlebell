import { createRegistryClient } from '@rattlebell/contract/client';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { createDeadlineFetch } from './deadline-fetch.ts';
import { createGhRunner } from './gh.ts';
import { publishProofKits } from './publish-proof-kits.ts';

// As long as one call of gh may take, since a download and an upload carry the same archive.
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000;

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
    fetch: createDeadlineFetch(REQUEST_TIMEOUT_MS),
    token: null,
  }),
  runGh: createGhRunner({ pathVariable: pathVariable, home: home, token: token }),
  writeLine: (line) =>
  {
    console.log(line);
  },
});

process.exitCode = end === 'complete' ? 0 : 1;
