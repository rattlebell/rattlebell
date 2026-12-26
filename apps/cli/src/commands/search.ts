import type { Keyword } from '@rattlebell/contract/keywords';
import type { PackageListing } from '@rattlebell/contract/routes/packages';

import { loadEveryCursorPage } from '@rattlebell/contract/client';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { keywordRuleText, toKeyword } from '@rattlebell/contract/keywords';
import { formatPackageDisplayName, toPackageNamePrefix } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

export type SearchResult = {
  // The start of a crate name the registry matched, as toPackageNamePrefix maps the query.
  query: string;
  // The keyword the registry matched, in its normal form; null when the search took none.
  keyword: Keyword | null;
  packages: PackageListing[];
};

const formatNoMatchText = (result: SearchResult): string =>
{
  if (result.keyword === null)
  {
    return `No package name starts with "${result.query}".`;
  }

  if (result.query === '')
  {
    return `No package has the keyword "${result.keyword}".`;
  }

  return `No package with the keyword "${result.keyword}" has a name that starts with "${result.query}".`;
};

export const searchCommand: Command<'search', SearchResult> = {
  run: async (input, context) =>
  {
    if (input.positionals.length > 1)
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `bell search takes one query, and got ${input.positionals.length}: ${input.positionals.join(' ')}.`,
          fix:
            `Run \`${commandCatalogue.search.usage}\` with one query, the start of a package name such as @acme/file or file_, or with none to list every package.`,
        },
      };
    }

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

    const query = toPackageNamePrefix(input.positionals[0] ?? '');
    // Every page of the route, so the answer holds each package whose name starts with the query and, with a
    // keyword, whose listing indexes it.
    const packages = await loadEveryCursorPage({
      loadPage: (cursor) =>
      {
        return context.registry.packages.searchPackages({ query: query, keyword: keyword, cursor: cursor });
      },
      pickItems: (page) => page.packages,
    });

    if (!packages.success)
    {
      return packages;
    }

    return { success: true, value: { query: query, keyword: keyword, packages: packages.value } };
  },
  text: (result) =>
  {
    if (result.packages.length === 0)
    {
      return formatNoMatchText(result);
    }

    return result.packages.map((summary) =>
    {
      const version = summary.latestVersion ?? '(no version to add)';

      return `${formatPackageDisplayName(summary.name)} ${version}: ${summary.description}`;
    }).join('\n');
  },
};
