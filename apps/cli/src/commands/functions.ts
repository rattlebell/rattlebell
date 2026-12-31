import type { BellResult } from '@rattlebell/contract/errors';
import type { FunctionSearchText } from '@rattlebell/contract/function-search';
import type { FoundFunction, FunctionSearchPage } from '@rattlebell/contract/routes/search';
import type { z } from 'zod';

import { toOneLine, toShortLine } from '@rattlebell/contract/foreign-text';
import { formatTextList } from '@rattlebell/contract/format-choices';
import {
  functionSearchScopeChoices,
  functionSearchTextSchema,
  toFunctionSearchText,
  toFunctionTypeText,
} from '@rattlebell/contract/function-search';
import {
  FUNCTION_SEARCH_MATCH_MAX_COUNT,
  FUNCTION_SEARCH_TEXT_MAX_LENGTH,
  FUNCTION_SEARCH_WORD_MAX_COUNT,
  FUNCTION_TYPE_TEXT_MAX_LENGTH,
} from '@rattlebell/contract/limits';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { searchRoutes } from '@rattlebell/contract/routes/search';

import type { Command, CommandContext } from '../command.ts';
import type { Block, RichText } from '../output/blocks.ts';

import { refuseArguments } from '../command.ts';
import { buildLatestVersionRefusal } from '../lib/latest-version-refusal.ts';
import { explainRouteNotFound, REGISTRY_UPDATE_FIX } from '../lib/missing-route.ts';
import { loadOffsetPages } from '../lib/offset-pages.ts';
import { parseOptionRequest } from '../lib/option-request.ts';
import { buildAside, buildNote, buildStatus, parseAsideProse } from '../output/blocks.ts';
import { listEntryPartBlocks } from '../output/docs/blocks.ts';
import { formatClause } from '../resolve/docs/declaration-text.ts';
import { INCOMPLETE_CONTRACT_MARK, TRUSTED_CONTRACT_MARK } from '../resolve/docs/page.ts';

// The words and the types as the registry compared them; null where the search took none.
type FunctionSearch = Omit<z.output<typeof searchRoutes.findFunctions.request>, 'cursor'>;

export type FunctionsResult = FunctionSearch & {
  // The closest match first.
  functions: FoundFunction[];
  // Whether more functions match than functions holds. Also true at FUNCTION_SEARCH_MATCH_MAX_COUNT functions, where the
  // registry does not say whether more match.
  hasMoreFunctions: boolean;
  // Whether something asked for stands in more places than one search reads, so a match can be missing.
  isPartial: boolean;
};

const parseWords = (text: string): BellResult<FunctionSearchText | null> =>
{
  if (text.trim() === '')
  {
    return { success: true, value: null };
  }

  // The normal form rather than the text, so the blanks and the signs between the words count for no limit.
  const normalText = toFunctionSearchText(text);

  if (normalText === '')
  {
    return refuseArguments(
      'functions',
      `A word needs a letter or a digit, but got: ${text}. A type goes behind --takes or --returns.`,
    );
  }

  const query = functionSearchTextSchema.safeParse(normalText);

  if (!query.success)
  {
    return refuseArguments(
      'functions',
      `A search takes at most ${FUNCTION_SEARCH_WORD_MAX_COUNT} words of at most ${FUNCTION_SEARCH_TEXT_MAX_LENGTH} characters together, but got: ${text}.`,
    );
  }

  return { success: true, value: query.data };
};

const formatTypeFix = (example: string): string =>
{
  return `Write a type of at most ${FUNCTION_TYPE_TEXT_MAX_LENGTH} characters that says more than _ alone, such as "${example}", then run the command again.`;
};

const parseFunctionSearch = (
  positionals: string[],
  options: { takes: string | null; returns: string | null; within: string | null; },
): BellResult<FunctionSearch> =>
{
  const query = parseWords(positionals.join(' '));
  const request = parseOptionRequest({
    commandName: 'functions',
    example: 'bell functions closest --returns "Option<usize>"',
    requiredOptions: [],
    fields: query.success
      ? {
        success: true,
        value: {
          query: query.value,
          // The normal form rather than the text, so what counts for nothing counts for no limit.
          takes: options.takes === null ? null : toFunctionTypeText(options.takes),
          returns: options.returns === null ? null : toFunctionTypeText(options.returns),
          within: options.within ?? undefined,
        },
      }
      : query,
    schema: searchRoutes.findFunctions.request,
    optionFixes: {
      takes: formatTypeFix('&[_]'),
      returns: formatTypeFix('Option<usize>'),
      within: `Write ${functionSearchScopeChoices} after --within, then run the command again.`,
    },
  });

  if (!request.success)
  {
    return request;
  }

  const { query: searchText, takes, returns, within } = request.value;

  if (searchText === null && within === 'clause')
  {
    return refuseArguments('functions', '--within clause says where the words have to stand, so it needs a word.');
  }

  return { success: true, value: { query: searchText, takes: takes, returns: returns, within: within } };
};

const explainRateLimit = <TAnswer>(answer: BellResult<TAnswer>): BellResult<TAnswer> =>
{
  if (answer.success || answer.error.code !== 'rate-limited')
  {
    return answer;
  }

  return {
    success: false,
    error: {
      ...answer.error,
      message:
        `${answer.error.message} One address gets a limited number of these searches a minute, and each page of --all counts as one.`,
    },
  };
};

const loadPages = async (params: {
  context: CommandContext;
  search: FunctionSearch;
  all: boolean;
}): Promise<BellResult<FunctionSearchPage[]>> =>
{
  const loadPage = async (cursor: string | null): Promise<BellResult<FunctionSearchPage>> =>
  {
    const answer = await params.context.registry.search.findFunctions({ ...params.search, cursor: cursor });

    return explainRateLimit(explainRouteNotFound(answer, {
      context: params.context,
      lack: 'has no search of functions',
      fix: REGISTRY_UPDATE_FIX,
    }));
  };

  if (params.all)
  {
    return loadOffsetPages({
      loadPage: loadPage,
      cursorSchema: searchRoutes.findFunctions.request.shape.cursor,
      fix: 'Narrow the search with another word or a type, or run it without --all.',
    });
  }

  const page = await loadPage(null);

  return page.success ? { success: true, value: [page.value] } : page;
};

const isAtMatchLimit = (functions: FoundFunction[]): boolean =>
{
  return functions.length >= FUNCTION_SEARCH_MATCH_MAX_COUNT;
};

const buildVersionLine = (found: FoundFunction): RichText =>
{
  const { name, latestVersion, latestVersionCheckState, isLatestVersionDeprecated } = found.package;
  const newestText = latestVersion === null || latestVersion === found.version ? '' : `, newest ${latestVersion}`;
  // The number of the newest version stands before the brackets, so what they say is read of that one.
  const asideText = `${newestText}${isLatestVersionDeprecated ? ' (deprecated)' : ''}`;
  const refusal = buildLatestVersionRefusal(latestVersionCheckState);

  return [
    { role: 'content', text: formatPackageVersionDisplayName(name, found.version) },
    ...asideText === '' ? [] : buildAside(asideText),
    ...refusal === null ? [] : [...buildAside(' '), refusal],
  ];
};

const listClauseCountMarks = (contract: FoundFunction['contract']): string[] =>
{
  if (contract.standing === 'none' || contract.clauses.length >= contract.clauseCount)
  {
    return [];
  }

  const shownCount = contract.clauses.length;

  return [`${shownCount} of its ${contract.clauseCount} clauses ${shownCount === 1 ? 'stands' : 'stand'} here`];
};

const listStandingMarks = (found: FoundFunction): string[] =>
{
  switch (found.contract.standing)
  {
    case 'none':
      // Without a whole contract nobody knows that it states none, which the mark on that says.
      return found.isComplete ? ['it states no contract'] : [];
    case 'proved':
      return [found.isComplete ? 'Rattle proved every clause' : 'Rattle proved every clause that could be read'];
    case 'declared':
      return ['a trait declares it, and Rattle proves its clauses for each implementation'];
    case 'on-trust':
      return [TRUSTED_CONTRACT_MARK];
  }
};

const buildFunctionBlock = (found: FoundFunction): Block =>
{
  const clauses = found.contract.standing === 'none' ? [] : found.contract.clauses;

  return {
    kind: 'section',
    title: toOneLine(found.path),
    body: [
      buildNote(buildVersionLine(found)),
      ...listEntryPartBlocks({
        kind: 'function',
        code: { text: found.signature },
        bounds: [],
        clauses: clauses.map((clause) => ({ text: formatClause(clause), note: null })),
        marks: [
          ...listClauseCountMarks(found.contract),
          ...listStandingMarks(found),
          ...found.isComplete ? [] : [INCOMPLETE_CONTRACT_MARK],
        ],
        // Left to bell docs, which the last line names, since a line for each would push the next match out of sight.
        findings: [],
        comment: found.docComment === null ? null : toShortLine(found.docComment),
      }),
    ],
  };
};

const formatNoMatchText = (search: FunctionSearch): string =>
{
  const scopeText = search.within === 'clause' ? ' within one clause' : '';
  const parts = [
    ...search.query === null ? [] : [`matches "${search.query}"${scopeText}`],
    ...search.takes === null ? [] : [`takes "${search.takes}"`],
    ...search.returns === null ? [] : [`returns "${search.returns}"`],
  ];

  return `No function ${formatTextList(parts)}`;
};

export const functionsCommand: Command<'functions', FunctionsResult> = {
  run: async (input, context) =>
  {
    const search = parseFunctionSearch(input.positionals, input.options);

    if (!search.success)
    {
      return search;
    }

    // Asked of the words as typed, since the form a search is sent in splits a name into words the client cannot join.
    const isPrivate = await context.registry.hasPrivateName(input.positionals.join(' '));

    if (!isPrivate.success)
    {
      return isPrivate;
    }

    const noPages: BellResult<FunctionSearchPage[]> = { success: true, value: [] };
    const pages = isPrivate.value
      ? noPages
      : await loadPages({ context: context, search: search.value, all: input.options.all });

    if (!pages.success)
    {
      return pages;
    }

    const functions = pages.value.flatMap((page) => page.functions);
    const nextCursor = pages.value.at(-1)?.nextCursor ?? null;

    return {
      success: true,
      value: {
        ...search.value,
        functions: functions,
        hasMoreFunctions: nextCursor !== null || isAtMatchLimit(functions),
        isPartial: pages.value.some((page) => page.isPartial),
      },
    };
  },
  blocks: (result) =>
  {
    const hasFunctions = result.functions.length > 0;
    const blocks: Block[] = hasFunctions
      ? result.functions.map(buildFunctionBlock)
      : [buildNote(formatNoMatchText(result))];

    if (result.isPartial)
    {
      blocks.push(buildStatus({
        state: 'attention',
        title: 'A match can be missing',
        lines: [
          'Something you asked for stands in more places than one search reads. Add a word or a type to narrow it.',
        ],
      }));
    }

    if (result.hasMoreFunctions)
    {
      blocks.push(buildNote(buildAside(
        isAtMatchLimit(result.functions)
          ? `The registry offers at most ${FUNCTION_SEARCH_MATCH_MAX_COUNT} matches of a search, and more functions can match. Add another word or a type to narrow it.`
          : 'More functions match. Add --all to see the rest, or another word or a type to narrow the search.',
      )));
    }

    if (hasFunctions)
    {
      blocks.push(buildNote(parseAsideProse(
        'Run `bell docs <name>@<version>` for a function whole: every clause, which of them are about raw memory, and what Rattle proved or refuted of it.',
      )));
    }

    return blocks;
  },
};
