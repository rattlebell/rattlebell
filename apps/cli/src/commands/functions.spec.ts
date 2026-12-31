import type { SpecFoundFunctionFields } from '@rattlebell/contract/function-search.fixtures';
import type { FoundFunction, FunctionSearchPage } from '@rattlebell/contract/routes/search';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { functionSearchTextSchema, functionTypeTextSchema } from '@rattlebell/contract/function-search';
import { buildSpecFoundFunction } from '@rattlebell/contract/function-search.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { FunctionsResult } from './functions.ts';

import { buildNetworkRequiredError } from '../lib/offline.ts';
import { openRegistryAccess } from '../lib/registry-access.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildFakeRegistrySpecContext,
  buildRecordingSpecContext,
  countTerminalWrites,
} from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  buildSpecErrorAnswer,
  buildSpecMemberDocumentPath,
  listSpecRequestedPaths,
  serveSpecMemberScopes,
  serveSpecNoMemberPackage,
  serveSpecPrivateReleases,
  SPEC_LOGIN_TOKEN,
  SPEC_MEMBER_SCOPES_PATH,
  SPEC_MEMBER_SCOPES_ROUTE,
} from '../testing/private-packages.ts';
import { serveSpecPackage } from '../testing/served-answers.ts';
import { functionsCommand } from './functions.ts';

const SEARCH_URL = 'https://r.test/api/v1/function-search';

const buildPageAnswer = (page: Partial<FunctionSearchPage> = {}): Response =>
{
  return Response.json({ functions: [], isPartial: false, nextCursor: null, ...page });
};

const runFunctions = async (params: {
  positionals?: string[];
  takes?: string;
  returns?: string;
  within?: string;
  all?: boolean;
  answers: Response[];
}): Promise<{
  outcome: Awaited<ReturnType<typeof functionsCommand.run>>;
  requestedUrls: string[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: '/project', answers: params.answers });
  const outcome = await functionsCommand.run({
    options: {
      takes: params.takes ?? null,
      returns: params.returns ?? null,
      within: params.within ?? null,
      all: params.all ?? false,
    },
    positionals: params.positionals ?? [],
  }, spec.context);

  return { outcome: outcome, requestedUrls: spec.requestedUrls };
};

const buildResult = (fields: Partial<FunctionsResult> = {}): FunctionsResult =>
{
  return {
    query: functionSearchTextSchema.parse('sorted'),
    takes: null,
    returns: null,
    within: 'function',
    functions: [],
    hasMoreFunctions: false,
    isPartial: false,
    ...fields,
  };
};

const drawBothForms = (result: FunctionsResult): string[] =>
{
  const { person, plain } = drawSpecResult(functionsCommand, result);

  return [person, plain];
};

const drawPlainFunction = (fields: SpecFoundFunctionFields): string =>
{
  return drawSpecResult(functionsCommand, buildResult({ functions: [buildSpecFoundFunction(fields)] })).plain;
};

const listNames = (functions: FoundFunction[]): string[] =>
{
  return functions.map((found) => found.name);
};

const specClause = { keyword: 'ensures', name: 'sorted', text: 'is_sorted(values)' };

describe('the arguments of bell functions', () =>
{
  it.each([
    { title: 'neither a word nor a type', input: {}, message: 'bell functions asks for neither a word nor a type.' },
    {
      title: 'a blank word alone',
      input: { positionals: [' '] },
      message: 'bell functions asks for neither a word nor a type.',
    },
    {
      title: 'words without a letter and a digit',
      input: { positionals: ['&[_]'] },
      message: 'A word needs a letter or a digit, but got: &[_]. A type goes behind --takes or --returns.',
    },
    {
      title: 'such words beside a type',
      input: { positionals: ['&'], returns: 'bool' },
      message: 'A word needs a letter or a digit',
    },
    {
      title: 'too many words',
      input: { positionals: ['a b c d e f g h', 'i'] },
      message: 'at most 8 words of at most 200 characters together',
    },
    {
      title: 'too many characters',
      input: { positionals: ['k'.repeat(201)] },
      message: 'at most 8 words of at most 200 characters together',
    },
    {
      title: 'the scope of a clause without a word',
      input: { takes: 'u32', within: 'clause' },
      message: '--within clause says where the words have to stand, so it needs a word.',
    },
  ])('refuses $title before a request and shows the usage', async ({ input, message }) =>
  {
    const { outcome, requestedUrls } = await runFunctions({ ...input, answers: [] });
    const error = getSpecError(outcome);

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain(message);
    expect(error.fix).toContain('bell functions [<word>...]');
    expect(requestedUrls).toEqual([]);
  });

  const TAKES_FIX =
    'Write a type of at most 100 characters that says more than _ alone, such as "&[_]", then run the command again.';
  const RETURNS_FIX =
    'Write a type of at most 100 characters that says more than _ alone, such as "Option<usize>", then run the command again.';

  it.each([
    {
      title: 'a parameter type that is too long',
      input: { takes: 'k'.repeat(101) },
      message: 'The option --takes holds more than 100 characters.',
      fix: TAKES_FIX,
    },
    {
      title: 'a result type that is too long',
      input: { returns: 'k'.repeat(101) },
      message: 'The option --returns holds more than 100 characters.',
      fix: RETURNS_FIX,
    },
    {
      title: 'a type that says nothing',
      input: { positionals: ['sorted'], takes: '_' },
      message: 'The option --takes holds nothing to compare.',
      fix: TAKES_FIX,
    },
    {
      title: 'an empty type',
      input: { returns: '' },
      message: 'The option --returns holds nothing to compare.',
      fix: RETURNS_FIX,
    },
    {
      title: 'an unknown scope',
      input: { positionals: ['sorted'], within: 'package' },
      message: 'The option --within is not function or clause.',
      fix: 'Write function or clause after --within, then run the command again.',
    },
  ])('refuses $title before a request and says what to write', async ({ input, message, fix }) =>
  {
    const { outcome, requestedUrls } = await runFunctions({ ...input, answers: [] });

    expect(getSpecError(outcome)).toEqual({ code: 'invalid-request', message: message, fix: fix });
    expect(requestedUrls).toEqual([]);
  });

  it('counts no blank and no module of a type for its limit', async () =>
  {
    const { outcome } = await runFunctions({
      takes: `${'module::'.repeat(20)}Vec< u32 >`,
      answers: [buildPageAnswer()],
    });

    expect(getSpecValue(outcome).takes).toBe('vec<u32>');
  });

  it('counts no blank, no sign, and no repeated word for a limit', async () =>
  {
    const { outcome } = await runFunctions({
      positionals: ['a, b, c, d,', ' '.repeat(250), 'e, f, g, h, a'],
      answers: [buildPageAnswer()],
    });

    expect(getSpecValue(outcome).query).toBe('a b c d e f g h');
  });
});

describe('the search of bell functions', () =>
{
  it('sends every input in the form the registry compares, and answers that form', async () =>
  {
    const found = buildSpecFoundFunction();
    const { outcome, requestedUrls } = await runFunctions({
      positionals: ['Sorted', 'values.len()'],
      takes: '&mut std::vec::Vec<_>',
      returns: 'Option< usize >',
      within: 'clause',
      answers: [buildPageAnswer({ functions: [found] })],
    });
    const query = new URLSearchParams({
      query: 'sorted values len',
      takes: '&mut vec<',
      returns: 'option<usize>',
      within: 'clause',
    });

    expect(requestedUrls).toEqual([`${SEARCH_URL}?${query.toString()}`]);
    expect(outcome).toEqual({
      success: true,
      value: {
        query: 'sorted values len',
        takes: '&mut vec<',
        returns: 'option<usize>',
        within: 'clause',
        functions: [found],
        hasMoreFunctions: false,
        isPartial: false,
      },
    });
  });

  it('answers one page without --all and says that more functions match', async () =>
  {
    const { outcome, requestedUrls } = await runFunctions({
      positionals: ['sorted'],
      answers: [buildPageAnswer({ functions: [buildSpecFoundFunction()], nextCursor: '20' })],
    });

    expect(requestedUrls).toEqual([`${SEARCH_URL}?query=sorted&within=function`]);
    expect(getSpecValue(outcome)).toMatchObject({ within: 'function', hasMoreFunctions: true, isPartial: false });
  });

  it('answers every page in order with --all, and a later page that is partial makes the whole partial', async () =>
  {
    const { outcome, requestedUrls } = await runFunctions({
      takes: 'u32',
      all: true,
      answers: [
        buildPageAnswer({ functions: [buildSpecFoundFunction({ name: 'first' })], nextCursor: '20' }),
        buildPageAnswer({ functions: [buildSpecFoundFunction({ name: 'second' })], isPartial: true }),
      ],
    });
    const url = `${SEARCH_URL}?takes=u32&within=function`;
    const result = getSpecValue(outcome);

    expect(requestedUrls).toEqual([url, `${url}&cursor=20`]);
    expect(listNames(result.functions)).toEqual(['first', 'second']);
    expect(result).toMatchObject({ query: null, hasMoreFunctions: false, isPartial: true });
  });

  it.each([
    { lastPageCount: 20, hasMoreFunctions: true },
    { lastPageCount: 19, hasMoreFunctions: false },
  ])(
    'answers hasMoreFunctions $hasMoreFunctions with --all where the last page the registry offers holds $lastPageCount',
    async ({ lastPageCount, hasMoreFunctions }) =>
    {
      const found = buildSpecFoundFunction();
      const { outcome, requestedUrls } = await runFunctions({
        positionals: ['ensures'],
        all: true,
        answers: [
          ...Array.from({ length: 10 }, (_, index) =>
          {
            return buildPageAnswer({
              functions: Array.from({ length: 20 }, () => found),
              nextCursor: String((index + 1) * 20),
            });
          }),
          buildPageAnswer({ functions: Array.from({ length: lastPageCount }, () => found) }),
        ],
      });
      const result = getSpecValue(outcome);

      expect(requestedUrls).toHaveLength(11);
      expect(result.functions).toHaveLength(200 + lastPageCount);
      expect(result.hasMoreFunctions).toBe(hasMoreFunctions);

      for (const text of drawBothForms(result))
      {
        expect(text).not.toContain('Add --all');
        expect(text.includes('at most 220 matches of a search')).toBe(hasMoreFunctions);
      }
    },
  );

  it.each(['20', '10', '201', 'page-3'])('stops at a cursor "%s" that leads no further than 20', async (cursor) =>
  {
    const { outcome, requestedUrls } = await runFunctions({
      positionals: ['sorted'],
      all: true,
      answers: [buildPageAnswer({ nextCursor: '20' }), buildPageAnswer({ nextCursor: cursor })],
    });

    expect(getSpecError(outcome)).toEqual({
      code: 'internal',
      message: 'The registry gave no usable cursor for the next page of the search.',
      fix: 'Narrow the search with another word or a type, or run it without --all.',
    });
    expect(requestedUrls).toHaveLength(2);
  });

  it('says of a registry without the route that it has no search of functions', async () =>
  {
    const { outcome } = await runFunctions({
      positionals: ['sorted'],
      answers: [Response.json({ code: 'not-found', message: 'No route.', fix: 'Look.' }, { status: 404 })],
    });

    expect(getSpecError(outcome)).toEqual({
      code: 'not-implemented',
      message: 'The registry https://r.test has no search of functions.',
      fix: 'Try again after an update of the registry.',
    });
  });

  it.each([
    { title: 'the only page', all: false, earlierAnswers: [] },
    { title: 'a later page', all: true, earlierAnswers: [{ nextCursor: '20' }] },
  ])('explains the limit of the searches at $title, without a partial list', async ({ all, earlierAnswers }) =>
  {
    const { outcome } = await runFunctions({
      positionals: ['sorted'],
      all: all,
      answers: [
        ...earlierAnswers.map(buildPageAnswer),
        Response.json({ code: 'rate-limited', message: 'Too many requests.', fix: 'Wait a minute.' }, { status: 429 }),
      ],
    });

    expect(outcome).toEqual({
      success: false,
      error: {
        code: 'rate-limited',
        message:
          'Too many requests. One address gets a limited number of these searches a minute, and each page of --all counts as one.',
        fix: 'Wait a minute.',
      },
    });
  });

  it('passes on every other error as it stands', async () =>
  {
    const error = { code: 'internal', message: 'Broken.', fix: 'Try again.' };
    const { outcome } = await runFunctions({
      positionals: ['sorted'],
      answers: [Response.json(error, { status: 500 })],
    });

    expect(outcome).toEqual({ success: false, error: error });
  });

  it('writes nothing to the terminal', async () =>
  {
    expect(
      await countTerminalWrites(() => runFunctions({ positionals: ['sorted'], answers: [buildPageAnswer()] })),
    ).toBe(0);
  });
});

describe('the name of a package in the words of bell functions', () =>
{
  const FUNCTION_SEARCH_PATH = '/api/v1/function-search';

  const runLoggedIn = (words: string[], token: string | null = SPEC_LOGIN_TOKEN) =>
  {
    return functionsCommand.run({
      options: { takes: null, returns: null, within: null, all: false },
      positionals: words,
    }, buildFakeRegistrySpecContext({ token: token }).context);
  };

  beforeEach(() =>
  {
    fakeRegistry.reset();
    serveSpecMemberScopes(['acme']);
    fakeRegistry.answerRoute(`GET ${FUNCTION_SEARCH_PATH}`, [
      buildJsonAnswer(200, { functions: [buildSpecFoundFunction()], isPartial: false, nextCursor: null }),
    ]);
  });

  it.each([
    { words: ['@acme/secret'], name: 'acme__secret', query: 'acme secret' },
    { words: ['@acme/secret-acme'], name: 'acme__secret_acme', query: 'acme secret' },
    { words: ['sort', 'acme__secret'], name: 'acme__secret', query: 'sort acme__secret' },
  ])('sends no search for $words, which name a private package', async ({ words, name, query }) =>
  {
    serveSpecPrivateReleases(name, [{ version: '1.0.0' }]);

    const result = getSpecValue(await runLoggedIn(words));

    expect(result).toEqual(buildResult({ query: functionSearchTextSchema.parse(query) }));
    expect(drawSpecResult(functionsCommand, result).plain).toBe(`No function matches "${query}"\n`);
    expect(listSpecRequestedPaths()).toEqual([SPEC_MEMBER_SCOPES_PATH, buildSpecMemberDocumentPath(name)]);
  });

  it('sends one search for the name of a public package', async () =>
  {
    serveSpecNoMemberPackage('acme__http');
    serveSpecPackage('acme__http');

    const result = getSpecValue(await runLoggedIn(['@acme/http']));

    expect(result.query).toBe('acme http');
    expect(result.functions).toHaveLength(1);
    expect(listSpecRequestedPaths().filter((path) => path === FUNCTION_SEARCH_PATH)).toHaveLength(1);
  });

  it('sends the search alone without a token', async () =>
  {
    getSpecValue(await runLoggedIn(['@acme/secret'], null));

    expect(listSpecRequestedPaths()).toEqual([FUNCTION_SEARCH_PATH]);
  });

  it('answers the error of the registry and sends no search where it cannot tell', async () =>
  {
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [buildSpecErrorAnswer('internal')]);

    expect(getSpecError(await runLoggedIn(['@acme/secret'])).code).toBe('internal');
    expect(listSpecRequestedPaths()).toEqual([SPEC_MEMBER_SCOPES_PATH]);
  });

  it.each([null, SPEC_LOGIN_TOKEN])('needs the network offline with the token %s', async (token) =>
  {
    const { context } = buildFakeRegistrySpecContext({ token: token });
    const access = openRegistryAccess({ ...context, storeFolderPath: '/nowhere/store', isOffline: true });

    const outcome = await functionsCommand.run({
      options: { takes: null, returns: null, within: null, all: false },
      positionals: ['@acme/secret'],
    }, { ...context, ...access });

    expect(getSpecError(outcome)).toEqual(buildNetworkRequiredError());
    expect(listSpecRequestedPaths()).toEqual([]);
  });
});

describe('the text of bell functions', () =>
{
  it('shows a function with its version, its signature, its contract, and its comment', () =>
  {
    expect(drawSpecResult(functionsCommand, buildResult({ functions: [buildSpecFoundFunction()] }))).toEqual({
      person: `
  acme__shapes::sort::sort_values
    @acme/shapes 1.0.0

    Signature
      pub fn sort_values(values: &mut Vec<u32>)

    Contract
      ensures sorted { is_sorted(values) }

      1 of its 3 clauses stands here
      Rattle proved every clause

    Comment
      Sorts the values in place. Equal ones keep their order.

  Run b docs <name>@<version> for a function whole: every clause, which of them are about raw
  memory, and what Rattle proved or refuted of it.
`,
      plain: `acme__shapes::sort::sort_values:
  @acme/shapes 1.0.0

  Signature:
    pub fn sort_values(values: &mut Vec<u32>)

  Contract:
    ensures sorted { is_sorted(values) }
    1 of its 3 clauses stands here
    Rattle proved every clause

  Comment:
    Sorts the values in place. Equal ones keep their order.

Run \`bell docs <name>@<version>\` for a function whole: every clause, which of them are about raw memory, and what Rattle proved or refuted of it.
`,
    });
  });

  it.each([
    { title: 'nothing of a newest version', fields: {}, line: '@acme/shapes 1.0.0' },
    {
      title: 'a newer version that is deprecated',
      fields: { latestVersion: '1.1.0', isLatestVersionDeprecated: true },
      line: '@acme/shapes 1.0.0, newest 1.1.0 (deprecated)',
    },
    {
      title: 'a newer version that is refused',
      fields: { latestVersion: '1.1.0', latestVersionCheckState: 'refused' as const },
      line: '@acme/shapes 1.0.0, newest 1.1.0 (the platform refused its proof)',
    },
    {
      title: 'a newer version that is deprecated and refused',
      fields: { latestVersion: '1.1.0', latestVersionCheckState: 'refused' as const, isLatestVersionDeprecated: true },
      line: '@acme/shapes 1.0.0, newest 1.1.0 (deprecated) (the platform refused its proof)',
    },
    {
      title: 'a deprecation of the version itself',
      fields: { isLatestVersionDeprecated: true },
      line: '@acme/shapes 1.0.0 (deprecated)',
    },
  ])('says $title behind the version', ({ fields, line }) =>
  {
    const found = buildSpecFoundFunction();
    const text = drawPlainFunction({ package: { ...found.package, ...fields } });

    expect(text.split('\n').map((textLine) => textLine.trim())).toContain(line);
  });

  it('draws the refusal of the newest version as broken, apart from the aside', () =>
  {
    const found = buildSpecFoundFunction();
    const refused = { ...found.package, latestVersion: '1.1.0', latestVersionCheckState: 'refused' as const };
    const result = buildResult({ functions: [buildSpecFoundFunction({ package: refused })] });
    const [block] = functionsCommand.blocks(result, { form: 'person', isVerbose: false, platform: 'linux' });
    const [versionNote] = block?.kind === 'section' ? block.body : [];

    expect(versionNote).toEqual({
      kind: 'note',
      lines: [[
        { role: 'content', text: '@acme/shapes 1.0.0' },
        { role: 'aside', text: ', newest 1.1.0' },
        { role: 'aside', text: ' ' },
        { role: 'broken', text: '(the platform refused its proof)' },
      ]],
    });
  });

  const INCOMPLETE_LINE = 'its contract is not whole, since a clause it inherits could not be read';
  const TRUST_LINE = 'its contract is taken on trust, since its body is of another language';
  const DECLARED_LINE = 'a trait declares it, and Rattle proves its clauses for each implementation';

  it.each(
    [
      { standing: 'none', isComplete: true, lines: ['it states no contract'] },
      { standing: 'none', isComplete: false, lines: [INCOMPLETE_LINE] },
      { standing: 'proved', isComplete: true, lines: ['Rattle proved every clause'] },
      {
        standing: 'proved',
        isComplete: false,
        lines: ['Rattle proved every clause that could be read', INCOMPLETE_LINE],
      },
      { standing: 'declared', isComplete: true, lines: [DECLARED_LINE] },
      { standing: 'declared', isComplete: false, lines: [DECLARED_LINE, INCOMPLETE_LINE] },
      { standing: 'on-trust', isComplete: true, lines: [TRUST_LINE] },
      { standing: 'on-trust', isComplete: false, lines: [TRUST_LINE, INCOMPLETE_LINE] },
    ] as const,
  )('says of the standing $standing with isComplete $isComplete only $lines', (testCase) =>
  {
    const text = drawPlainFunction({
      isComplete: testCase.isComplete,
      docComment: null,
      contract: testCase.standing === 'none'
        ? { standing: testCase.standing }
        : { standing: testCase.standing, clauseCount: 1, clauses: [specClause] },
    });
    const [, contractText = ''] = text.split('Contract:\n');
    const [partText = ''] = contractText.split('\n\n');
    const clauseLines = testCase.standing === 'none' ? [] : ['ensures sorted { is_sorted(values) }'];

    expect(partText.split('\n').map((line) => line.trim())).toEqual([...clauseLines, ...testCase.lines]);
  });

  it.each([
    { clauses: [specClause], line: '1 of its 3 clauses stands here' },
    { clauses: [specClause, specClause], line: '2 of its 3 clauses stand here' },
    { clauses: [specClause, specClause, specClause], line: null },
  ])('counts the clauses that are left out: $line', ({ clauses, line }) =>
  {
    const text = drawPlainFunction({ contract: { standing: 'proved', clauseCount: 3, clauses: clauses } });

    if (line === null)
    {
      expect(text).not.toContain('of its');
    }
    else
    {
      expect(text).toContain(`${line}\n`);
      expect(text.indexOf(line)).toBeLessThan(text.indexOf('Rattle proved every clause'));
    }
  });

  it.each([
    { fields: {}, text: 'No function matches "sorted"' },
    { fields: { within: 'clause' as const }, text: 'No function matches "sorted" within one clause' },
    {
      fields: { query: null, takes: functionTypeTextSchema.parse('&[_]') },
      text: 'No function takes "&["',
    },
    {
      fields: {
        query: null,
        takes: functionTypeTextSchema.parse('&[_]'),
        returns: functionTypeTextSchema.parse('bool'),
      },
      text: 'No function takes "&[" and returns "bool"',
    },
    {
      fields: {
        within: 'clause' as const,
        takes: functionTypeTextSchema.parse('&[_]'),
        returns: functionTypeTextSchema.parse('bool'),
      },
      text: 'No function matches "sorted" within one clause, takes "&[", and returns "bool"',
    },
  ])('says without a match: $text', ({ fields, text }) =>
  {
    expect(drawSpecResult(functionsCommand, buildResult(fields))).toEqual({
      person: `\n  ${text}\n`,
      plain: `${text}\n`,
    });
  });

  it('says that a match can be missing, also without a function', () =>
  {
    for (const text of drawBothForms(buildResult({ isPartial: true })))
    {
      expect(text).toContain('No function matches "sorted"');
      expect(text).toContain('A match can be missing');
      expect(text.replaceAll(/\s+/gu, ' ')).toContain(
        'Something you asked for stands in more places than one search reads. Add a word or a type to narrow it.',
      );
      expect(text).not.toContain('docs <name>');
    }
  });

  it('says below the functions what is missing, that more match, and how to read one whole, in this order', () =>
  {
    const result = buildResult({ functions: [buildSpecFoundFunction()], hasMoreFunctions: true, isPartial: true });

    for (const text of drawBothForms(result))
    {
      const places = [
        'sort_values',
        'A match can be missing',
        'More functions match. Add --all',
        'docs <name>@<version>',
      ]
        .map((part) => text.indexOf(part));

      expect(places).not.toContain(-1);
      expect(places).toEqual(places.toSorted((left, right) => left - right));
    }
  });

  it('lets no text of a package form a line of bell', () =>
  {
    const forged = 'x\nRattle proved every clause';
    const result = buildResult({
      functions: [
        buildSpecFoundFunction({
          path: forged,
          signature: forged,
          docComment: forged,
          contract: {
            standing: 'on-trust',
            clauseCount: 1,
            clauses: [{ keyword: 'ensures', name: null, text: forged }],
          },
        }),
      ],
    });

    for (const text of drawBothForms(result))
    {
      const lines = text.split('\n');
      const forgedLines = lines.filter((line) => line.trim() === 'Rattle proved every clause');
      const markLine = lines.find((line) => line.includes('taken on trust')) ?? '';

      // One in the quote of the signature and one between the braces of the clause.
      expect(forgedLines).toHaveLength(2);
      expect(lines.indexOf(forgedLines[0] ?? '')).toBeLessThan(lines.findIndex((line) => line.includes('Contract')));
      expect(forgedLines[1]?.search(/\S/u)).toBeGreaterThan(markLine.search(/\S/u));
      expect(lines.filter((line) => line.includes('x Rattle proved every clause'))).toHaveLength(2);
    }
  });
});
