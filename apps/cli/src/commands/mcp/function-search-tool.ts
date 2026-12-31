import type { FoundClause, FoundContract, FoundFunction } from '@rattlebell/contract/routes/search';

import { functionSearchScopes } from '@rattlebell/contract/function-search';
import { FUNCTION_SEARCH_OFFSET_MAX, FUNCTION_SEARCH_PAGE_SIZE } from '@rattlebell/contract/limits';
import { z } from 'zod';

import type { FunctionsResult } from '../functions.ts';

import { functionsCommand } from '../functions.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { defineTool } from './tool.ts';

// Flat, so that the clauses, which are words of a publisher, stand apart from what Rattle said of them.
type FunctionEntry = Omit<FoundFunction, 'contract'> & {
  standing: FoundContract['standing'];
  clauseCount: number;
  clauses: FoundClause[];
};

type FunctionSearchAnswer = Omit<FunctionsResult, 'functions'> & { functions: FunctionEntry[]; };

const toFunctionEntry = (found: FoundFunction): FunctionEntry =>
{
  const { contract, ...described } = found;

  return contract.standing === 'none'
    ? { ...described, standing: contract.standing, clauseCount: 0, clauses: [] }
    : { ...described, ...contract };
};

export const searchFunctionsTool = defineTool({
  name: 'search_functions',
  title: 'Search published functions',
  description:
    `Find functions of published packages by the words of a contract, a name, a signature, or a documentation comment, by the type of a parameter, and by the type of the result. Use it before you write a function or choose a package, to see whether a proved one exists. It answers the ${FUNCTION_SEARCH_PAGE_SIZE} closest matches. hasMoreFunctions says whether more match; another word, a type, or \`within\` then narrows the search. It compares texts and decides nothing about what a contract implies. It does not mark a clause on raw memory, which states no fact about the arguments, so read the contract with \`bell docs\` before you rely on it.`,
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    query: z.string().optional().describe(
      'Words in one text, such as "sorted permutation". Each has to match the start of a name or of a part of one, as sorted does in is_sorted.',
    ),
    takes: z.string().optional().describe(
      'The type of a parameter without its modules, such as &[_]. _ stands for any type, and nothing behind it counts.',
    ),
    returns: z.string().optional().describe('The type of the result, such as Option<usize>, read as `takes` is.'),
    within: z.enum(functionSearchScopes).optional().describe(
      'Where the words have to stand. `clause` wants all of them in one clause of the contract. Leave it out, or take `function`, to find them anywhere in the function.',
    ),
  },
  takesTurn: false,
  plan: {
    trustedKeys: ['query', 'takes', 'returns', 'within', 'hasMoreFunctions', 'isPartial'],
    list: {
      key: 'functions',
      trustedKeys: [
        'compilerPath',
        'path',
        'name',
        'place',
        'isComplete',
        'package',
        'version',
        'standing',
        'clauseCount',
        'findings',
      ],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'The closest matches come first, and a narrower search brings fewer.',
    },
    wholeHint: `Run \`bell functions --all --json\` with the same search for at most ${
      FUNCTION_SEARCH_OFFSET_MAX + FUNCTION_SEARCH_PAGE_SIZE
    } matches.`,
  },
  run: async (input, context) =>
  {
    const found = await functionsCommand.run({
      options: {
        takes: input.takes ?? null,
        returns: input.returns ?? null,
        within: input.within ?? null,
        all: false,
      },
      positionals: input.query === undefined ? [] : [input.query],
    }, context);

    if (!found.success)
    {
      return found;
    }

    const answer: FunctionSearchAnswer = { ...found.value, functions: found.value.functions.map(toFunctionEntry) };

    return { success: true, value: answer };
  },
});
