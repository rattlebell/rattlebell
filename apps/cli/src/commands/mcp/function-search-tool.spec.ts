import type { FunctionSearchPage } from '@rattlebell/contract/routes/search';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildSpecFoundFunction } from '@rattlebell/contract/function-search.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Answer } from './answer.ts';

import { createSpecInstalledCheckout } from '../../testing/locked-project.ts';
import { runSpecTool } from '../../testing/tool-answers.ts';
import { searchFunctionsTool } from './function-search-tool.ts';

const SEARCH_ROUTE = 'GET /api/v1/function-search';

const callTool = async (input: Record<string, unknown>, page: Partial<FunctionSearchPage> = {}): Promise<Answer> =>
{
  const { machine } = await createSpecInstalledCheckout();

  // After the checkout, whose install resets the registry.
  fakeRegistry.answerRoute(SEARCH_ROUTE, [
    buildJsonAnswer(200, { functions: [], isPartial: false, nextCursor: null, ...page }),
  ]);

  return runSpecTool({ machine: machine, tool: searchFunctionsTool, input: input });
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('search_functions', () =>
{
  it('answers a function flat, with the words of its publisher below untrusted', async () =>
  {
    const found = buildSpecFoundFunction();
    const answer = await callTool(
      { query: 'Sorted values', takes: '&mut Vec<_>', within: 'clause' },
      { functions: [found] },
    );

    expect(answer).toEqual({
      isError: false,
      document: {
        result: {
          query: 'sorted values',
          takes: '&mut vec<',
          returns: null,
          within: 'clause',
          hasMoreFunctions: false,
          isPartial: false,
          functions: [{
            compilerPath: found.compilerPath,
            path: found.path,
            name: found.name,
            place: found.place,
            isComplete: true,
            package: found.package,
            version: '1.0.0',
            standing: 'proved',
            clauseCount: 3,
            findings: found.findings,
            untrusted: {
              signature: found.signature,
              docComment: found.docComment,
              clauses: [{ keyword: 'ensures', name: 'sorted', text: 'is_sorted(values)' }],
            },
          }],
        },
        leftOut: [],
      },
    });
  });

  it('answers no clause of a function that states none', async () =>
  {
    const found = buildSpecFoundFunction({ contract: { standing: 'none' } });

    expect((await callTool({ returns: 'bool' }, { functions: [found] })).document).toMatchObject({
      result: { functions: [{ standing: 'none', clauseCount: 0, untrusted: { clauses: [] } }] },
    });
  });

  it('asks for one page alone and says that more functions match', async () =>
  {
    const page = { functions: [buildSpecFoundFunction()], isPartial: true, nextCursor: '20' };

    expect((await callTool({ query: 'sorted' }, page)).document).toMatchObject({
      result: { hasMoreFunctions: true, isPartial: true },
    });
    expect(fakeRegistry.requests.filter((request) => request.path === '/api/v1/function-search')).toHaveLength(1);
  });

  it('passes on the refusal of the command', async () =>
  {
    expect(await callTool({})).toMatchObject({
      isError: true,
      document: {
        error: { code: 'invalid-request' },
        untrusted: { message: 'A search of functions needs a word, --takes, or --returns.' },
      },
    });
  });

  it('names the most matches the command can answer', () =>
  {
    expect(searchFunctionsTool.plan.wholeHint).toBe(
      'Run `bell functions --all --json` with the same search for at most 220 matches.',
    );
  });
});
