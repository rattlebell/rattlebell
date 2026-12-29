import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';
import type { Keyword } from '@rattlebell/contract/keywords';
import type { PackageListing } from '@rattlebell/contract/routes/packages';
import type { PackageSearchResult } from '@rattlebell/contract/routes/search';

import { loadEveryCursorPage } from '@rattlebell/contract/client';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { keywordRuleText, toKeyword } from '@rattlebell/contract/keywords';
import { PACKAGE_SEARCH_TEXT_MAX_LENGTH, PACKAGE_SEARCH_WORD_MAX_COUNT } from '@rattlebell/contract/limits';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { packageSearchTextSchema, toPackageSearchText } from '@rattlebell/contract/package-search';
import { searchRoutes } from '@rattlebell/contract/routes/search';
import { formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { Command } from '../command.ts';
import type { Block, RichText } from '../output/blocks.ts';

import { formatNumber } from '../lib/format-number.ts';
import { formatPackageScore } from '../lib/format-package-score.ts';
import { buildAside, buildNote } from '../output/blocks.ts';

export type SearchResult = {
  // The words as the registry searched them, in the form of toPackageSearchText; empty when the search took none.
  query: string;
  // The keyword the registry matched, in its normal form; null when the search took none.
  keyword: Keyword | null;
  // With a word the closest matches, the best one first; without one every package, by name.
  packages: PackageListing[];
  // Whether more packages match than packages holds.
  hasMorePackages: boolean;
  // Packages whose names resemble the words; empty unless hardly any package matched.
  similarPackages: PackageListing[];
};

// The list by name has opaque cursors. A word search has bounded offsets and names similar packages on its first page.
const listPackages = async (
  registry: RegistryClient,
  keyword: Keyword | null,
  query: string,
): Promise<BellResult<PackageSearchResult>> =>
{
  const similarPackages: PackageListing[] = [];
  const packages = await loadEveryCursorPage({
    loadPage: async (cursor) =>
    {
      if (query === '')
      {
        return registry.packages.searchPackages({ query: '', keyword: keyword, cursor: cursor });
      }

      const page = await registry.search.findPackages({ query: query, keyword: keyword, cursor: cursor });

      if (!page.success)
      {
        return page;
      }

      const next = searchRoutes.findPackages.request.shape.cursor.safeParse(page.value.nextCursor);

      if (!next.success || (next.data !== null && next.data <= Number(cursor)))
      {
        return {
          success: false,
          error: {
            code: 'internal',
            message: 'The registry gave no usable cursor for the next page of the search.',
            fix: 'Narrow the search with another word or run it without --all.',
          },
        };
      }

      if (cursor === null)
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

const formatNoMatchText = (result: SearchResult): string =>
{
  if (result.keyword === null)
  {
    return `No package matches "${result.query}"`;
  }

  if (result.query === '')
  {
    return `No package has the keyword "${result.keyword}"`;
  }

  return `No package with the keyword "${result.keyword}" matches "${result.query}"`;
};

const buildVersionCell = (listing: PackageListing): RichText =>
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

const hasScore = (listing: PackageListing): boolean =>
{
  return listing.scoreTenths !== null || listing.score !== null;
};

const buildPackageTable = (listings: PackageListing[]): Block =>
{
  const scores = listings.some(hasScore);
  const stars = listings.some((listing) => listing.starCount !== null);

  return {
    kind: 'table',
    header: scores || stars
      ? ['Package', 'Version', ...scores ? ['Score'] : [], ...stars ? ['Stars'] : [], 'Description']
      : null,
    rows: listings.map((listing) =>
    {
      return [
        formatPackageDisplayName(listing.name),
        buildVersionCell(listing),
        ...scores ? [formatPackageScore(listing) ?? '-'] : [],
        ...stars ? [listing.starCount === null ? '-' : formatNumber(listing.starCount)] : [],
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

    // The query rather than the text, so the blanks typed between the words count for no limit.
    if (query !== '' && !packageSearchTextSchema.safeParse(query).success)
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

    const found = query === '' || input.options.all
      ? await listPackages(context.registry, keyword, query)
      : await context.registry.search.findPackages({ query: query, keyword: keyword });

    if (!found.success)
    {
      return found;
    }

    return {
      success: true,
      value: {
        query: query,
        keyword: keyword,
        packages: found.value.packages,
        hasMorePackages: found.value.nextCursor !== null,
        similarPackages: found.value.similarPackages,
      },
    };
  },
  blocks: (result) =>
  {
    const blocks: Block[] = [
      result.packages.length === 0 ? buildNote(formatNoMatchText(result)) : buildPackageTable(result.packages),
    ];

    if (result.hasMorePackages)
    {
      blocks.push(
        buildNote(buildAside('More packages match. Add --all to see the rest or another word to narrow the search.')),
      );
    }

    if (result.similarPackages.length > 0)
    {
      blocks.push({ kind: 'section', title: 'Similar names', body: [buildPackageTable(result.similarPackages)] });
    }

    if (
      [...result.packages, ...result.similarPackages].some((listing) =>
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
