import type { ServedProgram } from '@rattlebell/contract/checks';
import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { RouteGroup } from '@rattlebell/contract/routes/entry';
import type { MemberScopes } from '@rattlebell/contract/routes/members';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';
import type { Version } from '@rattlebell/contract/versions';

import { fetchServedFile } from '@rattlebell/contract/client';
import { downloadSignedFile, loadMembersFirst } from '@rattlebell/contract/member-reading';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  getPackageScope,
  packageNameSchema,
} from '@rattlebell/contract/names';
import { routeGroups } from '@rattlebell/contract/routes/groups';

import type { ReadingToken } from './reading-token.ts';

import { decideMemberScopes, isScopeReadable, noMemberScopes } from './member-scopes.ts';
import { addPrivatePackageHint } from './missing-package.ts';
import { listSearchedNames } from './searched-names.ts';
import { findSignedPath, removeProgramSignatures } from './signed-programs.ts';

type PublicSearch<TPage> = {
  text: string;
  emptyPage: TPage;
  askEverybody: () => Promise<BellResult<TPage>>;
};

export type ReadingClient = RegistryClient & {
  // Answers the empty page, and sends no search, where its text spells the name of a private package.
  searchPublicly: <TPage>(search: PublicSearch<TPage>) => Promise<BellResult<TPage>>;
};

// What the clients of one run share.
export type LearnedPackages = {
  // null until the registry answered. A failure is not kept, since another client may get an answer.
  memberScopes: MemberScopes | null;
  visibilities: Map<PackageName, PackageVisibility>;
};

type ReadingClientParams = {
  registryUrl: string;
  // The call that logs in at that registry.
  loginCall: string;
  // Downloads what a signed URL names, without a token. It repeats a read of the registry itself, and of no other host.
  fetch: typeof fetch;
  buildRepeatingFetch: (startRequest: typeof fetch) => typeof fetch;
  // The client whose groups ask what everybody may read.
  everybody: RegistryClient;
  members: RegistryClient['members'];
  // Of the token members carries; null where it carries none, so the run reads no private package.
  readingTokenOrigin: ReadingToken['origin'] | null;
  learned: LearnedPackages;
  reportNotice: (text: string) => void;
};

// A call by the name of a package, whatever else its request holds.
type PackageCall = (request: { name: string; }) => Promise<BellResult<unknown>>;

type ProgramFile = {
  name: PackageName;
  program: ServedProgram;
  text: string;
};

const PACKAGE_ROUTE_PATH = '/packages/:name';

// The groups whose routes everybody may read by the name of a package.
const packageGroupNames = ['packages', 'advisories', 'downloads', 'stars'] as const;

type PackageGroupName = (typeof packageGroupNames)[number];

const buildNoTwinError = (name: PackageName): BellError =>
{
  const packageText = formatPackageDisplayName(name);

  return {
    code: 'invalid-request',
    message:
      `${packageText} is a private package. A private package has no advisories, no likes, and no count of downloads, so bell sent nothing.`,
    fix: `Leave ${packageText} out of this command.`,
  };
};

// A redirect would hand the signed URL to a host the registry did not name.
const fetchSignedTarball = (params: {
  fetch: typeof fetch;
  signedUrl: string;
  packageText: string;
}): Promise<BellResult<Response>> =>
{
  return fetchServedFile({
    fetch: (input, init) => params.fetch(input, { ...init, redirect: 'error' }),
    url: params.signedUrl,
    buildUnansweredError: (address) =>
    {
      return {
        code: 'registry-unreachable',
        message:
          `The download of the tarball of ${params.packageText} at ${address} got no answer, or one that sends it on to another address.`,
        fix: 'Check that the network connection reaches the host of this address, then run the command again.',
      };
    },
    readRefusedError: (address, answer) =>
    {
      return {
        code: 'internal',
        message:
          `The download of the tarball of ${params.packageText} at ${address} was refused with the status ${answer.status}.`,
        fix: 'Run the command again later; if it keeps failing, report this message to the maintainers of rattlebell.',
      };
    },
  });
};

// Leads each read of a package to where the package lives: a private one to the routes of the members, every other one
// to those of everybody, so no read sends the name of a private package to a route everybody may ask. What changes a
// package, such as its yank, goes to the routes of publish, which answer nobody without a token.
export const createReadingClient = (params: ReadingClientParams): ReadingClient =>
{
  const repeatingFetch = params.buildRepeatingFetch(params.fetch);
  const pendingDocuments = new Map<PackageName, Promise<BellResult<PackageDocument>>>();
  let pendingMemberScopes: Promise<BellResult<MemberScopes>> | null = null;

  const askMemberScopes = async (origin: ReadingToken['origin']): Promise<BellResult<MemberScopes>> =>
  {
    const answer = await params.members.listMemberScopes({});

    // Another client of the run may have got its answer meanwhile, and told of it.
    if (params.learned.memberScopes !== null)
    {
      return { success: true, value: params.learned.memberScopes };
    }

    const { result, notice } = decideMemberScopes({
      answer: answer,
      origin: origin,
      registryUrl: params.registryUrl,
      loginCall: params.loginCall,
    });

    if (result.success)
    {
      params.learned.memberScopes = result.value;
    }

    if (notice !== null)
    {
      params.reportNotice(notice);
    }

    return result;
  };

  const loadMemberScopes = async (): Promise<BellResult<MemberScopes>> =>
  {
    if (params.learned.memberScopes !== null)
    {
      return { success: true, value: params.learned.memberScopes };
    }

    if (params.readingTokenOrigin === null)
    {
      return { success: true, value: noMemberScopes };
    }

    pendingMemberScopes ??= askMemberScopes(params.readingTokenOrigin).finally(() =>
    {
      pendingMemberScopes = null;
    });

    return pendingMemberScopes;
  };

  // Adds the hint to the not-found of a scoped name. Once the run read where the package lives, the not-found is about
  // something else, such as a missing version, and gets none.
  const explainMissingPackage = <T>(name: PackageName, answer: BellResult<T>): BellResult<T> =>
  {
    const isMissing = !answer.success
      && answer.error.code === 'not-found'
      && getPackageScope(name) !== null
      && !params.learned.visibilities.has(name);

    return isMissing
      ? { success: false, error: addPrivatePackageHint(answer.error, params.loginCall) }
      : answer;
  };

  const askEverybody = async <T>(name: PackageName, ask: () => Promise<BellResult<T>>): Promise<BellResult<T>> =>
  {
    const answer = await ask();

    if (answer.success)
    {
      params.learned.visibilities.set(name, 'public');
    }

    return explainMissingPackage(name, answer);
  };

  // The document leaves the client without a signature, so no output and no file holds one.
  const loadPrivateDocument = async (name: PackageName): Promise<BellResult<PackageDocument>> =>
  {
    const answer = await params.members.getPackageDocument({ name: name });

    if (!answer.success)
    {
      return answer;
    }

    params.learned.visibilities.set(name, 'private');

    return { success: true, value: removeProgramSignatures(answer.value) };
  };

  const readDocument = async (name: PackageName): Promise<BellResult<PackageDocument>> =>
  {
    const isReadable = await isScopeReadable(name, loadMemberScopes);

    if (!isReadable.success)
    {
      return isReadable;
    }

    if (!isReadable.value)
    {
      return askEverybody(name, () => params.everybody.packages.getPackageDocument({ name: name }));
    }

    const { visibility, result } = await loadMembersFirst({
      loadForMembers: () => loadPrivateDocument(name),
      loadForEverybody: () => params.everybody.packages.getPackageDocument({ name: name }),
      isOfScope: (document) => document.owner === getPackageScope(name),
    });

    if (visibility === 'public')
    {
      params.learned.visibilities.set(name, 'public');
    }

    return explainMissingPackage(name, result);
  };

  // Reads anew at each call; a call that has to know where the package lives takes the one that runs.
  const loadDocument = (name: PackageName): Promise<BellResult<PackageDocument>> =>
  {
    const loading = readDocument(name).finally(() =>
    {
      if (pendingDocuments.get(name) === loading)
      {
        pendingDocuments.delete(name);
      }
    });

    pendingDocuments.set(name, loading);

    return loading;
  };

  // A name of a scope the run does not read counts as public, since the run knows no other route for it.
  const settleVisibility = async (name: PackageName): Promise<BellResult<PackageVisibility>> =>
  {
    const known = params.learned.visibilities.get(name);

    if (known !== undefined)
    {
      return { success: true, value: known };
    }

    const isReadable = await isScopeReadable(name, loadMemberScopes);

    if (!isReadable.success)
    {
      return isReadable;
    }

    if (!isReadable.value)
    {
      return { success: true, value: 'public' };
    }

    const document = await (pendingDocuments.get(name) ?? loadDocument(name));

    if (!document.success)
    {
      return document;
    }

    return { success: true, value: params.learned.visibilities.get(name) === 'public' ? 'public' : 'private' };
  };

  const dispatchCall = async <T>(call: {
    name: PackageName;
    askEverybody: () => Promise<BellResult<T>>;
    askMembers: () => Promise<BellResult<T>>;
  }): Promise<BellResult<T>> =>
  {
    const visibility = await settleVisibility(call.name);

    if (!visibility.success)
    {
      return visibility;
    }

    switch (visibility.value)
    {
      case 'public':
        return call.askEverybody();
      case 'private':
        return call.askMembers();
    }
  };

  // The routes come from the contract, so one it gains later is refused for a private package until the members have its
  // twin.
  const buildPackageCalls = (groupName: PackageGroupName): Record<string, PackageCall> =>
  {
    // Each entry with this path is a call by the name of a package, which the types of the two clients name one by one.
    const everybodyCalls = params.everybody[groupName] as Record<string, PackageCall>;
    const entries: RouteGroup = routeGroups[groupName];
    const packageCalls = Object.entries(everybodyCalls).filter(([callName]) =>
    {
      return entries[callName]?.path.startsWith(PACKAGE_ROUTE_PATH);
    });

    return Object.fromEntries(packageCalls.map(([callName, askEverybodyRoute]) =>
    {
      // A twin bears the name of its public route. The compiler knows no single name here, so one stands for them all.
      const askMemberRoute: PackageCall | null = Object.hasOwn(params.members, callName)
        ? params.members[callName as 'getPackageDocument']
        : null;
      const call: PackageCall = (request) =>
      {
        const name = packageNameSchema.parse(request.name);

        return dispatchCall({
          name: name,
          askEverybody: async () => explainMissingPackage(name, await askEverybodyRoute(request)),
          askMembers: async () =>
          {
            return askMemberRoute === null
              ? { success: false, error: buildNoTwinError(name) }
              : askMemberRoute(request);
          },
        });
      };

      return [callName, call];
    }));
  };

  // The spread widens the calls to PackageCall; each leads to the call of the same name, whose type the client declares.
  const packageGroups = Object.fromEntries(packageGroupNames.map((groupName) =>
  {
    return [groupName, { ...params.everybody[groupName], ...buildPackageCalls(groupName) }];
  })) as Pick<RegistryClient, PackageGroupName>;

  const fetchPrivateTarball = (name: PackageName, version: Version): Promise<BellResult<Response>> =>
  {
    return downloadSignedFile({
      loadAddress: async () =>
      {
        const tarball = await params.members.getVersionTarball({ name: name, version: version });

        return tarball.success ? { success: true, value: tarball.value.url } : tarball;
      },
      download: (signedUrl) =>
      {
        return fetchSignedTarball({
          fetch: new URL(signedUrl).origin === params.registryUrl ? params.fetch : repeatingFetch,
          signedUrl: signedUrl,
          packageText: formatPackageVersionDisplayName(name, version),
        });
      },
    });
  };

  const loadSignedProgramPath = async (file: ProgramFile): Promise<BellResult<string>> =>
  {
    const document = await params.members.getPackageDocument({ name: file.name });

    if (!document.success)
    {
      return document;
    }

    const signedPath = findSignedPath(document.value, file.program);

    return signedPath === null
      ? {
        success: false,
        error: {
          code: 'program-unavailable',
          message: `The registry no longer lists the ${file.text}.`,
          fix: 'Run the command again, which reads anew what the registry lists.',
        },
      }
      : { success: true, value: signedPath };
  };

  const fetchPrivateProgram = (file: ProgramFile): Promise<BellResult<Response>> =>
  {
    return downloadSignedFile({
      loadAddress: () => loadSignedProgramPath(file),
      download: (signedPath) =>
      {
        return params.everybody.fetchProgram({ ...file, program: { ...file.program, path: signedPath } });
      },
    });
  };

  const hasPrivateName = async (text: string): Promise<BellResult<boolean>> =>
  {
    for (const name of listSearchedNames(text))
    {
      const visibility = await settleVisibility(name);

      if (visibility.success && visibility.value === 'private')
      {
        return { success: true, value: true };
      }

      // A name nobody published is no private one.
      if (!visibility.success && visibility.error.code !== 'not-found')
      {
        return visibility;
      }
    }

    return { success: true, value: false };
  };

  const searchPublicly = async <TPage>(search: PublicSearch<TPage>): Promise<BellResult<TPage>> =>
  {
    const isPrivate = await hasPrivateName(search.text);

    if (!isPrivate.success)
    {
      return isPrivate;
    }

    return isPrivate.value ? { success: true, value: search.emptyPage } : search.askEverybody();
  };

  return {
    ...params.everybody,
    ...packageGroups,
    searchPublicly: searchPublicly,
    packages: {
      ...packageGroups.packages,
      getPackageDocument: (request) => loadDocument(packageNameSchema.parse(request.name)),
    },
    search: {
      ...params.everybody.search,
      findPackages: (request) =>
      {
        return searchPublicly({
          text: request.query,
          emptyPage: { packages: [], nextCursor: null, similarPackages: [] },
          askEverybody: () => params.everybody.search.findPackages(request),
        });
      },
      findFunctions: (request) =>
      {
        return searchPublicly({
          text: [request.query, request.takes, request.returns].join(' '),
          emptyPage: { functions: [], isPartial: false, nextCursor: null },
          askEverybody: () => params.everybody.search.findFunctions(request),
        });
      },
    },
    members: {
      ...params.members,
      listMemberScopes: loadMemberScopes,
      getPackageDocument: (request) => loadPrivateDocument(packageNameSchema.parse(request.name)),
    },
    fetchTarball: (tarball) =>
    {
      return dispatchCall({
        name: tarball.name,
        askEverybody: () => askEverybody(tarball.name, () => params.everybody.fetchTarball(tarball)),
        askMembers: () => fetchPrivateTarball(tarball.name, tarball.version),
      });
    },
    fetchProgram: (file) =>
    {
      return dispatchCall({
        name: file.name,
        // The path of a program says nothing about where its package lives, so the run learns nothing from the answer.
        askEverybody: async () => explainMissingPackage(file.name, await params.everybody.fetchProgram(file)),
        askMembers: () => fetchPrivateProgram(file),
      });
    },
  };
};
