import { beforeEach, describe, expect, it } from 'vitest';

import type { RegistryClient } from '@rattlebell/contract/client';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecProgramCheck, buildSpecServedProgram } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import { getSpecValue } from '../testing/bell-result.ts';
import { SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import {
  buildSpecStoredTarballPath,
  serveSpecMemberScopes,
  serveSpecPrivateReleases,
  SPEC_LOGIN_TOKEN,
  SPEC_SIGNATURE,
} from '../testing/private-packages.ts';
import { createRegistryReading } from './registry-reading.ts';

const secretName = packageNameSchema.parse('acme__secret');
const firstVersion = versionSchema.parse('1.0.0');

// Repeats once whatever failed. The rules of the one bell runs with have a spec of their own.
const buildRepeatingFetch = (startRequest: typeof fetch): typeof fetch =>
{
  return (input, init) => startRequest(input, init).catch(() => startRequest(input, init));
};

const openSpecClient = (fetch: typeof globalThis.fetch): RegistryClient =>
{
  return createRegistryReading({
    registryUrl: SPEC_REGISTRY_URL,
    loginCall: 'bell login',
    token: SPEC_LOGIN_TOKEN,
    readingToken: { origin: 'login', secret: SPEC_LOGIN_TOKEN },
    buildRepeatingFetch: buildRepeatingFetch,
    reportNotice: () => undefined,
  }).openClient(fetch);
};

beforeEach(() =>
{
  fakeRegistry.reset();
  serveSpecMemberScopes(['acme']);
});

describe('two programs of a private package whose paths differ in the query alone', () =>
{
  const PROGRAM_PATH = '/api/programs/file';

  const buildSignedProgram = (name: string, integrityLetter: string) =>
  {
    return {
      ...buildSpecServedProgram({ name: name, integrity: `sha256-${integrityLetter.repeat(42)}A=` }),
      path: `${PROGRAM_PATH}?of=${name}&signature=${SPEC_SIGNATURE}`,
    };
  };

  // Answers each program with its name for its bytes.
  const fetchWithPrograms: typeof fetch = (input, init) =>
  {
    const url = new URL(input instanceof Request ? input.url : input);

    return url.pathname === PROGRAM_PATH
      ? Promise.resolve(new Response(url.searchParams.get('of')))
      : fakeRegistry.fetch(input, init);
  };

  it('are each downloaded with their own bytes', async () =>
  {
    serveSpecPrivateReleases(secretName, [{
      version: firstVersion,
      platform: [
        buildSpecProgramCheck([{
          dependencies: {},
          programs: [buildSignedProgram('serve', 'S'), buildSignedProgram('migrate', 'M')],
        }]),
      ],
    }]);
    const client = openSpecClient(fetchWithPrograms);
    const document = getSpecValue(await client.packages.getPackageDocument({ name: secretName }));
    const programs = document.versions
      .flatMap((version) => version.checks)
      .flatMap((check) => check.state === 'accepted' ? check.programSets ?? [] : [])
      .flatMap((programSet) => programSet.programs)
      .filter((program) => program.state === 'served');
    const downloads: Record<string, string> = {};

    for (const program of programs)
    {
      const answer = await client.fetchProgram({
        name: secretName,
        program: program,
        text: `program ${program.name} of @acme/secret 1.0.0`,
      });

      downloads[program.name] = await getSpecValue(answer).text();
    }

    expect(downloads).toEqual({ serve: 'serve', migrate: 'migrate' });
  });
});

describe('the signed tarball of a private package', () =>
{
  it('is asked for again after the storage reset the connection', async () =>
  {
    serveSpecPrivateReleases(secretName, [{ version: firstVersion }]);
    const storedPath = buildSpecStoredTarballPath(secretName, firstVersion);
    let storageCallCount = 0;
    const client = openSpecClient((input, init) =>
    {
      if (new URL(input instanceof Request ? input.url : input).pathname === storedPath)
      {
        storageCallCount += 1;

        if (storageCallCount === 1)
        {
          const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });

          return Promise.reject(new TypeError('fetch failed', { cause: cause }));
        }
      }

      return fakeRegistry.fetch(input, init);
    });

    const answer = await client.fetchTarball({ name: secretName, version: firstVersion, isCi: false });

    expect(answer.success ? null : answer.error).toBeNull();
    expect(storageCallCount).toBe(2);
  });
});
