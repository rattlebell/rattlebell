import type { BellResult } from '@rattlebell/contract/errors';
import type { ToolchainList } from '@rattlebell/contract/listed-toolchains';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { PackageSearchText } from '@rattlebell/contract/package-search';
import type { PackageListing } from '@rattlebell/contract/routes/packages';
import type { PackageSearchResult } from '@rattlebell/contract/routes/search';

import type { LookupAnswer, PackageLookup } from '../core/lookup-plan.ts';

import { forbidRedirects } from '@rattlebell/contract/bound-fetch';
import { createRegistryClient } from '@rattlebell/contract/client';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { findPinnedToolchain } from '@rattlebell/contract/listed-toolchains';
import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';

const ANSWER_AGE_MS = 5 * 60 * 1000;
export const FAILURE_AGE_MS = 30 * 1000;

export type RegistryLookups = {
  lookUpEntry: (lookup: PackageLookup) => Promise<LookupAnswer>;
  // null where the registry gives no answer or is not asked.
  searchNames: (text: PackageSearchText) => Promise<PackageListing[] | null>;
};

type CachedAnswer<TValue> = {
  answer: Promise<BellResult<TValue>>;
  // Unix time in milliseconds; null while the request runs.
  standsUntil: number | null;
};

type AnswerParams = {
  readClock: () => Date;
  writeLogLine: (line: string) => void;
};

// Answers by the key: a cached answer while it stands, else what load brings.
const createCachedLoad = <TKey, TValue>(
  params: AnswerParams,
  load: (key: TKey) => Promise<BellResult<TValue>>,
): (key: TKey) => Promise<BellResult<TValue>> =>
{
  const cachedAnswers = new Map<TKey, CachedAnswer<TValue>>();

  const removeOldAnswers = (now: number): void =>
  {
    for (const [key, cached] of cachedAnswers)
    {
      if (cached.standsUntil !== null && cached.standsUntil <= now)
      {
        cachedAnswers.delete(key);
      }
    }
  };

  const startAnswer = (key: TKey): CachedAnswer<TValue> =>
  {
    const cached: CachedAnswer<TValue> = {
      answer: load(key).then((result) =>
      {
        cached.standsUntil = params.readClock().getTime() + (result.success ? ANSWER_AGE_MS : FAILURE_AGE_MS);

        if (!result.success)
        {
          params.writeLogLine(toOneLine(`${result.error.code}: ${result.error.message}`));
        }

        return result;
      }),
      standsUntil: null,
    };

    return cached;
  };

  return (key) =>
  {
    removeOldAnswers(params.readClock().getTime());

    return getOrBuildValue(cachedAnswers, key, () => startAnswer(key)).answer;
  };
};

export const createRegistryLookups = (params: {
  // null for an address that is no registry, which is asked nothing.
  registryOrigin: string | null;
  isLookupEnabled: boolean;
  fetch: typeof fetch;
  readClock: () => Date;
  writeLogLine: (line: string) => void;
}): RegistryLookups =>
{
  if (params.registryOrigin === null)
  {
    return {
      lookUpEntry: () => Promise.resolve({ kind: 'no-registry' }),
      searchNames: () => Promise.resolve(null),
    };
  }

  if (!params.isLookupEnabled)
  {
    return {
      lookUpEntry: () => Promise.resolve({ kind: 'lookups-off' }),
      searchNames: () => Promise.resolve(null),
    };
  }

  const client = createRegistryClient({
    baseUrl: params.registryOrigin,
    // A redirect would carry the name of a package to another host.
    fetch: forbidRedirects(params.fetch),
    token: null,
  });
  const loadDocument = createCachedLoad<PackageName, PackageDocument>(params, (name) =>
  {
    return client.packages.getPackageDocument({ name: name });
  });
  // The registry has one list, so null is its one key.
  const loadToolchainList = createCachedLoad<null, ToolchainList>(params, () => client.toolchains.getToolchainList({}));
  const loadSearchResult = createCachedLoad<PackageSearchText, PackageSearchResult>(params, (text) =>
  {
    return client.search.findPackages({ query: text });
  });

  return {
    lookUpEntry: async (lookup) =>
    {
      const pin = lookup.rules.pin;
      const [document, toolchainList] = await Promise.all([
        loadDocument(lookup.name),
        pin === null ? null : loadToolchainList(null),
      ]);

      if (!document.success)
      {
        return { kind: 'registry-failed', error: document.error };
      }

      if (pin === null || toolchainList === null)
      {
        return { kind: 'found', document: document.value, compiler: null };
      }

      if (!toolchainList.success)
      {
        return { kind: 'registry-failed', error: toolchainList.error };
      }

      const toolchain = findPinnedToolchain(toolchainList.value.toolchains, pin);

      if (toolchain === null)
      {
        return { kind: 'compiler-not-listed', pin: pin };
      }

      return { kind: 'found', document: document.value, compiler: toolchain.compiler };
    },
    searchNames: async (text) =>
    {
      const result = await loadSearchResult(text);

      return result.success ? result.value.packages : null;
    },
  };
};
