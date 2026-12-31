import type { ServedProgram } from '@rattlebell/contract/checks';
import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { RouteGroup } from '@rattlebell/contract/routes/entry';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';
import type { Version } from '@rattlebell/contract/versions';

import { fetchServedFile } from '@rattlebell/contract/client';
import { toFunctionSearchWords } from '@rattlebell/contract/function-search';
import { downloadSignedFile, loadMembersFirst } from '@rattlebell/contract/member-reading';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  getPackageScope,
  packageNameSchema,
} from '@rattlebell/contract/names';
import { toPackageSearchWords } from '@rattlebell/contract/package-search';
import { routeGroups } from '@rattlebell/contract/routes/groups';

import type { MemberScopes } from './member-scopes.ts';
import type { ReadingToken } from './reading-token.ts';

import { decideMemberScopes, noMemberScopes } from './member-scopes.ts';
import { addPrivatePackageHint } from './missing-package.ts';
import { findSignedPath, listServedPrograms, removeProgramSignatures } from './signed-programs.ts';

// What the clients of one run share.
export type LearnedPackages = {
  // null until the registry answered. A failure is not kept, since another client may get an answer.
  memberScopes: MemberScopes | null;
  visibilities: Map<PackageName, PackageVisibility>;
  // The private package of each program, by the path without its signature.
  programPackages: Map<string, PackageName>;
};

type ReadingClientParams = {
  registryUrl: string;
  // Downloads what a signed URL names, without a token.
  fetch: typeof fetch;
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
      `${packageText} is a private package. A private package has no advisories, no stars, and no count of downloads, so bell sent nothing.`,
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
// to those of everybody. No name of a private package reaches a route of everybody.
export const createReadingClient = (params: ReadingClientParams): RegistryClient =>
{
  const { everybody, members, learned } = params;
  const pendingDocuments = new Map<PackageName, Promise<BellResult<PackageDocument>>>();
  let pendingMemberScopes: Promise<BellResult<MemberScopes>> | null = null;

  const askMemberScopes = async (origin: ReadingToken['origin']): Promise<BellResult<MemberScopes>> =>
  {
    const answer = await members.listMemberScopes({});

    // Another client of the run may have got its answer meanwhile, and told of it.
    if (learned.memberScopes !== null)
    {
      return { success: true, value: learned.memberScopes };
    }

    const { result, notice } = decideMemberScopes({
      answer: answer,
      origin: origin,
      registryUrl: params.registryUrl,
    });

    if (result.success)
    {
      learned.memberScopes = result.value;
    }

    if (notice !== null)
    {
      params.reportNotice(notice);
    }

    return result;
  };

  const loadMemberScopes = async (): Promise<BellResult<MemberScopes>> =>
  {
    if (learned.memberScopes !== null)
    {
      return { success: true, value: learned.memberScopes };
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

  const loadReadability = async (name: PackageName): Promise<BellResult<boolean>> =>
  {
    const scope = getPackageScope(name);

    if (scope === null)
    {
      return { success: true, value: false };
    }

    const memberScopes = await loadMemberScopes();

    return memberScopes.success
      ? { success: true, value: memberScopes.value.scopes.some((entry) => entry.scope === scope) }
      : memberScopes;
  };

  // Of a package the run read nothing of yet. Where it lives says more than the hint does.
  const explainMissingPackage = <T>(name: PackageName, answer: BellResult<T>): BellResult<T> =>
  {
    const isMissing = !answer.success
      && answer.error.code === 'not-found'
      && getPackageScope(name) !== null
      && !learned.visibilities.has(name);

    return isMissing ? { success: false, error: addPrivatePackageHint(answer.error) } : answer;
  };

  const askEverybody = async <T>(name: PackageName, ask: () => Promise<BellResult<T>>): Promise<BellResult<T>> =>
  {
    const answer = await ask();

    if (answer.success)
    {
      learned.visibilities.set(name, 'public');
    }

    return explainMissingPackage(name, answer);
  };

  // The document leaves the client without a signature, so no output and no file holds one.
  const loadPrivateDocument = async (name: PackageName): Promise<BellResult<PackageDocument>> =>
  {
    const answer = await members.getPackageDocument({ name: name });

    if (!answer.success)
    {
      return answer;
    }

    const document = removeProgramSignatures(answer.value);

    learned.visibilities.set(name, 'private');

    for (const program of listServedPrograms(document))
    {
      learned.programPackages.set(program.path, name);
    }

    return { success: true, value: document };
  };

  const readDocument = async (name: PackageName): Promise<BellResult<PackageDocument>> =>
  {
    const isReadable = await loadReadability(name);

    if (!isReadable.success)
    {
      return isReadable;
    }

    if (!isReadable.value)
    {
      return askEverybody(name, () => everybody.packages.getPackageDocument({ name: name }));
    }

    const { visibility, result } = await loadMembersFirst({
      loadForMembers: () => loadPrivateDocument(name),
      loadForEverybody: () => everybody.packages.getPackageDocument({ name: name }),
      isOfScope: (document) => document.owner === getPackageScope(name),
    });

    if (visibility === 'public')
    {
      learned.visibilities.set(name, 'public');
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
    const known = learned.visibilities.get(name);

    if (known !== undefined)
    {
      return { success: true, value: known };
    }

    const isReadable = await loadReadability(name);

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

    return { success: true, value: learned.visibilities.get(name) === 'public' ? 'public' : 'private' };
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
    const everybodyCalls = everybody[groupName] as Record<string, PackageCall>;
    const entries: RouteGroup = routeGroups[groupName];
    const packageCalls = Object.entries(everybodyCalls).filter(([callName]) =>
    {
      return entries[callName]?.path.startsWith(PACKAGE_ROUTE_PATH);
    });

    return Object.fromEntries(packageCalls.map(([callName, askEverybodyRoute]) =>
    {
      // A twin bears the name of its public route. The compiler knows no single name here, so one stands for them all.
      const askMemberRoute: PackageCall | null = Object.hasOwn(members, callName)
        ? members[callName as 'getPackageDocument']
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
    return [groupName, { ...everybody[groupName], ...buildPackageCalls(groupName) }];
  })) as Pick<RegistryClient, PackageGroupName>;

  const fetchPrivateTarball = (name: PackageName, version: Version): Promise<BellResult<Response>> =>
  {
    return downloadSignedFile({
      loadAddress: async () =>
      {
        const tarball = await members.getVersionTarball({ name: name, version: version });

        return tarball.success ? { success: true, value: tarball.value.url } : tarball;
      },
      download: (signedUrl) =>
      {
        return fetchSignedTarball({
          fetch: params.fetch,
          signedUrl: signedUrl,
          packageText: formatPackageVersionDisplayName(name, version),
        });
      },
    });
  };

  const loadSignedProgramPath = async (
    name: PackageName,
    file: { program: ServedProgram; text: string; },
  ): Promise<BellResult<string>> =>
  {
    const document = await members.getPackageDocument({ name: name });

    if (!document.success)
    {
      return document;
    }

    const signedPath = findSignedPath(document.value, file.program.path);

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

  // Whether a word of the search is the name of a private package.
  const findPrivateSearchWord = async (words: string[]): Promise<BellResult<boolean>> =>
  {
    for (const word of words)
    {
      const name = packageNameSchema.safeParse(word);

      if (!name.success)
      {
        continue;
      }

      const visibility = await settleVisibility(name.data);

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

  return {
    ...everybody,
    ...packageGroups,
    packages: {
      ...packageGroups.packages,
      getPackageDocument: (request) => loadDocument(packageNameSchema.parse(request.name)),
    },
    search: {
      ...everybody.search,
      findPackages: async (request) =>
      {
        const isPrivate = await findPrivateSearchWord(toPackageSearchWords(request.query));

        if (!isPrivate.success)
        {
          return isPrivate;
        }

        return isPrivate.value
          ? { success: true, value: { packages: [], nextCursor: null, similarPackages: [] } }
          : everybody.search.findPackages(request);
      },
      findFunctions: async (request) =>
      {
        const askedText = [request.query, request.takes, request.returns].join(' ');
        const isPrivate = await findPrivateSearchWord(toFunctionSearchWords(askedText));

        if (!isPrivate.success)
        {
          return isPrivate;
        }

        return isPrivate.value
          ? { success: true, value: { functions: [], isPartial: false, nextCursor: null } }
          : everybody.search.findFunctions(request);
      },
    },
    members: {
      ...members,
      listMemberScopes: loadMemberScopes,
      getPackageDocument: (request) => loadPrivateDocument(packageNameSchema.parse(request.name)),
    },
    fetchTarball: (tarball) =>
    {
      return dispatchCall({
        name: tarball.name,
        askEverybody: () => askEverybody(tarball.name, () => everybody.fetchTarball(tarball)),
        askMembers: () => fetchPrivateTarball(tarball.name, tarball.version),
      });
    },
    fetchProgram: (file) =>
    {
      const name = learned.programPackages.get(file.program.path);

      if (name === undefined)
      {
        return everybody.fetchProgram(file);
      }

      return downloadSignedFile({
        loadAddress: () => loadSignedProgramPath(name, file),
        download: (signedPath) =>
        {
          return everybody.fetchProgram({ ...file, program: { ...file.program, path: signedPath } });
        },
      });
    },
  };
};
