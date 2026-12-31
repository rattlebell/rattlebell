import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';
import type { Keyword } from '@rattlebell/contract/keywords';
import type { PackageSearchText } from '@rattlebell/contract/package-search';
import type { MemberPackageListing } from '@rattlebell/contract/routes/members';
import type { DatedPackageListing, PackageListing } from '@rattlebell/contract/routes/packages';
import type { PackageRanking } from '@rattlebell/contract/routes/search';

import { loadEveryCursorPage } from '@rattlebell/contract/client';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { keywordRuleText, toKeyword } from '@rattlebell/contract/keywords';
import { PACKAGE_SEARCH_TEXT_MAX_LENGTH, PACKAGE_SEARCH_WORD_MAX_COUNT } from '@rattlebell/contract/limits';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import {
  isMatchingSearch,
  packageRankingChoices,
  packageSearchTextSchema,
  toPackageSearchText,
} from '@rattlebell/contract/package-search';
import { searchRoutes } from '@rattlebell/contract/routes/search';
import { formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { Command } from '../command.ts';
import type { Block, RichText } from '../output/blocks.ts';

import { formatNumber } from '../lib/format-number.ts';
import { formatPackageScore } from '../lib/format-package-score.ts';
import { buildAside, buildNote } from '../output/blocks.ts';

type RegistryListing = PackageListing | DatedPackageListing;

// --json prints each listing whole, so a new field of the contract enters the output of bell search unless it is left
// out here. The downloads with those of CI are for the website alone.
type SearchListing = Omit<PackageListing, 'totalWeeklyDownloads'> | Omit<DatedPackageListing, 'totalWeeklyDownloads'>;

export type SearchResult = {
  // The words as the registry searched them, in the form of toPackageSearchText; empty when the search took none.
  query: string;
  // The keyword the registry matched, in its normal form; null when the search took none.
  keyword: Keyword | null;
  // Only for --sort. Ranked listings also give the time of first publication.
  ranking?: PackageRanking;
  // Every match among the private packages of the scopes the run reads, by name; empty for a ranking, which is public.
  privatePackages: MemberPackageListing[];
  // Public packages alone, here and in similarPackages: the closest matches, the requested ranking, or every package by name.
  packages: SearchListing[];
  // Whether more packages match than packages holds.
  hasMorePackages: boolean;
  // Packages whose names resemble the words; empty unless hardly any package matched.
  similarPackages: SearchListing[];
};

type SearchPage = {
  packages: RegistryListing[];
  nextCursor: string | null;
  similarPackages?: PackageListing[];
};

const listPackages = async (registry: RegistryClient, params: {
  keyword: Keyword | null;
  query: string;
  ranking: PackageRanking | null;
  all: boolean;
}): Promise<BellResult<SearchPage>> =>
{
  const { query, keyword, ranking } = params;
  const loadPage = (cursor: string | null): Promise<BellResult<SearchPage>> =>
  {
    if (ranking !== null)
    {
      return registry.search.rankPackages({ ranking: ranking, keyword: keyword, cursor: cursor });
    }

    return query === ''
      ? registry.packages.searchPackages({ query: '', keyword: keyword, cursor: cursor })
      : registry.search.findPackages({ query: query, keyword: keyword, cursor: cursor });
  };

  // The list by name has opaque cursors and always runs to the end. Searches and rankings have bounded offsets.
  const byName = query === '' && ranking === null;

  if (!params.all && !byName)
  {
    return loadPage(null);
  }

  const route = ranking === null ? searchRoutes.findPackages : searchRoutes.rankPackages;
  const similarPackages: PackageListing[] = [];
  const packages = await loadEveryCursorPage({
    loadPage: async (cursor) =>
    {
      const page = await loadPage(cursor);

      if (!page.success || byName)
      {
        return page;
      }

      const next = route.request.shape.cursor.safeParse(page.value.nextCursor);

      if (!next.success || (next.data !== null && next.data <= Number(cursor)))
      {
        return {
          success: false,
          error: {
            code: 'internal',
            message: 'The registry gave no usable cursor for the next page of the search.',
            fix: ranking === null
              ? 'Narrow the search with another word or run it without --all.'
              : 'Run the ranking again without --all.',
          },
        };
      }

      if (cursor === null && page.value.similarPackages !== undefined)
      {
        similarPackages.push(...page.value.similarPackages);
      }

      return page;
    },
    pickItems: (page) => page.packages,
  });

  if (!packages.success)
  {
    return packages;
  }

  return { success: true, value: { packages: packages.value, nextCursor: null, similarPackages: similarPackages } };
};

// The registry searches no private package, so bell loads all the caller may read and matches them itself.
const listPrivatePackages = async (registry: RegistryClient, params: {
  // null takes every package.
  query: PackageSearchText | null;
  keyword: Keyword | null;
}): Promise<BellResult<MemberPackageListing[]>> =>
{
  const { query, keyword } = params;
  const readable = await registry.members.listMemberScopes({});

  if (!readable.success)
  {
    return readable;
  }

  if (readable.value.scopes.length === 0)
  {
    return { success: true, value: [] };
  }

  return await loadEveryCursorPage({
    loadPage: (cursor) => registry.members.listMemberPackages({ cursor: cursor }),
    pickItems: (page) =>
    {
      return page.packages.filter((listing) =>
      {
        return (query === null || isMatchingSearch(listing, query))
          && (keyword === null || listing.keywords.includes(keyword));
      });
    },
  });
};

const toSearchListing = (listing: RegistryListing): SearchListing =>
{
  const searchListing: SearchListing & Partial<RegistryListing> = { ...listing };

  delete searchListing.totalWeeklyDownloads;

  return searchListing;
};

const formatNoMatchText = (result: SearchResult): string =>
{
  // The private matches stand above this text.
  const kindText = result.privatePackages.length === 0 ? '' : 'public ';

  if (result.keyword === null)
  {
    return result.query === ''
      ? `The registry has no ${kindText}packages`
      : `No ${kindText}package matches "${result.query}"`;
  }

  if (result.query === '')
  {
    return `No ${kindText}package has the keyword "${result.keyword}"`;
  }

  return `No ${kindText}package with the keyword "${result.keyword}" matches "${result.query}"`;
};

// A private listing holds neither downloads nor stars, and only a ranked one the time of first publication.
type ShownListing =
  & MemberPackageListing
  & Partial<Pick<DatedPackageListing, 'weeklyDownloads' | 'starCount' | 'firstPublishedAt'>>;

const buildVersionCell = (listing: ShownListing): RichText =>
{
  if (listing.latestVersion === null)
  {
    return buildAside('no version to add');
  }

  if (listing.latestVersionCheckState !== 'refused')
  {
    return listing.latestVersion;
  }

  // bell add takes such a version only with --allow-failed-proof.
  return [
    { role: 'content', text: `${listing.latestVersion} ` },
    { role: 'broken', text: `(${formatVersionRefusal({ kind: 'not-accepted', state: 'refused' })})` },
  ];
};

const hasScore = (listing: ShownListing): boolean =>
{
  return listing.scoreTenths !== null || listing.score !== null;
};

const formatFigure = (figure: number | null | undefined): string =>
{
  return typeof figure === 'number' ? formatNumber(figure) : '-';
};

const buildPackageTable = (listings: ShownListing[], ranking?: PackageRanking): Block =>
{
  const scores = ranking === 'score' || listings.some(hasScore);
  const stars = ranking === 'stars' || listings.some((listing) => typeof listing.starCount === 'number');
  const newest = ranking === 'newest';
  const downloads = ranking === 'weekly-downloads';

  return {
    kind: 'table',
    header: scores || stars || newest || downloads
      ? [
        'Package',
        'Version',
        ...newest ? ['First published'] : [],
        ...downloads ? ['Downloads (7d)'] : [],
        ...scores ? ['Score'] : [],
        ...stars ? ['Stars'] : [],
        'Description',
      ]
      : null,
    rows: listings.map((listing) =>
    {
      return [
        formatPackageDisplayName(listing.name),
        buildVersionCell(listing),
        ...newest ? [listing.firstPublishedAt?.slice(0, 10) ?? '-'] : [],
        ...downloads ? [formatFigure(listing.weeklyDownloads)] : [],
        ...scores ? [formatPackageScore(listing) ?? '-'] : [],
        ...stars ? [formatFigure(listing.starCount)] : [],
        listing.description,
      ];
    }),
  };
};

export const searchCommand: Command<'search', SearchResult> = {
  run: async (input, context) =>
  {
    const keyword = input.options.keyword === null ? null : toKeyword(input.options.keyword);

    if (input.options.keyword !== null && keyword === null)
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `"${input.options.keyword}" is not a keyword the registry can search for.`,
          fix: `Run \`${commandCatalogue.search.usage}\` with a keyword of ${keywordRuleText}, such as http or c++.`,
        },
      };
    }

    const text = input.positionals.join(' ');
    const query = toPackageSearchText(text);
    const ranking = searchRoutes.rankPackages.request.shape.ranking.nullable().safeParse(input.options.sort);

    if (!ranking.success)
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `The registry cannot rank packages by "${input.options.sort}".`,
          fix: `Write one of ${packageRankingChoices} after --sort.`,
        },
      };
    }

    if (ranking.data !== null && query !== '')
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: 'A search with words always gives the closest matches first.',
          fix: 'Leave out --sort to search by word, or use --keyword to limit a ranking to one keyword.',
        },
      };
    }

    // The query rather than the text, so the blanks typed between the words count for no limit.
    const searchText = query === '' ? null : packageSearchTextSchema.safeParse(query);

    if (searchText?.success === false)
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `The registry cannot search for "${text}", because it holds too many words or characters.`,
          fix:
            `Run \`${commandCatalogue.search.usage}\` with at most ${PACKAGE_SEARCH_WORD_MAX_COUNT} words of at most ${PACKAGE_SEARCH_TEXT_MAX_LENGTH} characters together.`,
        },
      };
    }

    const noPrivatePackages: BellResult<MemberPackageListing[]> = { success: true, value: [] };
    const [found, privatePackages] = await Promise.all([
      listPackages(context.registry, {
        query: query,
        keyword: keyword,
        ranking: ranking.data,
        all: input.options.all,
      }),
      ranking.data === null
        ? listPrivatePackages(context.registry, { query: searchText?.data ?? null, keyword: keyword })
        : noPrivatePackages,
    ]);

    if (!found.success)
    {
      return found;
    }

    if (!privatePackages.success)
    {
      return privatePackages;
    }

    return {
      success: true,
      value: {
        query: query,
        keyword: keyword,
        ...ranking.data === null ? {} : { ranking: ranking.data },
        privatePackages: privatePackages.value,
        packages: found.value.packages.map(toSearchListing),
        hasMorePackages: found.value.nextCursor !== null,
        similarPackages: (found.value.similarPackages ?? []).map(toSearchListing),
      },
    };
  },
  blocks: (result) =>
  {
    const blocks: Block[] = [];

    if (result.privatePackages.length > 0)
    {
      blocks.push({ kind: 'section', title: 'Private packages', body: [buildPackageTable(result.privatePackages)] });
    }

    blocks.push(
      result.packages.length === 0
        ? buildNote(formatNoMatchText(result))
        : buildPackageTable(result.packages, result.ranking),
    );

    if (result.hasMorePackages)
    {
      blocks.push(
        buildNote(buildAside(
          result.ranking === undefined
            ? 'More packages match. Add --all to see the rest or another word to narrow the search.'
            : 'More packages follow. Add --all to see the rest.',
        )),
      );
    }

    if (result.similarPackages.length > 0)
    {
      blocks.push({ kind: 'section', title: 'Similar names', body: [buildPackageTable(result.similarPackages)] });
    }

    if (
      [...result.privatePackages, ...result.packages, ...result.similarPackages].some((listing) =>
      {
        return hasScore(listing) && listing.latestVersionCheckState !== 'accepted';
      })
    )
    {
      blocks.push(
        buildNote(buildAside('Scores are for the newest accepted version, which may be older than the one shown.')),
      );
    }

    return blocks;
  },
};
