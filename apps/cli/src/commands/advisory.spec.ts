import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Advisory } from '@rattlebell/contract/advisories';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildSpecAdvisory } from '@rattlebell/contract/advisories.fixtures';
import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { bellErrorStatus } from '@rattlebell/contract/errors';
import { packageNameSchema } from '@rattlebell/contract/names';

import type { AdvisoryFieldTexts } from '../lib/advisory-fields.ts';
import type { SpecPerson } from '../testing/command-context.ts';

import { addPrivatePackageHint } from '../private-packages/missing-package.ts';
import { noAdvisoryFieldTexts } from '../testing/advisory-field-texts.ts';
import { getSpecError } from '../testing/bell-result.ts';
import {
  buildFakeRegistrySpecContext,
  buildSpecPerson,
  SPEC_LOGIN_CALL,
  SPEC_REGISTRY_URL,
} from '../testing/command-context.ts';
import { buildSpecPackageDocument } from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  listSpecPublicRequests,
  serveSpecMemberScopes,
  serveSpecPrivateReleases,
} from '../testing/private-packages.ts';
import {
  advisoryChangeCommand,
  advisoryFileCommand,
  advisoryInfoCommand,
  advisoryLsCommand,
  advisoryWithdrawCommand,
} from './advisory.ts';

const ID = 'RATTLEBELL-2026-0001';
const LIST_PATH = '/api/v1/packages/acme__file_path/advisories';
const LIST_ROUTE = `GET ${LIST_PATH}`;
const FILE_ROUTE = `POST ${LIST_PATH}`;
const DOCUMENT_ROUTE = 'GET /api/v1/packages/acme__file_path/document';
const ADVISORY_PATH = `/api/v1/advisories/${ID}`;
const CHANGE_ROUTE = `POST ${ADVISORY_PATH}`;
const INFO_ROUTE = `GET ${ADVISORY_PATH}`;
const WITHDRAW_ROUTE = `POST ${ADVISORY_PATH}/withdrawal`;

const REGISTRY_FIX = 'Try again after an update of the registry.';
const FILE_MISSING_ROUTE_FIX =
  `Say it in the README of the next version you publish, or yank a broken version with \`bell yank @acme/file_path@<version> --message <message>\`. ${REGISTRY_FIX}`;

const name = packageNameSchema.parse('acme__file_path');
const advisory = buildSpecAdvisory();
const withdrawn = buildSpecAdvisory({
  id: 'RATTLEBELL-2026-0002',
  summary: 'Filed by mistake.',
  affected: [{ introduced: null, fixed: null }],
  severity: 'low',
  changedAt: '2026-12-03T10:00:00.000Z',
  withdrawnAt: '2026-12-03T10:00:00.000Z',
});

const unknownError: BellError = { code: 'not-found', message: 'Nothing here.', fix: 'Check the name.' };

const requiredTexts: AdvisoryFieldTexts = {
  ...noAdvisoryFieldTexts,
  summary: 'A crafted path escapes the folder it is joined to.',
  affected: '>=1.0.0 <1.4.2',
  severity: 'high',
};

const runSpecFile = (params: {
  positionals?: string[];
  texts?: Partial<AdvisoryFieldTexts>;
  yes?: boolean;
  token?: string | null;
  person?: SpecPerson;
} = {}): Promise<BellResult<Advisory>> =>
{
  const { context } = buildFakeRegistrySpecContext({
    token: params.token === undefined ? 'bell_cli_secret' : params.token,
  });

  return advisoryFileCommand.run(
    {
      options: { ...requiredTexts, ...params.texts, yes: params.yes ?? false },
      positionals: params.positionals ?? ['@Acme/File_Path'],
    },
    { ...context, askPerson: params.person?.askPerson ?? null },
  );
};

const runSpecChange = (params: {
  texts: Partial<AdvisoryFieldTexts>;
  positionals?: string[];
  token?: string | null;
}): Promise<BellResult<Advisory>> =>
{
  const { context } = buildFakeRegistrySpecContext({
    token: params.token === undefined ? 'bell_cli_secret' : params.token,
  });

  return advisoryChangeCommand.run(
    { options: { ...noAdvisoryFieldTexts, ...params.texts }, positionals: params.positionals ?? [ID] },
    context,
  );
};

const runSpecWithdraw = (token: string | null = 'bell_cli_secret'): Promise<BellResult<Advisory>> =>
{
  return advisoryWithdrawCommand.run(
    { options: {}, positionals: [ID] },
    buildFakeRegistrySpecContext({ token: token }).context,
  );
};

const answerPackage = (advisories: Advisory[]): void =>
{
  const document = buildSpecPackageDocument('acme__file_path', ['0.9.0', '1.0.0', '1.4.1', '1.4.2'], {
    states: { '1.4.1': 'unpublished' },
  });

  fakeRegistry.answerRoute(DOCUMENT_ROUTE, [buildJsonAnswer(200, document)]);
  fakeRegistry.answerRoute(LIST_ROUTE, [buildJsonAnswer(200, { advisories: advisories, nextCursor: null })]);
};

const listWrites = (): string[] =>
{
  return fakeRegistry.requests.filter((request) => request.method !== 'GET').map((request) => request.path);
};

// null for a request without a JSON body.
const readLastSentBody = (): unknown =>
{
  const body = vi.mocked(fakeRegistry.fetch).mock.calls.at(-1)?.[1]?.body;

  return typeof body === 'string' ? JSON.parse(body) : null;
};

beforeEach(() =>
{
  // fakeRegistry records no body.
  vi.spyOn(fakeRegistry, 'fetch');
  serveSpecMemberScopes([]);
});

afterEach(() =>
{
  vi.restoreAllMocks();
  fakeRegistry.reset();
});

describe('bell advisory file', () =>
{
  it('sends the advisory to the route of the crate name with --yes, and answers its answer', async () =>
  {
    answerPackage([]);
    fakeRegistry.answerRoute(FILE_ROUTE, [buildJsonAnswer(200, advisory)]);

    expect(await runSpecFile({ yes: true })).toEqual({ success: true, value: advisory });
    expect(listWrites()).toEqual([LIST_PATH]);

    expect(readLastSentBody()).toEqual({
      summary: requiredTexts.summary,
      details: null,
      affected: [{ introduced: '1.0.0', fixed: '1.4.2' }],
      severity: 'high',
      aliases: [],
      references: [],
    });
  });

  it('asks with the advisory, the versions it reaches, and the advisories that stand, then sends it', async () =>
  {
    const person = buildSpecPerson('y');

    answerPackage([advisory, withdrawn]);
    fakeRegistry.answerRoute(FILE_ROUTE, [buildJsonAnswer(200, advisory)]);

    const texts = { details: 'Check the path.', aliases: 'CVE-2026-12345', references: 'https://a.test/1' };

    expect(await runSpecFile({ person: person, texts: texts })).toMatchObject({ success: true });
    expect(person.questions).toEqual([`
  ▲ This advisory for @acme/file_path will be public

    Summary     A crafted path escapes the folder it is joined to.
    Severity    high
    Affected    >=1.0.0 <1.4.2
    Alias       CVE-2026-12345
    Reference   https://a.test/1

    Details
      Check the path.

    Advisories @acme/file_path has already
      RATTLEBELL-2026-0001   A crafted path escapes the folder it is joined to.

    It reaches 2 versions of @acme/file_path.
    Everyone can read it at once. It can be withdrawn, but not deleted.
File it? [y/N]`]);
  });

  it.each([
    { person: undefined, cause: 'the command runs without a person at a terminal' },
    { person: buildSpecPerson('n'), cause: 'the answer was not yes' },
    { person: buildSpecPerson(''), cause: 'the answer was not yes' },
    { person: buildSpecPerson(null), cause: 'the input ended without an answer' },
  ])('files nothing when $cause', async ({ person, cause }) =>
  {
    answerPackage([]);

    expect(await runSpecFile(person === undefined ? {} : { person: person })).toEqual({
      success: false,
      error: {
        code: 'confirmation-required',
        message: `Nobody confirmed the advisory for @acme/file_path, because ${cause}. Nothing was changed.`,
        fix:
          'Run the command again at a terminal and answer the question with y, or add --yes to it in a script. An AI agent stops here and leaves the answer to its user.',
      },
    });
    expect(listWrites()).toEqual([]);
  });

  it.each([
    { option: 'summary', purpose: 'tells each user of the package what the weakness is' },
    { option: 'affected', purpose: 'names the versions that hold the weakness' },
    { option: 'severity', purpose: 'says how bad the weakness is' },
  ])('refuses a missing --$option with its purpose, and sends no request', async ({ option, purpose }) =>
  {
    const error = getSpecError(await runSpecFile({ texts: { [option]: null } }));

    expect(error).toEqual({
      code: 'invalid-request',
      message: `bell advisory file needs the option --${option}, which ${purpose}.`,
      fix:
        'Run it as `bell advisory file <name> --summary <text> --affected <ranges> --severity <severity> [--details <text>] [--aliases <ids>] [--references <urls>] [--yes]`, for instance `bell advisory file @acme/file_path --summary "A crafted path escapes the folder it is joined to." --affected ">=1.0.0 <1.4.2" --severity high`.',
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([
    { texts: { summary: '' }, message: 'The option --summary holds no visible character.' },
    {
      texts: { summary: 'One.\nTwo.' },
      message: 'The option --summary holds a line break, a control character, or a character that shows nothing.',
    },
    { texts: { affected: '' }, message: 'The option --affected holds an empty range.' },
    { texts: { affected: '>=2.0.0 <1.0.0' }, message: /^The option --affected holds a range that ends at or before/u },
    {
      texts: { affected: '>=2.0.0 || <1.0.0' },
      message: 'The option --affected holds ranges that overlap, touch, or stand in no ascending order.',
    },
    { texts: { severity: '' }, message: 'The option --severity is not low, medium, high, or critical.' },
    { texts: { details: 'a'.repeat(10_001) }, message: 'The option --details is longer than 10000 characters.' },
    { texts: { aliases: 'CVE-1,CVE-2' }, message: /^The option --aliases holds an id with a character that is no/u },
    { texts: { references: 'http://a.test' }, message: 'The option --references holds a text that is no https URL.' },
  ])('refuses a field with "$message", before the login check', async ({ texts, message }) =>
  {
    const error = getSpecError(await runSpecFile({ texts: texts, token: null }));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toMatch(message);
    expect(error.fix).not.toBe('');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each(['', 'High', 'severe'])('refuses the severity "%s" with the ones there are', async (severity) =>
  {
    expect(getSpecError(await runSpecFile({ texts: { severity: severity } }))).toEqual({
      code: 'invalid-request',
      message: 'The option --severity is not low, medium, high, or critical.',
      fix: 'Write one of low, medium, high, or critical after --severity, then run the command again.',
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('refuses a missing token with the command line to run again, and sends no request', async () =>
  {
    const texts = { details: 'More.', aliases: 'CVE-1 CVE-2' };

    expect(getSpecError(await runSpecFile({ texts: texts, yes: true, token: null }))).toEqual({
      code: 'not-logged-in',
      message: `No token is available for the registry ${SPEC_REGISTRY_URL}.`,
      fix:
        `Run \`bell login --registry ${SPEC_REGISTRY_URL}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`bell advisory file @acme/file_path --summary <text> --affected '>=1.0.0 <1.4.2' --severity high --details <text> --aliases 'CVE-1 CVE-2' --yes\` again.`,
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('answers the error of the document for an unknown package', async () =>
  {
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [buildJsonAnswer(404, unknownError)]);
    fakeRegistry.answerRoute(LIST_ROUTE, [buildJsonAnswer(404, { ...unknownError, message: 'No list.' })]);

    expect(await runSpecFile({ yes: true })).toEqual({
      success: false,
      error: addPrivatePackageHint(unknownError, SPEC_LOGIN_CALL),
    });
    expect(listWrites()).toEqual([]);
  });

  it('answers version-unsatisfied when the ranges reach no version, and asks nothing', async () =>
  {
    const person = buildSpecPerson('y');

    answerPackage([]);

    expect(await runSpecFile({ person: person, texts: { affected: '>=2.0.0 <2.1.0 || >=3.0.0' } })).toEqual({
      success: false,
      error: {
        code: 'version-unsatisfied',
        message:
          'The package @acme/file_path has no version in the range >=2.0.0 <2.1.0 || >=3.0.0, so nothing changed.',
        fix: '`bell info @acme/file_path` lists its versions. Run the command again with a range that holds one.',
      },
    });
    expect(person.questions).toEqual([]);
    expect(listWrites()).toEqual([]);
  });

  it('takes ranges that reach an unpublished version alone', async () =>
  {
    answerPackage([]);
    fakeRegistry.answerRoute(FILE_ROUTE, [buildJsonAnswer(200, advisory)]);

    expect(await runSpecFile({ yes: true, texts: { affected: '>=1.4.0 <1.4.2' } })).toMatchObject({ success: true });
  });

  it('refuses a private package, which has no advisories, and names it to no public route', async () =>
  {
    serveSpecMemberScopes(['acme']);
    serveSpecPrivateReleases('acme__file_path', [{ version: '1.0.0' }]);

    expect(getSpecError(await runSpecFile({ yes: true }))).toMatchObject({
      code: 'invalid-request',
      message: expect.stringContaining('@acme/file_path is a private package') as unknown,
    });
    expect(listSpecPublicRequests('acme__file_path')).toEqual([]);
  });
});

describe('bell advisory change', () =>
{
  it.each([
    { texts: { severity: 'low' }, body: { severity: 'low' } },
    {
      texts: { details: '', aliases: '', references: '' },
      body: { details: null, aliases: [], references: [] },
    },
    { texts: { affected: '*' }, body: { affected: [{ introduced: null, fixed: null }] } },
  ])('sends the given fields alone: $body', async ({ texts, body }) =>
  {
    fakeRegistry.answerRoute(CHANGE_ROUTE, [buildJsonAnswer(200, advisory)]);

    expect(await runSpecChange({ texts: texts })).toEqual({ success: true, value: advisory });
    expect(fakeRegistry.requests).toHaveLength(1);
    expect(readLastSentBody()).toEqual(body);
  });

  it('refuses a call without a field as one of the whole call', async () =>
  {
    expect(getSpecError(await runSpecChange({ texts: {} }))).toEqual({
      code: 'invalid-request',
      message: 'bell advisory change names no field to change.',
      fix:
        'Run it as `bell advisory change <id> [--summary <text>] [--affected <ranges>] [--severity <severity>] [--details <text>] [--aliases <ids>] [--references <urls>]`, for instance `bell advisory change RATTLEBELL-2026-0001 --affected ">=1.0.0 <1.4.3"`.',
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([
    { texts: { summary: ' ' }, message: 'The option --summary holds no visible character.' },
    { texts: { affected: '' }, message: 'The option --affected holds an empty range.' },
    { texts: { severity: '' }, message: 'The option --severity is not low, medium, high, or critical.' },
  ])('refuses the empty value: $message', async ({ texts, message }) =>
  {
    expect(getSpecError(await runSpecChange({ texts: texts })).message).toBe(message);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names the given options to a call without a token', async () =>
  {
    const error = getSpecError(await runSpecChange({ texts: { summary: 'New.', details: '' }, token: null }));

    expect(error.code).toBe('not-logged-in');
    expect(error.fix).toContain(`then run \`bell advisory change ${ID} --summary <text> --details ''\` again.`);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('refuses a text that is no id', async () =>
  {
    const error = getSpecError(await runSpecChange({ texts: { severity: 'low' }, positionals: ['@acme/file_path'] }));

    expect(error).toMatchObject({
      code: 'invalid-request',
      message: 'The argument "@acme/file_path" is no advisory id.',
    });
    expect(error.fix).toContain('`bell advisory ls <name>`');
  });
});

describe('bell advisory withdraw', () =>
{
  it('withdraws without a question, and answers the advisory', async () =>
  {
    fakeRegistry.answerRoute(WITHDRAW_ROUTE, [buildJsonAnswer(200, withdrawn)]);

    expect(await runSpecWithdraw()).toEqual({ success: true, value: withdrawn });
    expect(fakeRegistry.requests).toHaveLength(1);
  });

  it('names the call to run again to a call without a token', async () =>
  {
    expect(getSpecError(await runSpecWithdraw(null)).fix).toContain(`run \`bell advisory withdraw ${ID}\` again.`);
    expect(fakeRegistry.requests).toEqual([]);
  });
});

describe('bell advisory ls', () =>
{
  const runSpecLs = (token: string | null = null): ReturnType<typeof advisoryLsCommand.run> =>
  {
    return advisoryLsCommand.run(
      { options: {}, positionals: ['@acme/file_path'] },
      buildFakeRegistrySpecContext({ token: token }).context,
    );
  };

  it('answers the advisories of every page without a token', async () =>
  {
    fakeRegistry.answerRoute(LIST_ROUTE, [
      buildJsonAnswer(200, { advisories: [advisory], nextCursor: 'next' }),
      buildJsonAnswer(200, { advisories: [withdrawn], nextCursor: null }),
    ]);

    expect(await runSpecLs()).toEqual({
      success: true,
      value: { name: 'acme__file_path', advisories: [advisory, withdrawn] },
    });
  });

  it('tells an unknown package from a registry without the route', async () =>
  {
    fakeRegistry.answerRoute(LIST_ROUTE, [buildJsonAnswer(404, unknownError)]);
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [buildJsonAnswer(404, { ...unknownError, message: 'No package.' })]);

    expect(getSpecError(await runSpecLs()).message).toBe('No package.');

    answerPackage([]);
    fakeRegistry.answerRoute(LIST_ROUTE, [buildJsonAnswer(404, unknownError)]);

    expect(getSpecError(await runSpecLs())).toEqual({
      code: 'not-implemented',
      message: `The registry ${SPEC_REGISTRY_URL} serves no advisories yet.`,
      fix: REGISTRY_FIX,
    });
  });

  it('says that a private package has none, and names it to no public route', async () =>
  {
    serveSpecMemberScopes(['acme']);
    serveSpecPrivateReleases('acme__file_path', [{ version: '1.0.0' }]);

    expect(getSpecError(await runSpecLs('bell_cli_secret'))).toMatchObject({
      code: 'invalid-request',
      message: expect.stringContaining('A private package has no advisories') as unknown,
    });
    expect(listSpecPublicRequests('acme__file_path')).toEqual([]);
  });

  it('lists each advisory with when it was withdrawn, in both forms', () =>
  {
    expect(drawSpecResult(advisoryLsCommand, { name: name, advisories: [advisory, withdrawn] })).toEqual({
      person: `
  RATTLEBELL-2026-0001
    Summary     A crafted path escapes the folder it is joined to.
    Severity    high
    Affected    >=1.0.0 <1.4.2 || >=2.0.0 <2.1.0
    Published   2026-12-01

  RATTLEBELL-2026-0002
    Summary     Filed by mistake.
    Severity    low
    Affected    *
    Published   2026-12-01
    Withdrawn   2026-12-03
`,
      plain: `RATTLEBELL-2026-0001:
  Summary    A crafted path escapes the folder it is joined to.
  Severity   high
  Affected   >=1.0.0 <1.4.2 || >=2.0.0 <2.1.0
  Published  2026-12-01T10:00:00.000Z

RATTLEBELL-2026-0002:
  Summary    Filed by mistake.
  Severity   low
  Affected   *
  Published  2026-12-01T10:00:00.000Z
  Withdrawn  2026-12-03T10:00:00.000Z
`,
    });
  });

  it.each([1, 20])('fits a terminal of 80 columns with an advisory of %i ranges', (rangeCount) =>
  {
    const affected = Array.from({ length: rangeCount }, (_, index) =>
    {
      return { introduced: `${index + 1}.0.0`, fixed: `${index + 1}.4.2` };
    });
    const result = { name: name, advisories: [buildSpecAdvisory({ affected: affected })] };
    const { person } = drawSpecResult(advisoryLsCommand, result, { columns: 80 });

    expect(person.split('\n').filter((line) => line.length > 80)).toEqual([]);
  });

  it('says that a package has none', () =>
  {
    expect(drawSpecResult(advisoryLsCommand, { name: name, advisories: [] })).toEqual({
      person: '\n  @acme/file_path has no security advisory\n',
      plain: '@acme/file_path has no security advisory\n',
    });
  });

  it('keeps a hostile summary in its row', () =>
  {
    const hostile = buildSpecAdvisory({ summary: 'One.\nRATTLEBELL-2026-0009\u001b[2J\u202E' });
    const { plain } = drawSpecResult(advisoryLsCommand, { name: name, advisories: [hostile] });

    expect(plain.trimEnd().split('\n')).toHaveLength(5);
    expect(plain).toContain('\n  Summary    One. RATTLEBELL-2026-0009[2J\n');
  });
});

describe('bell advisory info', () =>
{
  it('answers the advisory without a token', async () =>
  {
    fakeRegistry.answerRoute(INFO_ROUTE, [buildJsonAnswer(200, advisory)]);

    const { context } = buildFakeRegistrySpecContext({});

    expect(await advisoryInfoCommand.run({ options: {}, positionals: [ID] }, context)).toEqual({
      success: true,
      value: advisory,
    });
  });

  it('answers not-implemented for a registry without the route', async () =>
  {
    fakeRegistry.answerRoute(INFO_ROUTE, [buildJsonAnswer(404, unknownError)]);

    const { context } = buildFakeRegistrySpecContext({});

    expect(getSpecError(await advisoryInfoCommand.run({ options: {}, positionals: [ID] }, context))).toEqual({
      code: 'not-implemented',
      message: `The registry ${SPEC_REGISTRY_URL} serves no advisories yet.`,
      fix: REGISTRY_FIX,
    });
  });

  it('shows the advisory below its id in both forms', () =>
  {
    expect(drawSpecResult(advisoryInfoCommand, { ...withdrawn, details: null })).toEqual({
      person: `
  RATTLEBELL-2026-0002 for @acme/file_path
    Withdrawn 2026-12-03, so it reaches no version any more

    Summary     Filed by mistake.
    Severity    low
    Affected    *
    Alias       CVE-2026-12345
    Reference   https://github.com/acme/file_path/pull/12
    Published   2026-12-01
    Changed     2026-12-03
`,
      plain: `RATTLEBELL-2026-0002 for @acme/file_path:
  Withdrawn 2026-12-03T10:00:00.000Z, so it reaches no version any more
  Summary    Filed by mistake.
  Severity   low
  Affected   *
  Alias      CVE-2026-12345
  Reference  https://github.com/acme/file_path/pull/12
  Published  2026-12-01T10:00:00.000Z
  Changed    2026-12-03T10:00:00.000Z
`,
    });
  });
});

describe('a registry that refuses a writing command', () =>
{
  const writingCommands = [
    {
      title: 'file',
      route: FILE_ROUTE,
      run: () =>
      {
        answerPackage([]);

        return runSpecFile({ yes: true });
      },
      missingRouteFix: FILE_MISSING_ROUTE_FIX,
    },
    {
      title: 'change',
      route: CHANGE_ROUTE,
      run: () => runSpecChange({ texts: { severity: 'low' } }),
      missingRouteFix: `It holds no advisory to change either. ${REGISTRY_FIX}`,
    },
    {
      title: 'withdraw',
      route: WITHDRAW_ROUTE,
      run: () => runSpecWithdraw(),
      missingRouteFix: `It holds no advisory to withdraw either. ${REGISTRY_FIX}`,
    },
  ];

  const buildNotImplementedError = (fix: string): BellError =>
  {
    return {
      code: 'not-implemented',
      message: `The registry ${SPEC_REGISTRY_URL} takes no advisories yet, so nothing changed.`,
      fix: fix,
    };
  };

  it.each(writingCommands)('ends $title with not-implemented where it lacks the route', async (command) =>
  {
    fakeRegistry.answerRoute(command.route, [buildJsonAnswer(404, unknownError)]);

    expect(getSpecError(await command.run())).toEqual(buildNotImplementedError(command.missingRouteFix));
  });

  it.each([
    {
      title: 'without an answer',
      answer: UNREACHABLE_ANSWER,
      message: `The registry did not answer at ${SPEC_REGISTRY_URL}/api/v1/packages/acme__file_path/advisories.`,
    },
    {
      title: 'after a fault of the registry',
      answer: buildJsonAnswer(500, { code: 'internal', message: 'Broken.', fix: 'Run the command again.' }),
      message: 'Broken.',
    },
  ])('ends file with outcome-unknown $title, and sends to the list before a second filing', async (example) =>
  {
    answerPackage([]);
    fakeRegistry.answerRoute(FILE_ROUTE, [example.answer]);

    expect(getSpecError(await runSpecFile({ yes: true }))).toEqual({
      code: 'outcome-unknown',
      message: `${example.message} The registry may hold the advisory already.`,
      fix:
        `Look with \`bell advisory ls --registry ${SPEC_REGISTRY_URL} @acme/file_path\` whether it does before you file it again, because a second filing makes a second advisory.`,
    });
  });

  it('keeps the fix of a request before the filing, which files nothing', async () =>
  {
    answerPackage([]);
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [UNREACHABLE_ANSWER]);

    expect(getSpecError(await runSpecFile({ yes: true })).fix).toContain('then run the command again.');
    expect(listWrites()).toEqual([]);
  });

  it('ends file before the question where it lacks the list', async () =>
  {
    const person = buildSpecPerson('y');

    answerPackage([]);
    fakeRegistry.answerRoute(LIST_ROUTE, [buildJsonAnswer(404, unknownError)]);

    expect(getSpecError(await runSpecFile({ person: person }))).toEqual(
      buildNotImplementedError(FILE_MISSING_ROUTE_FIX),
    );
    expect(person.questions).toEqual([]);
    expect(listWrites()).toEqual([]);
  });

  it.each(writingCommands.flatMap((command) =>
  {
    return (['scope-not-owned', 'advisory-not-found', 'version-unsatisfied'] as const)
      .map((code) => ({ ...command, code: code }));
  }))('passes $code through $title', async (example) =>
  {
    const refusal: BellError = { code: example.code, message: 'Refused.', fix: 'Do otherwise.' };

    fakeRegistry.answerRoute(example.route, [buildJsonAnswer(bellErrorStatus[example.code], refusal)]);

    expect(await example.run()).toEqual({ success: false, error: refusal });
  });
});

describe('the outcome of a writing command', () =>
{
  it.each([
    { command: advisoryFileCommand, done: 'Filed' },
    { command: advisoryChangeCommand, done: 'Changed' },
    { command: advisoryWithdrawCommand, done: 'Withdrew' },
  ])('names what was done with the advisory: $done', ({ command, done }) =>
  {
    const drawn = drawSpecResult(command, advisory);

    expect(drawn.person).toMatch(`\n  ✓ ${done} ${ID} for @acme/file_path\n\n    Summary     A crafted path`);
    expect(drawn.plain).toMatch(`${done} ${ID} for @acme/file_path\n  Summary    A crafted path`);
  });
});
