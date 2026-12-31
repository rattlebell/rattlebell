import type { BellResult } from '@rattlebell/contract/errors';
import type { FunctionSearchScope, FunctionSearchText, FunctionTypeText } from '@rattlebell/contract/function-search';
import type { FoundFunction, FunctionSearchPage } from '@rattlebell/contract/routes/search';

import { toOneLine, toShortLine } from '@rattlebell/contract/foreign-text';
import {
  functionSearchTextSchema,
  functionTypeTextSchema,
  toFunctionSearchText,
  toFunctionTypeText,
} from '@rattlebell/contract/function-search';
import {
  FUNCTION_SEARCH_TEXT_MAX_LENGTH,
  FUNCTION_SEARCH_WORD_MAX_COUNT,
  FUNCTION_TYPE_TEXT_MAX_LENGTH,
} from '@rattlebell/contract/limits';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { searchRoutes } from '@rattlebell/contract/routes/search';
import { formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext } from '../command.ts';
import type { Block, RichText } from '../output/blocks.ts';

import { refuseArguments } from '../command.ts';
import { parseChoiceOption } from '../lib/choice-option.ts';
import { formatTextList } from '../lib/format-text-list.ts';
import { explainRouteNotFound, REGISTRY_UPDATE_FIX } from '../lib/missing-route.ts';
import { loadOffsetPages } from '../lib/offset-pages.ts';
import { buildAside, buildNote, buildStatus, parseAsideProse } from '../output/blocks.ts';
import { listEntryPartBlocks } from '../output/docs/blocks.ts';
import { formatClause } from '../resolve/docs/declaration-text.ts';
import { INCOMPLETE_CONTRACT_MARK, TRUSTED_CONTRACT_MARK } from '../resolve/docs/page.ts';

type FunctionSearch = {
  // As the registry compared them; null where the search took none.
  query: FunctionSearchText | null;
  takes: FunctionTypeText | null;
  returns: FunctionTypeText | null;
  within: FunctionSearchScope;
};

export type FunctionsResult = FunctionSearch & {
  // The closest match first.
  functions: FoundFunction[];
  // Whether more functions match than functions holds.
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

const parseTypeOption = (optionName: 'takes' | 'returns', text: string | null): BellResult<FunctionTypeText | null> =>
{
  if (text === null)
  {
    return { success: true, value: null };
  }

  const type = functionTypeTextSchema.safeParse(toFunctionTypeText(text));

  if (!type.success)
  {
    return refuseArguments(
      'functions',
      `--${optionName} takes a type of at most ${FUNCTION_TYPE_TEXT_MAX_LENGTH} characters that says more than _ alone, but got: ${text}.`,
    );
  }

  return { success: true, value: type.data };
};

const parseFunctionSearch = (params: {
  text: string;
  takes: string | null;
  returns: string | null;
  within: string | null;
}): BellResult<FunctionSearch> =>
{
  const query = parseWords(params.text);

  if (!query.success)
  {
    return query;
  }

  const takes = parseTypeOption('takes', params.takes);

  if (!takes.success)
  {
    return takes;
  }

  const returns = parseTypeOption('returns', params.returns);

  if (!returns.success)
  {
    return returns;
  }

  const within = parseChoiceOption({ commandName: 'functions', optionName: 'within', text: params.within });

  if (!within.success)
  {
    return within;
  }

  if (query.value === null && takes.value === null && returns.value === null)
  {
    return refuseArguments('functions', 'A search of functions needs a word, --takes, or --returns.');
  }

  if (query.value === null && within.value === 'clause')
  {
    return refuseArguments('functions', '--within clause says where the words have to stand, so it needs a word.');
  }

  return {
    success: true,
    value: {
      query: query.value,
      takes: takes.value,
      returns: returns.value,
      within: within.value ?? 'function',
    },
  };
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

const buildVersionLine = (found: FoundFunction): RichText =>
{
  const { name, latestVersion, latestVersionCheckState, isLatestVersionDeprecated } = found.package;
  const facts = [
    ...latestVersion === null || latestVersion === found.version ? [] : [`newest ${latestVersion}`],
    ...latestVersionCheckState === 'refused' ? [formatVersionRefusal({ kind: 'not-accepted', state: 'refused' })] : [],
    ...isLatestVersionDeprecated ? ['deprecated'] : [],
  ];
  const versionText = formatPackageVersionDisplayName(name, found.version);

  return facts.length === 0
    ? versionText
    : [{ role: 'content', text: `${versionText} ` }, ...buildAside(`(${facts.join(', ')})`)];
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
    const search = parseFunctionSearch({
      text: input.positionals.join(' '),
      takes: input.options.takes,
      returns: input.options.returns,
      within: input.options.within,
    });

    if (!search.success)
    {
      return search;
    }

    const pages = await loadPages({ context: context, search: search.value, all: input.options.all });

    if (!pages.success)
    {
      return pages;
    }

    const nextCursor = pages.value.at(-1)?.nextCursor ?? null;

    return {
      success: true,
      value: {
        ...search.value,
        functions: pages.value.flatMap((page) => page.functions),
        hasMoreFunctions: nextCursor !== null,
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
        'More functions match. Add --all to see the rest, or another word or a type to narrow the search.',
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
