import type { RegistryClient } from '@rattlebell/contract/client';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';

import { createRegistryClient } from '@rattlebell/contract/client';
import { getPackageScope } from '@rattlebell/contract/names';

import type { LearnedPackages } from './reading-client.ts';
import type { ReadingToken } from './reading-token.ts';

import { createReadingClient } from './reading-client.ts';

export type RegistryReading = {
  // A client over this fetch that asks the member routes first for a package of a scope the reading token reads. Every
  // client of a run shares what the run learned.
  openClient: (fetch: typeof globalThis.fetch) => RegistryClient;
  // Where the package lives, as this run read it; null while it read nothing of it, and in a run offline.
  findVisibility: (name: PackageName) => PackageVisibility | null;
  // Whether a store closes itself to other users before it takes something of the package: for a private one, and for a
  // scoped name whose place this run did not read, as in a run offline. A flat name is always public.
  mayBePrivate: (name: PackageName) => boolean;
};

export const createRegistryReading = (params: {
  registryUrl: string;
  // Carried by every group of a client but members, which carries the reading token.
  token: string | null;
  readingToken: ReadingToken | null;
  reportNotice: (text: string) => void;
}): RegistryReading =>
{
  const learned: LearnedPackages = { memberScopes: null, visibilities: new Map(), programPackages: new Map() };

  return {
    openClient: (fetch) =>
    {
      const { members } = createRegistryClient({
        baseUrl: params.registryUrl,
        fetch: fetch,
        token: params.readingToken?.secret ?? null,
      });

      return createReadingClient({
        registryUrl: params.registryUrl,
        fetch: fetch,
        everybody: createRegistryClient({ baseUrl: params.registryUrl, fetch: fetch, token: params.token }),
        members: members,
        readingTokenOrigin: params.readingToken?.origin ?? null,
        learned: learned,
        reportNotice: params.reportNotice,
      });
    },
    findVisibility: (name) => learned.visibilities.get(name) ?? null,
    mayBePrivate: (name) => getPackageScope(name) !== null && learned.visibilities.get(name) !== 'public',
  };
};
