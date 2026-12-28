import type { BellResult } from '@rattlebell/contract/errors';
import type { ToolchainList } from '@rattlebell/contract/listed-toolchains';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { PackageSearchText } from '@rattlebell/contract/package-search';
import type { PackageListing } from '@rattlebell/contract/routes/packages';
import type { PackageSearchResult } from '@rattlebell/contract/routes/search';

import type { EntryLookup, PackageLookup } from '../core/lookup-plan.ts';

import { createRegistryClient } from '@rattlebell/contract/client';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { findPinnedToolchain } from '@rattlebell/contract/listed-toolchains';

const ANSWER_AGE_MS = 5 * 60 * 1000;
export const FAILURE_AGE_MS = 30 * 1000;

export type RegistryLookups = {
  lookUpEntry: (lookup: PackageLookup) => Promise<EntryLookup>;
  // null where the registry gives no answer or is not asked.
  searchNames: (text: PackageSearchText) => Promise<PackageListing[] | null>;
};

type HeldAnswer<TValue> = {
  answer: Promise<BellResult<TValue>>;
  // Unix time in milliseconds; null while the request runs.
  standsUntil: number | null;
};

type AnswerParams = {
  readClock: () => Date;
  writeLogLine: (line: string) => void;
};

// Answers one question by its key: a held answer while it stands, else what loadAnswer brings.
type AskOnce<TValue> = (key: string, loadAnswer: () => Promise<BellResult<TValue>>) => Promise<BellResult<TValue>>;

const createHeldAnswers = <TValue>(params: AnswerParams): AskOnce<TValue> =>
{
  const heldAnswers = new Map<string, HeldAnswer<TValue>>();

  const removeOldAnswers = (now: number): void =>
  {
    for (const [key, held] of heldAnswers)
    {
      if (held.standsUntil !== null && held.standsUntil <= now)
      {
        heldAnswers.delete(key);
      }
    }
  };

  return (key, loadAnswer) =>
  {
    removeOldAnswers(params.readClock().getTime());

    const standing = heldAnswers.get(key);

    if (standing !== undefined)
    {
      return standing.answer;
    }

    const held: HeldAnswer<TValue> = {
      answer: loadAnswer().then((result) =>
      {
        held.standsUntil = params.readClock().getTime() + (result.success ? ANSWER_AGE_MS : FAILURE_AGE_MS);

        if (!result.success)
        {
          params.writeLogLine(toOneLine(`${result.error.code}: ${result.error.message}`));
        }

        return result;
      }),
      standsUntil: null,
    };

    heldAnswers.set(key, held);

    return held.answer;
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
  if (params.registryOrigin === null || !params.isLookupEnabled)
  {
    return {
      lookUpEntry: () => Promise.resolve({ kind: 'lookups-off' }),
      searchNames: () => Promise.resolve(null),
    };
  }

  const client = createRegistryClient({
    baseUrl: params.registryOrigin,
    // A redirect would carry the name of a package to another host.
    fetch: (input, init) => params.fetch(input, { ...init, redirect: 'error' }),
    token: null,
  });
  const askDocument = createHeldAnswers<PackageDocument>(params);
  const askToolchainList = createHeldAnswers<ToolchainList>(params);
  const askSearch = createHeldAnswers<PackageSearchResult>(params);

  return {
    lookUpEntry: async (lookup) =>
    {
      const pin = lookup.rules.pin;
      const [document, toolchainList] = await Promise.all([
        askDocument(lookup.name, () => client.packages.getPackageDocument({ name: lookup.name })),
        pin === null ? null : askToolchainList('', () => client.toolchains.getToolchainList({})),
      ]);

      if (!document.success)
      {
        return { kind: 'registry-failed', error: document.error };
      }

      if (pin === null || toolchainList === null)
      {
        return { kind: 'answered', document: document.value, compiler: null };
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

      return { kind: 'answered', document: document.value, compiler: toolchain.compiler };
    },
    searchNames: async (text) =>
    {
      const result = await askSearch(text, () => client.search.findPackages({ query: text }));

      return result.success ? result.value.packages : null;
    },
  };
};
