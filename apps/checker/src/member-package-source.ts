import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { MemberAccess } from './checker/environment.ts';
import type { PackageSource } from './package-source.ts';
import type { RegistryObjectLoad } from './platform-check-storage.ts';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { forbidRedirects } from '@rattlebell/contract/bound-fetch';
import { createRegistryClient } from '@rattlebell/contract/client';
import { downloadSignedFile, loadMembersFirst } from '@rattlebell/contract/member-reading';
import { getPackageScope } from '@rattlebell/contract/names';

import { createRoutePackageSource } from './route-package-source.ts';
import { DOWNLOAD_FIX, fetchSignedFile } from './signed-file.ts';

const loadMemberTarball = async (params: {
  memberClient: RegistryClient;
  fetch: typeof fetch;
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
    download: (signedUrl) => fetchSignedFile(params.fetch, signedUrl),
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
  const memberClient = createRegistryClient({
    baseUrl: params.registryUrl,
    fetch: forbidRedirects(params.fetch),
    token: params.memberAccess.readToken,
  });
  const memberSource = createRoutePackageSource({
    routes: memberClient.members,
    loadTarball: (name, version) =>
    {
      return loadMemberTarball({
        memberClient: memberClient,
        fetch: params.fetch,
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
