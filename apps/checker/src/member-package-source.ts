import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { Readable } from 'node:stream';

import type { MemberAccess } from './checker/environment.ts';
import type { PackageSource } from './package-source.ts';
import type { RegistryObjectLoad } from './platform-check-storage.ts';

import { PassThrough } from 'node:stream';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { createRegistryClient, fetchServedFile } from '@rattlebell/contract/client';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { getPackageScope } from '@rattlebell/contract/names';

const DOWNLOAD_FIX =
  'Queue the check again; if it keeps failing, report this message to the maintainers of rattlebell.';

const isNotFound = (result: BellResult<unknown>): boolean =>
{
  return !result.success && result.error.code === 'not-found';
};

// Answers registry-unreachable for no answer and not-found for a refused status, so the caller can tell the two apart.
const fetchSignedFile = (fetchSecretly: typeof fetch, signedUrl: string): Promise<BellResult<Response>> =>
{
  return fetchServedFile({
    fetch: fetchSecretly,
    url: signedUrl,
    buildUnansweredError: (address) =>
    {
      return {
        code: 'registry-unreachable',
        message: `the download at ${address} got no answer, or one that sends it on to another address`,
        fix: DOWNLOAD_FIX,
      };
    },
    readRefusedError: (address, answer) =>
    {
      return {
        code: 'not-found',
        message: `the download at ${address} was refused with the status ${answer.status}`,
        fix: DOWNLOAD_FIX,
      };
    },
  });
};

// Words the fault of a body itself, since the reader puts the message of the error it meets into the reason of the
// check, and one of the connection could quote the signed URL.
const relayBody = (body: Readable): Readable =>
{
  const relayed = new PassThrough();

  body.on('error', () =>
  {
    relayed.destroy(new Error('the connection of the download broke off'));
  });
  // An error event before the caller reads would end the process; the stream still answers the error to its reader.
  relayed.on('error', () => null);
  relayed.on('close', () =>
  {
    body.destroy();
  });

  return body.pipe(relayed);
};

const loadMemberTarball = async (params: {
  memberClient: RegistryClient;
  fetchSecretly: typeof fetch;
  name: PackageName;
  version: Version;
}): Promise<RegistryObjectLoad> =>
{
  const loadSignedFile = async (): Promise<BellResult<Response>> =>
  {
    const tarball = await params.memberClient.members.getVersionTarball({ name: params.name, version: params.version });

    if (!tarball.success)
    {
      return {
        success: false,
        error: {
          code: 'internal',
          message: `the registry answered the request for its address with the error ${tarball.error.code}`,
          fix: DOWNLOAD_FIX,
        },
      };
    }

    return fetchSignedFile(params.fetchSecretly, tarball.value.url);
  };
  const firstAnswer = await loadSignedFile();
  // The storage refuses a URL that ran out, so a refused download gets one more.
  const stream = toServedFileStream({
    answer: isNotFound(firstAnswer) ? await loadSignedFile() : firstAnswer,
    fileText: 'the tarball',
  });

  return stream.success
    ? { success: true, value: relayBody(stream.value) }
    : { success: false, error: stream.error.message };
};

// Reads the packages of one scope as its members do, private ones among them, and every other package from the public
// source. Only not-found moves a name of the scope on to that source.
export const createMemberPackageSource = (params: {
  registryUrl: string;
  fetch: typeof fetch;
  memberAccess: MemberAccess;
  publicSource: PackageSource;
}): PackageSource =>
{
  // A redirect would hand the token or a signed URL to a host the registry did not name.
  const fetchSecretly: typeof fetch = (input, init) =>
  {
    return params.fetch(input, { ...init, redirect: 'error' });
  };
  const memberClient = createRegistryClient({
    baseUrl: params.registryUrl,
    fetch: fetchSecretly,
    token: params.memberAccess.readToken,
  });
  const isInScope = (name: PackageName): boolean =>
  {
    return getPackageScope(name) === params.memberAccess.scope;
  };

  return {
    loadCheckRun: async (identity) =>
    {
      if (!isInScope(identity.name))
      {
        return params.publicSource.loadCheckRun(identity);
      }

      const checkRun = await memberClient.members.getCheckRun({
        name: identity.name,
        version: identity.version,
        compiler: formatCompilerKey(identity.compiler),
      });

      return isNotFound(checkRun) ? params.publicSource.loadCheckRun(identity) : checkRun;
    },
    loadPackage: async (name) =>
    {
      if (!isInScope(name))
      {
        return params.publicSource.loadPackage(name);
      }

      const document = await memberClient.members.getPackageDocument({ name: name });

      if (document.success)
      {
        return {
          success: true,
          value: {
            document: document.value,
            loadTarball: (version) =>
            {
              return loadMemberTarball({
                memberClient: memberClient,
                fetchSecretly: fetchSecretly,
                name: name,
                version: version,
              });
            },
          },
        };
      }

      if (!isNotFound(document))
      {
        return document;
      }

      const publicPackage = await params.publicSource.loadPackage(name);

      // A name of the scope that another scope owns is not the package the check asks for.
      return publicPackage.success && publicPackage.value.document.owner !== params.memberAccess.scope
        ? document
        : publicPackage;
    },
  };
};
