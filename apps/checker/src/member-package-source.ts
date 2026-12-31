import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { MemberAccess } from './checker/environment.ts';
import type { PackageSource } from './package-source.ts';
import type { RegistryObjectLoad } from './platform-check-storage.ts';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { createRegistryClient, fetchServedFile } from '@rattlebell/contract/client';
import { downloadSignedFile, loadMembersFirst } from '@rattlebell/contract/member-reading';
import { getPackageScope } from '@rattlebell/contract/names';

import { createRoutePackageSource } from './route-package-source.ts';

// A BellError takes a fix, which the reason of a check leaves out.
const DOWNLOAD_FIX =
  'Queue the check again; if it keeps failing, report this message to the maintainers of rattlebell.';

const fetchSignedFile = (fetchWithoutRedirect: typeof fetch, signedUrl: string): Promise<BellResult<Response>> =>
{
  return fetchServedFile({
    fetch: fetchWithoutRedirect,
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

const loadMemberTarball = async (params: {
  memberClient: RegistryClient;
  fetchWithoutRedirect: typeof fetch;
  name: PackageName;
  version: Version;
}): Promise<RegistryObjectLoad> =>
{
  const loadAddress = async (): Promise<BellResult<string>> =>
  {
    const tarball = await params.memberClient.members.getVersionTarball({ name: params.name, version: params.version });

    if (!tarball.success)
    {
      return {
        success: false,
        error: {
          code: tarball.error.code,
          message: `the registry answered the request for its address with the error ${tarball.error.code}`,
          fix: DOWNLOAD_FIX,
        },
      };
    }

    return { success: true, value: tarball.value.url };
  };
  const download = await downloadSignedFile({
    loadAddress: loadAddress,
    download: (signedUrl) => fetchSignedFile(params.fetchWithoutRedirect, signedUrl),
  });
  const stream = toServedFileStream({ answer: download, fileText: 'the tarball' });

  return stream.success ? stream : { success: false, error: stream.error.message };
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
  const fetchWithoutRedirect: typeof fetch = (input, init) =>
  {
    return params.fetch(input, { ...init, redirect: 'error' });
  };
  const memberClient = createRegistryClient({
    baseUrl: params.registryUrl,
    fetch: fetchWithoutRedirect,
    token: params.memberAccess.readToken,
  });
  const memberSource = createRoutePackageSource({
    routes: memberClient.members,
    loadTarball: (name, version) =>
    {
      return loadMemberTarball({
        memberClient: memberClient,
        fetchWithoutRedirect: fetchWithoutRedirect,
        name: name,
        version: version,
      });
    },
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

      const checkRun = await loadMembersFirst({
        loadForMembers: () => memberSource.loadCheckRun(identity),
        loadForEverybody: () => params.publicSource.loadCheckRun(identity),
        // A check run names no owner; loadPackage refuses a package of another scope.
        isOfScope: () => true,
      });

      return checkRun.result;
    },
    loadPackage: async (name) =>
    {
      if (!isInScope(name))
      {
        return params.publicSource.loadPackage(name);
      }

      const sourcedPackage = await loadMembersFirst({
        loadForMembers: () => memberSource.loadPackage(name),
        loadForEverybody: () => params.publicSource.loadPackage(name),
        isOfScope: (sourced) => sourced.document.owner === params.memberAccess.scope,
      });

      return sourcedPackage.result;
    },
  };
};
