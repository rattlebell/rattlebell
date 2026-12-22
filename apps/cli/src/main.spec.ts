import { describe, expect, it, vi } from 'vitest';

import type { CommandDescription } from '@rattlebell/contract/commands';
import type { Version } from '@rattlebell/contract/versions';

import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandContext, CommandEntry, CommandImplementation, ReportCommandEvent } from './command.ts';
import type { RecordedTerminalOutput } from './testing/terminal-output.ts';
import type { FakeUpdateNoticeSources } from './testing/update-notice-sources.ts';
import type { UpdateCheck } from './update-notice/rules.ts';

import { toCommandEntry } from './command.ts';
import { createCredentialsStore } from './lib/credentials.ts';
import { createPackageStore } from './lib/store.ts';
import { buildProcessContext, loadRegistryToken, runBell } from './main.ts';
import { buildSpecCommandContextFromFetch } from './testing/command-context.ts';
import { buildHeadlessTerminalOutput, buildRecordedTerminalOutput } from './testing/terminal-output.ts';
import { buildFakeUpdateNoticeSources } from './testing/update-notice-sources.ts';

type GreetResult = {
  greeting: string;
  registryUrl: string;
};

const greetDescription = {
  alias: 'hi',
  summary: 'Greet each name.',
  usage: 'bell greet [--loud] [--polite | --no-polite] [--salutation <word>] <name>...',
  options: {
    loud: { type: 'boolean', default: false, description: 'Greet in capitals.' },
    polite: {
      type: 'boolean',
      default: null,
      description: 'Greet politely.',
      negatedDescription: 'Greet bluntly.',
    },
    salutation: { type: 'string', default: null, valueName: 'word', description: 'The word before the names.' },
  },
  allowPositionals: true,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const teamGreetDescription = { ...greetDescription, alias: null } as const satisfies CommandDescription;

const greetImplementation: CommandImplementation<typeof greetDescription.options, GreetResult> = {
  run: (input, context) =>
  {
    context.report({ kind: 'notice', text: 'Greeting.' });

    if (input.positionals.includes('nobody'))
    {
      return Promise.resolve({
        success: false,
        error: { code: 'not-found', message: 'There is nobody to greet.', fix: 'Pass a name to bell greet.' },
      });
    }

    const greeting = `Hello, ${input.positionals.join(' and ')}.`;

    return Promise.resolve({
      success: true,
      value: { greeting: input.options.loud ? greeting.toUpperCase() : greeting, registryUrl: context.registryUrl },
    });
  },
  text: (result) =>
  {
    return result.greeting;
  },
};

const pingDescription = {
  alias: null,
  summary: 'Answer with nothing.',
  usage: 'bell ping',
  options: {},
  allowPositionals: false,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const pingImplementation: CommandImplementation<typeof pingDescription.options, null> = {
  run: () =>
  {
    return Promise.resolve({ success: true, value: null });
  },
  text: () =>
  {
    return '';
  },
};

const waitDescription = {
  alias: null,
  summary: 'Wait, or with the argument forever break.',
  usage: 'bell wait [forever]',
  options: {},
  allowPositionals: true,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const waitImplementation: CommandImplementation<typeof waitDescription.options, null> = {
  run: (input, context) =>
  {
    context.report({ kind: 'activity', label: 'Waiting', progress: null });
    context.report({ kind: 'notice', text: 'Still waiting.' });

    if (input.positionals.includes('forever'))
    {
      throw new Error('The wait broke.');
    }

    return Promise.resolve({ success: true, value: null });
  },
  text: () =>
  {
    return 'Waited.';
  },
};

const gradeDescription = {
  alias: null,
  summary: 'Answer with the grade given, which sets the exit status.',
  usage: 'bell grade <grade>',
  options: {},
  allowPositionals: true,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const gradeImplementation: CommandImplementation<typeof gradeDescription.options, { grade: number; }> = {
  run: (input) =>
  {
    return Promise.resolve({ success: true, value: { grade: Number(input.positionals[0]) } });
  },
  text: (result) =>
  {
    return `Graded ${result.grade}.`;
  },
  exitStatus: (result) =>
  {
    return result.grade;
  },
};

const specCommandEntries: CommandEntry[] = [
  toCommandEntry({ name: 'greet', description: greetDescription, implementation: greetImplementation }),
  toCommandEntry({ name: 'ping', description: pingDescription, implementation: pingImplementation }),
  toCommandEntry({ name: 'team greet', description: teamGreetDescription, implementation: greetImplementation }),
  toCommandEntry({ name: 'wait', description: waitDescription, implementation: waitImplementation }),
  toCommandEntry({ name: 'grade', description: gradeDescription, implementation: gradeImplementation }),
];

const buildSpecContext = (params: {
  env: Record<string, string>;
  registryUrl: string;
  report: ReportCommandEvent;
}): Promise<{ success: true; value: CommandContext; }> =>
{
  return Promise.resolve({
    success: true,
    value: buildSpecCommandContextFromFetch({
      cwd: '/project',
      env: params.env,
      registryUrl: params.registryUrl,
      fetch: fetch,
      store: createPackageStore('/nowhere/store'),
      report: params.report,
    }),
  });
};

type SpecRun = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

const SPEC_NOW = new Date('2026-12-21T12:00:00.000Z');
const NEWER_VERSION = versionSchema.parse('999.0.0');

// A check kept a moment ago, so a command reads it and asks npm nothing.
const newerVersionCheck: UpdateCheck = {
  checkedAt: SPEC_NOW.toISOString(),
  latestVersion: NEWER_VERSION,
  noticeShownAt: null,
};

// Sources that answer the kept check and an immediate empty answer of npm.
const buildSpecUpdateNoticeSources = (keptCheck: UpdateCheck | null): FakeUpdateNoticeSources =>
{
  return buildFakeUpdateNoticeSources({ kept: keptCheck, answer: Promise.resolve(null), now: SPEC_NOW });
};

const runSpecBell = async (
  argv: string[],
  env: Record<string, string> = {},
  keptCheck: UpdateCheck | null = null,
): Promise<SpecRun> =>
{
  const recorded = buildRecordedTerminalOutput();

  const exitCode = await runBell({
    argv: argv,
    env: env,
    commandEntries: specCommandEntries,
    output: recorded.output,
    screen: null,
    animationSeed: 0,
    buildContext: buildSpecContext,
    updateNotice: buildSpecUpdateNoticeSources(keptCheck).sources,
  });

  return { exitCode: exitCode, stdout: recorded.stdout.join(''), stderr: recorded.stderr.join('') };
};

const specScreen = { getColumns: () => 80, hasColors: false };

type StartedSpecRun = {
  recorded: RecordedTerminalOutput;
  updateNotice: FakeUpdateNoticeSources;
  exitCode: Promise<number>;
};

// A run still under way, after a command that named the newer version a moment ago.
const startSpecBellAfterNotice = (params: {
  argv: string[];
  env: Record<string, string>;
  screen: Parameters<typeof runBell>[0]['screen'];
  answer: Promise<Version | null>;
}): StartedSpecRun =>
{
  const recorded = buildRecordedTerminalOutput();
  const updateNotice = buildFakeUpdateNoticeSources({
    kept: { ...newerVersionCheck, noticeShownAt: SPEC_NOW.toISOString() },
    answer: params.answer,
    now: SPEC_NOW,
  });
  const exitCode = runBell({
    argv: params.argv,
    env: params.env,
    commandEntries: specCommandEntries,
    output: recorded.output,
    screen: params.screen,
    animationSeed: 0,
    buildContext: buildSpecContext,
    updateNotice: updateNotice.sources,
  });

  return { recorded: recorded, updateNotice: updateNotice, exitCode: exitCode };
};

// A run whose stdout and stderr show on one terminal; answers the rows of its screen, also when the command throws.
const runSpecBellOnScreen = async (
  argv: string[],
  env: Record<string, string> = {},
  keptCheck: UpdateCheck | null = null,
): Promise<string[]> =>
{
  const terminal = buildHeadlessTerminalOutput({ columns: 80, hasColors: true });

  await runBell({
    argv: argv,
    env: env,
    commandEntries: specCommandEntries,
    output: terminal.output,
    screen: terminal.screen,
    animationSeed: 0,
    buildContext: buildSpecContext,
    updateNotice: buildSpecUpdateNoticeSources(keptCheck).sources,
  }).catch(() => null);

  return terminal.readScreenRows();
};

const parseJsonOutcome = (run: SpecRun): unknown =>
{
  return JSON.parse(run.stdout);
};

describe('runBell', () =>
{
  it('runs the command by name and writes its text and its events for a human', async () =>
  {
    const run = await runSpecBell(['greet', 'ada']);

    expect(run).toEqual({ exitCode: 0, stdout: 'Hello, ada.\n', stderr: 'Greeting.\n' });
  });

  it('shows the notice of a newer bell as the last line on a terminal', async () =>
  {
    const rows = await runSpecBellOnScreen(['greet', 'ada'], {}, newerVersionCheck);

    expect(rows.at(-1)).toContain('bell 999.0.0 is out');
  });

  it('shows no notice of a newer bell under --json, without a terminal, or in CI', async () =>
  {
    const jsonRows = await runSpecBellOnScreen(['--json', 'greet', 'ada'], {}, newerVersionCheck);
    const ciRows = await runSpecBellOnScreen(['greet', 'ada'], { CI: 'true' }, newerVersionCheck);
    const piped = await runSpecBell(['greet', 'ada'], {}, newerVersionCheck);

    expect(jsonRows.join('\n')).not.toContain('is out');
    expect(ciRows.join('\n')).not.toContain('is out');
    expect(piped.stderr).not.toContain('is out');
  });

  it('writes the version for --version before npm answers, then names the newer version', async () =>
  {
    const answer = Promise.withResolvers<Version | null>();
    const run = startSpecBellAfterNotice({
      argv: ['--version'],
      env: {},
      screen: specScreen,
      answer: answer.promise,
    });

    await vi.waitFor(() =>
    {
      expect(run.recorded.stdout).toEqual([expect.stringMatching(/^\d+\.\d+\.\d+\S*\n$/u)]);
    });

    expect(run.recorded.stderr).toEqual([]);

    answer.resolve(NEWER_VERSION);

    expect(await run.exitCode).toBe(0);
    expect(run.recorded.stdout).toHaveLength(1);
    expect(run.recorded.stderr).toEqual([expect.stringMatching(/^bell 999\.0\.0 is out, .*\n$/u)]);
  });

  it.each([
    { argv: ['--version'], env: { RATTLEBELL_UPDATE_NOTICE: 'off' }, screen: specScreen },
    { argv: ['--version'], env: { CI: 'true' }, screen: specScreen },
    { argv: ['--version'], env: {}, screen: null },
    { argv: ['--version', '--json'], env: {}, screen: specScreen },
    { argv: ['completion', '--version'], env: {}, screen: specScreen },
  ])('asks npm nothing and names no newer version for $argv with $env on the screen $screen', async (testCase) =>
  {
    const run = startSpecBellAfterNotice({
      argv: testCase.argv,
      env: testCase.env,
      screen: testCase.screen,
      answer: Promise.resolve(NEWER_VERSION),
    });

    expect(await run.exitCode).toBe(0);
    expect(run.updateNotice.requests).toEqual([]);
    expect(run.recorded.stderr).toEqual([]);
  });

  it('asks npm nothing for another command within the interval', async () =>
  {
    const run = startSpecBellAfterNotice({
      argv: ['greet', 'ada'],
      env: {},
      screen: specScreen,
      answer: Promise.resolve(NEWER_VERSION),
    });

    expect(await run.exitCode).toBe(0);
    expect(run.updateNotice.requests).toEqual([]);
    expect(run.recorded.stderr).toEqual(['Greeting.\n']);
  });

  it('writes an activity as a line of its own where no terminal shows stderr', async () =>
  {
    const run = await runSpecBell(['wait']);

    expect(run).toEqual({ exitCode: 0, stdout: 'Waited.\n', stderr: 'Waiting\nStill waiting.\n' });
  });

  it('shows an activity on a terminal as a line that passes, and leaves the notice and the outcome', async () =>
  {
    expect(await runSpecBellOnScreen(['wait'])).toEqual(['Still waiting.', 'Waited.']);
  });

  it.each([{ RATTLEBELL_ANIMATION: 'off' }, { CI: 'true' }, { TERM: 'dumb' }])(
    'keeps the line of an activity on a terminal with %o',
    async (env) =>
    {
      expect(await runSpecBellOnScreen(['wait'], env)).toEqual(['Waiting', 'Still waiting.', 'Waited.']);
    },
  );

  it('erases the line of an activity when the command throws, and passes the error on', async () =>
  {
    const recorded = buildRecordedTerminalOutput();
    const running = runBell({
      argv: ['wait', 'forever'],
      env: {},
      commandEntries: specCommandEntries,
      output: recorded.output,
      screen: specScreen,
      animationSeed: 0,
      buildContext: buildSpecContext,
      updateNotice: buildSpecUpdateNoticeSources(null).sources,
    });

    await expect(running).rejects.toThrow('The wait broke.');
    expect(recorded.stderr.at(-1)).toBe('\r\x1b[K');
    expect(await runSpecBellOnScreen(['wait', 'forever'])).toEqual(['Still waiting.']);
  });

  it('parses the options of the command', async () =>
  {
    const run = await runSpecBell(['greet', '--loud', 'ada', 'alan']);

    expect(run.stdout).toBe('HELLO, ADA AND ALAN.\n');
  });

  it('writes the result and the events as JSON with --json', async () =>
  {
    const run = await runSpecBell(['--json', 'greet', 'ada']);

    expect(run.exitCode).toBe(0);
    expect(parseJsonOutcome(run)).toEqual({
      ok: true,
      result: { greeting: 'Hello, ada.', registryUrl: 'https://rattlebell.com' },
    });
    expect(JSON.parse(run.stderr)).toEqual({ kind: 'notice', text: 'Greeting.' });
  });

  it.each([2, 3])('exits with the status %i the command gives its result, and writes the result', async (grade) =>
  {
    const run = await runSpecBell(['grade', String(grade)]);
    const jsonRun = await runSpecBell(['--json', 'grade', String(grade)]);

    expect(run).toEqual({ exitCode: grade, stdout: `Graded ${grade}.\n`, stderr: '' });
    expect(jsonRun.exitCode).toBe(grade);
    expect(parseJsonOutcome(jsonRun)).toEqual({ ok: true, result: { grade: grade } });
  });

  it('writes an error of the command with its fix block and exits with 1', async () =>
  {
    const run = await runSpecBell(['greet', 'nobody']);

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toBe(`Greeting.
There is nobody to greet.

Fix prompt for an agent:
Pass a name to bell greet.
`);
  });

  it('refuses an unknown command as invalid-request with the usage in its fix', async () =>
  {
    const run = await runSpecBell(['wave', '--json']);

    expect(run.exitCode).toBe(1);
    expect(parseJsonOutcome(run)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request', message: '"wave" is not a command of bell.' },
    });
    expect(run.stdout).toContain('bell <command> [options]');
    expect(run.stdout).toContain('greet, ping');
  });

  it('runs a command of two words with the positionals after its name', async () =>
  {
    const run = await runSpecBell(['team', 'greet', '--loud', 'ada']);

    expect(run.stdout).toBe('HELLO, ADA.\n');
  });

  it('runs a command by its alias with the options and the positionals it takes by its name', async () =>
  {
    const byAlias = await runSpecBell(['hi', '--loud', 'ada', 'alan']);
    const byName = await runSpecBell(['greet', '--loud', 'ada', 'alan']);

    expect(byAlias).toEqual({ exitCode: 0, stdout: 'HELLO, ADA AND ALAN.\n', stderr: 'Greeting.\n' });
    expect(byAlias).toEqual(byName);
  });

  it('writes the help of the command for its alias with --help', async () =>
  {
    const byAlias = await runSpecBell(['hi', '--help']);
    const byName = await runSpecBell(['greet', '--help']);

    expect(byAlias).toEqual(byName);
  });

  it('refuses the first word of a command of two words alone or with an unknown second word', async () =>
  {
    const alone = await runSpecBell(['team', '--json']);
    const unknown = await runSpecBell(['team', 'wave', '--json']);

    expect(parseJsonOutcome(alone)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request', message: '"team" is not a command of bell.' },
    });
    expect(parseJsonOutcome(unknown)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request', message: '"team wave" is not a command of bell.' },
    });
    expect(unknown.stdout).toContain('greet, ping, team greet');
  });

  it('refuses an unknown option as invalid-request with the usage of the command in its fix', async () =>
  {
    const run = await runSpecBell(['greet', '--shout', 'ada', '--json']);

    expect(run.exitCode).toBe(1);
    expect(parseJsonOutcome(run)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(run.stdout).toContain(greetDescription.usage);
  });

  it('refuses positionals to a command that takes none', async () =>
  {
    const run = await runSpecBell(['ping', 'now', '--json']);

    expect(run.exitCode).toBe(1);
    expect(parseJsonOutcome(run)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request', message: 'bell ping takes no arguments, but got: now.' },
    });
  });

  it('writes nothing for a result whose text is empty', async () =>
  {
    const run = await runSpecBell(['ping']);

    expect(run).toEqual({ exitCode: 0, stdout: '', stderr: '' });
  });

  it('lists every command with --help and with no command at all', async () =>
  {
    const help = await runSpecBell(['--help']);
    const bare = await runSpecBell([]);

    expect(help.exitCode).toBe(0);
    expect(help.stdout).toMatch(/^Usage: bell <command> \[options\]/u);
    expect(help.stdout).toMatch(/greet, hi {3}Greet each name\./u);
    expect(help.stdout).toMatch(/ping {8}Answer with nothing\./u);
    expect(help.stdout).toMatch(/team greet {2}Greet each name\./u);
    expect(bare).toEqual(help);
  });

  it('writes the usage of a command without options with --help and runs nothing', async () =>
  {
    const run = await runSpecBell(['ping', '--help']);

    expect(run).toEqual({ exitCode: 0, stdout: 'Usage: bell ping\n\nAnswer with nothing.\n', stderr: '' });
  });

  it('writes the usage and the options of a command with --help, with each default and the --no- form of a switch', async () =>
  {
    const run = await runSpecBell(['greet', '--help']);

    expect(run).toEqual({
      exitCode: 0,
      stdout: `Usage: bell greet [--loud] [--polite | --no-polite] [--salutation <word>] <name>...
Alias: bell hi

Greet each name.

Options:
  --loud               Greet in capitals. Default: false.
  --polite             Greet politely.
  --no-polite          Greet bluntly.
  --salutation <word>  The word before the names.
`,
      stderr: '',
    });
  });

  it('lists the global options with their descriptions and defaults in --help', async () =>
  {
    const run = await runSpecBell(['--help']);

    expect(run.stdout).toContain(`Global options:
  --json            Print each event and the outcome as JSON. Default: false.
  --registry <url>  The registry, by default RATTLEBELL_REGISTRY or https://rattlebell.com.
  --help            Print the general help, or with a command its usage and its options. Default: false.
  --version         Print the version of bell, and name a newer one when npm holds it. Default: false.
`);
  });

  it('lists the variables of the environment in --help, their texts in one column', async () =>
  {
    const run = await runSpecBell(['--help']);

    expect(run.stdout).toContain(`Environment:
  RATTLEBELL_TOKEN          A token that stands before the stored login, for a run in CI.
  RATTLEBELL_REGISTRY       The registry, when --registry is left out.
  RATTLEBELL_HOME           The folder of the store, the toolchains, and the credentials, by default ~/.rattlebell.
  RATTLEBELL_ANIMATION      Set to off for plain lines on a terminal, in place of the animated line.
  RATTLEBELL_UPDATE_NOTICE  Set to off to stop the check for a newer bell and its notice.
  RATTLE_HOME               The folder of the Rattle tree that bell build and bell check use, before any pinned toolchain.
`);
  });

  it('takes the registry from --registry before RATTLEBELL_REGISTRY', async () =>
  {
    const fromEnvironment = await runSpecBell(['--json', 'greet', 'ada'], {
      RATTLEBELL_REGISTRY: 'http://localhost:3000/',
    });
    const fromOption = await runSpecBell(['--json', 'greet', 'ada', '--registry', 'https://registry.example.com'], {
      RATTLEBELL_REGISTRY: 'http://localhost:3000',
    });

    expect(parseJsonOutcome(fromEnvironment)).toMatchObject({ result: { registryUrl: 'http://localhost:3000' } });
    expect(parseJsonOutcome(fromOption)).toMatchObject({ result: { registryUrl: 'https://registry.example.com' } });
  });

  it.each(['ftp://registry.example.com', 'http://registry.example.com', 'not a url'])(
    'refuses the registry %s as invalid-request',
    async (registryUrl) =>
    {
      const run = await runSpecBell(['--json', 'greet', 'ada', '--registry', registryUrl]);

      expect(run.exitCode).toBe(1);
      expect(parseJsonOutcome(run)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    },
  );
});

describe('loadRegistryToken', () =>
{
  it('takes the token of RATTLEBELL_TOKEN before the stored one, and the stored one when it is unset or empty', async () =>
  {
    const credentials = {
      ...createCredentialsStore('/nowhere/credentials.json'),
      loadToken: () =>
      {
        return Promise.resolve({ success: true as const, value: 'bell_cli_stored' });
      },
    };
    const registryUrl = 'https://r.test';

    expect(
      await loadRegistryToken({
        env: { RATTLEBELL_TOKEN: 'bell_ci_environment' },
        credentials: credentials,
        registryUrl: registryUrl,
      }),
    ).toEqual({ success: true, value: 'bell_ci_environment' });
    expect(await loadRegistryToken({ env: {}, credentials: credentials, registryUrl: registryUrl })).toEqual({
      success: true,
      value: 'bell_cli_stored',
    });
    expect(
      await loadRegistryToken({ env: { RATTLEBELL_TOKEN: '' }, credentials: credentials, registryUrl: registryUrl }),
    ).toEqual({ success: true, value: 'bell_cli_stored' });
  });
});

describe('buildProcessContext', () =>
{
  it('carries the token of RATTLEBELL_TOKEN and the global fetch', async () =>
  {
    const context = await buildProcessContext({
      env: { RATTLEBELL_TOKEN: 'bell_ci_environment', RATTLEBELL_HOME: '/nowhere/rattlebell' },
      registryUrl: 'https://r.test',
      report: () => undefined,
    });

    if (!context.success)
    {
      throw new Error(context.error.message);
    }

    expect(context.value.token).toBe('bell_ci_environment');
    expect(context.value.fetch).toBe(fetch);
  });
});
