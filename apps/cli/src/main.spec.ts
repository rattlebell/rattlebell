import { homedir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { CommandDescription } from '@rattlebell/contract/commands';
import type { Version } from '@rattlebell/contract/versions';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecPackageDocumentFromVersions } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';

import type {
  AskPerson,
  CommandContext,
  CommandEntry,
  CommandImplementation,
  DocumentedCommandEvent,
  ProgramTerminal,
  ReportCommandEvent,
} from './command.ts';
import type { RunBellParams, SpecBellRun } from './testing/bell-run.ts';
import type { RecordedTerminalOutput } from './testing/terminal-output.ts';
import type { FakeUpdateNoticeSources } from './testing/update-notice-sources.ts';
import type { UpdateNoticeSources } from './update-notice/notice.ts';
import type { UpdateCheck } from './update-notice/rules.ts';

import { toCommandEntry } from './command.ts';
import { commands } from './commands/index.ts';
import { createCredentialsStore } from './lib/credentials.ts';
import { openRegistryAccess } from './lib/registry-access.ts';
import { createRegistryRecords } from './lib/registry-records.ts';
import { buildProcessContext, loadRegistryToken } from './main.ts';
import { buildNote, buildStatus } from './output/blocks.ts';
import { getSpecValue } from './testing/bell-result.ts';
import { runSpecBell, startSpecBell } from './testing/bell-run.ts';
import { buildSpecCommandContextFromFetch } from './testing/command-context.ts';
import { specLockedRelease } from './testing/compiler-release.ts';
import { buildIdleCommandEntry } from './testing/idle-command.ts';
import { createTemporaryFolder } from './testing/temporary-folder.ts';
import { buildHeadlessTerminalOutput, buildRecordedTerminalOutput } from './testing/terminal-output.ts';
import { buildFakeUpdateNoticeSources } from './testing/update-notice-sources.ts';

type GreetResult = {
  greeting: string;
  registryUrl: string;
};

const greetDescription = {
  group: 'project',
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

const greetImplementation: CommandImplementation<typeof greetDescription, GreetResult> = {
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
  blocks: (result) => [buildNote(result.greeting)],
};

const pingDescription = {
  group: 'machine',
  alias: null,
  summary: 'Answer with nothing.',
  usage: 'bell ping',
  options: {},
  allowPositionals: false,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const waitDescription = {
  group: 'project',
  alias: null,
  summary: 'Wait, or with the argument forever break.',
  usage: 'bell wait [forever]',
  options: {},
  allowPositionals: true,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const waitImplementation: CommandImplementation<typeof waitDescription, null> = {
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
  blocks: () => [buildStatus({ state: 'done', title: 'Waited' })],
};

const gradeDescription = {
  group: 'project',
  alias: null,
  summary: 'Answer with the grade given, which sets the exit status.',
  usage: 'bell grade <grade>',
  options: {},
  allowPositionals: true,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const gradeImplementation: CommandImplementation<typeof gradeDescription, { grade: number; }> = {
  run: (input) =>
  {
    return Promise.resolve({ success: true, value: { grade: Number(input.positionals[0]) } });
  },
  blocks: (result) => [buildNote(`Graded ${result.grade}.`)],
  exitStatus: (result) =>
  {
    return result.grade;
  },
};

const askDescription = {
  group: 'project',
  alias: null,
  summary: 'Ask a person, and answer what they typed.',
  usage: 'bell ask',
  options: {},
  allowPositionals: false,
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

const askImplementation: CommandImplementation<typeof askDescription, { answer: string | null; }> = {
  run: async (_, context) =>
  {
    const answer = context.askPerson === null
      ? null
      : await context.askPerson({ blocks: [], question: 'Who is there?' });

    return { success: true, value: { answer: answer } };
  },
  blocks: (result) => [buildNote(result.answer === null ? 'Nobody to ask.' : `Answered ${result.answer}.`)],
};

const playDescription = {
  group: 'project',
  alias: null,
  summary: 'Play a program.',
  usage: 'bell play [--loud] [<name> [<argument>...] | -- <argument>...]',
  options: {
    loud: { type: 'boolean', default: false, description: 'Play loudly.' },
  },
  allowPositionals: true,
  programArgumentsStart: 'first-argument-or-separator',
  guide: { title: 'Greeting', slug: 'greeting' },
  note: null,
} as const satisfies CommandDescription;

type PlayResult = {
  isLoud: boolean;
  names: string[];
  programArguments: string[];
};

const playImplementation: CommandImplementation<typeof playDescription, PlayResult> = {
  run: (input, context) =>
  {
    context.report({ kind: 'activity', label: 'Building', progress: null });
    context.programTerminal?.release();
    context.programTerminal?.writeLine('Listening on \x1b[2Ja port.');

    return Promise.resolve({
      success: true,
      value: {
        isLoud: input.options.loud,
        names: input.positionals,
        programArguments: input.programArguments,
      },
    });
  },
  blocks: () => [],
};

const specCommandEntries: CommandEntry[] = [
  toCommandEntry({ name: 'greet', description: greetDescription, implementation: greetImplementation }),
  buildIdleCommandEntry('ping', pingDescription),
  toCommandEntry({ name: 'team greet', description: teamGreetDescription, implementation: greetImplementation }),
  toCommandEntry({ name: 'wait', description: waitDescription, implementation: waitImplementation }),
  toCommandEntry({ name: 'grade', description: gradeDescription, implementation: gradeImplementation }),
  toCommandEntry({ name: 'ask', description: askDescription, implementation: askImplementation }),
  toCommandEntry({ name: 'play', description: playDescription, implementation: playImplementation }),
];

const buildSpecContext = (params: {
  env: Record<string, string>;
  registryUrl: string;
  report: ReportCommandEvent;
  askPerson: AskPerson | null;
  programTerminal: ProgramTerminal | null;
}): Promise<{ success: true; value: CommandContext; }> =>
{
  const context = buildSpecCommandContextFromFetch({
    cwd: '/project',
    env: params.env,
    registryUrl: params.registryUrl,
    fetch: fetch,
    report: params.report,
  });

  return Promise.resolve({
    success: true,
    value: { ...context, askPerson: params.askPerson, programTerminal: params.programTerminal },
  });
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
const buildSpecUpdateNoticeSources = (keptCheck: UpdateCheck | null): UpdateNoticeSources =>
{
  return buildFakeUpdateNoticeSources({ kept: keptCheck, answer: Promise.resolve(null), now: SPEC_NOW }).sources;
};

const buildScreens = (screen: RunBellParams['screens']['stderr']): RunBellParams['screens'] =>
{
  return { stdout: screen, stderr: screen };
};

// What every run of this spec shares.
const specBell = { commandEntries: specCommandEntries, buildContext: buildSpecContext };

const runSpecCommand = (argv: string[], env: Record<string, string> = {}): Promise<SpecBellRun> =>
{
  return runSpecBell({ ...specBell, argv: argv, env: env });
};

// A run with the commands bell ships in place of those of this spec.
const runShippedCommand = (argv: string[]): Promise<SpecBellRun> =>
{
  return runSpecBell({ ...specBell, commandEntries: commands, argv: argv });
};

const specScreen = { getColumns: () => 80, hasColors: false };

type StartedSpecRun = {
  recorded: RecordedTerminalOutput;
  updateNotice: FakeUpdateNoticeSources;
  exitStatus: Promise<number>;
};

// A run still under way, after a command that named the newer version a moment ago.
const startSpecBellAfterNotice = (params: {
  argv: string[];
  env: Record<string, string>;
  screen: typeof specScreen | null;
  answer: Promise<Version | null>;
}): StartedSpecRun =>
{
  const recorded = buildRecordedTerminalOutput();
  const updateNotice = buildFakeUpdateNoticeSources({
    kept: { ...newerVersionCheck, noticeShownAt: SPEC_NOW.toISOString() },
    answer: params.answer,
    now: SPEC_NOW,
  });
  const exitStatus = startSpecBell({
    ...specBell,
    argv: params.argv,
    env: params.env,
    output: recorded.output,
    screens: { stdout: null, stderr: params.screen },
    updateNotice: updateNotice.sources,
  });

  return { recorded: recorded, updateNotice: updateNotice, exitStatus: exitStatus };
};

// A run whose stdout and stderr show on one terminal; answers the rows of its screen, also when the command throws.
const runSpecBellOnScreen = async (
  params: Partial<RunBellParams> & { argv: string[]; keptCheck?: UpdateCheck; },
): Promise<string[]> =>
{
  const { keptCheck, ...runParams } = params;
  const terminal = buildHeadlessTerminalOutput({ columns: 80, hasColors: true });

  await startSpecBell({
    ...specBell,
    updateNotice: buildSpecUpdateNoticeSources(keptCheck ?? null),
    ...runParams,
    output: terminal.output,
    screens: buildScreens(terminal.screen),
  }).catch(() => null);

  return terminal.readScreenRows();
};

const parseJsonOutcome = (run: SpecBellRun): unknown =>
{
  return JSON.parse(run.stdout);
};

describe('runBell', () =>
{
  it('runs the command by name and writes its text and its events for a human', async () =>
  {
    const run = await runSpecCommand(['greet', 'ada']);

    expect(run).toEqual({ exitStatus: 0, stdout: 'Hello, ada.\n', stderr: 'Greeting.\n' });
  });

  it('shows the notice of a newer bell as the last line on a terminal', async () =>
  {
    const rows = await runSpecBellOnScreen({ argv: ['greet', 'ada'], keptCheck: newerVersionCheck });

    expect(rows.at(-1)).toContain('bell 999.0.0 is out');
  });

  it.each([
    { description: 'standalone binary', pattern: /^ {2}bell \d+\.\d+\.\d+\S*, standalone binary$/u },
    { description: null, pattern: /^ {2}bell \d+\.\d+\.\d+[^\s,]*$/u },
  ])('names the install $description behind the version for a person', async (testCase) =>
  {
    const rows = await runSpecBellOnScreen({
      argv: ['--version'],
      install: { description: testCase.description, updateText: '' },
    });

    expect(rows).toEqual(['', expect.stringMatching(testCase.pattern)]);
  });

  it('writes the bare version in the plain form and as JSON, whatever the install', async () =>
  {
    const install = { description: 'standalone binary', updateText: '' };
    const plain = await runSpecBell({ ...specBell, argv: ['--version'], install: install });
    const json = await runSpecBell({ ...specBell, argv: ['--version', '--json'], install: install });

    expect(plain.stdout).toMatch(/^\d+\.\d+\.\d+[^\s,]*\n$/u);
    expect(parseJsonOutcome(json)).toEqual({ ok: true, result: plain.stdout.trimEnd() });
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

    expect(await run.exitStatus).toBe(0);
    expect(run.recorded.stdout).toHaveLength(1);
    expect(run.recorded.stderr).toEqual([expect.stringMatching(/^\n {2}▲ bell 999\.0\.0 is out, /u)]);
  });

  it.each([
    { argv: ['--version'], env: { RATTLEBELL_UPDATE_NOTICE: 'off' }, screen: specScreen },
    { argv: ['--version'], env: { CI: 'true' }, screen: specScreen },
    { argv: ['--version'], env: {}, screen: null },
    { argv: ['--version', '--json'], env: {}, screen: specScreen },
    { argv: ['completion', '--version'], env: {}, screen: specScreen },
    { argv: ['--version', '--offline'], env: {}, screen: specScreen },
    { argv: ['--version'], env: { RATTLEBELL_OFFLINE: '1' }, screen: specScreen },
    { argv: ['--version'], env: { RATTLEBELL_HOME: '~/.rattlebell' }, screen: specScreen },
  ])('asks npm nothing and names no newer version for $argv with $env on the screen $screen', async (testCase) =>
  {
    const run = startSpecBellAfterNotice({
      argv: testCase.argv,
      env: testCase.env,
      screen: testCase.screen,
      answer: Promise.resolve(NEWER_VERSION),
    });

    expect(await run.exitStatus).toBe(0);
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

    expect(await run.exitStatus).toBe(0);
    expect(run.updateNotice.requests).toEqual([]);
    expect(run.recorded.stderr).toEqual(['\n  ▲ Greeting.\n']);
  });

  it('writes an activity as a line of its own where no terminal shows stderr', async () =>
  {
    const run = await runSpecCommand(['wait']);

    expect(run).toEqual({ exitStatus: 0, stdout: 'Waited\n', stderr: 'Waiting\nStill waiting.\n' });
  });

  it('shows an activity on a terminal as a line that passes, and leaves the notice and the outcome', async () =>
  {
    expect(await runSpecBellOnScreen({ argv: ['wait'] })).toEqual(['', '  ▲ Still waiting.', '', '  ✓ Waited']);
  });

  it.each([{ RATTLEBELL_ANIMATION: 'off' }, { TERM: 'dumb' }])(
    'keeps the line of an activity on a terminal with %o',
    async (env) =>
    {
      expect(await runSpecBellOnScreen({ argv: ['wait'], env: env })).toEqual([
        '',
        '  Waiting',
        '',
        '  ▲ Still waiting.',
        '',
        '  ✓ Waited',
      ]);
    },
  );

  it('writes plain lines on the terminal of a run in CI', async () =>
  {
    const rows = await runSpecBellOnScreen({ argv: ['wait'], env: { CI: 'true' } });

    expect(rows).toEqual(['Waiting', 'Still waiting.', 'Waited']);
  });

  it.each([
    { argv: ['--plain', 'wait'], env: {} },
    { argv: ['wait', '--plain'], env: { RATTLEBELL_PLAIN: 'off' } },
    { argv: ['wait'], env: { RATTLEBELL_PLAIN: '1' } },
    { argv: ['wait', '--no-plain'], env: { CI: 'true' } },
  ])('prints plain activities, notices and results for $argv with $env', async (params) =>
  {
    expect(await runSpecBellOnScreen(params)).toEqual(['Waiting', 'Still waiting.', 'Waited']);
  });

  it.each(['', '0', 'false', 'OFF'])('keeps the usual terminal form with RATTLEBELL_PLAIN=%s', async (value) =>
  {
    const rows = await runSpecBellOnScreen({ argv: ['wait'], env: { RATTLEBELL_PLAIN: value } });

    expect(rows).toEqual(['', '  ▲ Still waiting.', '', '  ✓ Waited']);
  });

  it('lets --no-plain override a request for plain lines in the environment', async () =>
  {
    const rows = await runSpecBellOnScreen({ argv: ['wait', '--no-plain'], env: { RATTLEBELL_PLAIN: '1' } });

    expect(rows).toEqual(['', '  ▲ Still waiting.', '', '  ✓ Waited']);
  });

  it('erases the line of an activity when the command throws, and passes the error on', async () =>
  {
    const recorded = buildRecordedTerminalOutput();
    const running = startSpecBell({
      ...specBell,
      argv: ['wait', 'forever'],
      output: recorded.output,
      screens: buildScreens(specScreen),
    });

    await expect(running).rejects.toThrow('The wait broke.');
    expect(recorded.stderr.at(-1)).toBe('\r\x1b[K');
    expect(await runSpecBellOnScreen({ argv: ['wait', 'forever'] })).toEqual(['', '  ▲ Still waiting.']);
  });

  it.each([
    { argv: ['ask'], screen: specScreen, stdout: '\n  Answered ada.\n', stderr: '\n  ? Who is there? ' },
    { argv: ['ask'], screen: null, stdout: 'Nobody to ask.\n', stderr: '' },
    { argv: ['ask', '--plain'], screen: specScreen, stdout: 'Answered ada.\n', stderr: 'Who is there? ' },
    { argv: ['ask', '--plain'], screen: null, stdout: 'Nobody to ask.\n', stderr: '' },
    {
      argv: ['ask', '--plain', '--json'],
      screen: specScreen,
      stdout: '{"ok":true,"result":{"answer":null}}\n',
      stderr: '',
    },
    { argv: ['ask', '--json'], screen: specScreen, stdout: '{"ok":true,"result":{"answer":null}}\n', stderr: '' },
  ])('hands the command a person to ask for $argv on the screen $screen only where one is there', async (testCase) =>
  {
    const recorded = buildRecordedTerminalOutput();
    const typed = new PassThrough();
    typed.write('ada\n');

    const exitStatus = await startSpecBell({
      ...specBell,
      argv: testCase.argv,
      output: recorded.output,
      screens: buildScreens(testCase.screen),
      terminalInput: { openStream: () => typed },
    });

    expect(exitStatus).toBe(0);
    expect(recorded.stdout.join('')).toBe(testCase.stdout);
    expect(recorded.stderr.join('')).toBe(testCase.stderr);
  });

  it('parses the options of the command', async () =>
  {
    const run = await runSpecCommand(['greet', '--loud', 'ada', 'alan']);

    expect(run.stdout).toBe('HELLO, ADA AND ALAN.\n');
  });

  it('writes the result and the events as JSON with --json', async () =>
  {
    const run = await runSpecCommand(['--json', 'greet', 'ada']);

    expect(run.exitStatus).toBe(0);
    expect(parseJsonOutcome(run)).toEqual({
      ok: true,
      result: { greeting: 'Hello, ada.', registryUrl: 'https://rattlebell.com' },
    });
    expect(JSON.parse(run.stderr)).toEqual({ kind: 'notice', text: 'Greeting.' });
  });

  it.each([
    { title: 'a local run', format: '--plain', actions: 'false', count: 0 },
    { title: 'a local JSON result', format: '--json', actions: 'false', count: 0 },
    { title: 'a JSON result on GitHub Actions', format: '--json', actions: 'true', count: 0 },
    { title: 'a text result on GitHub Actions', format: '--plain', actions: 'true', count: 1 },
  ])('builds annotations $count times for $title', async ({ format, actions, count }) =>
  {
    const annotations = vi.fn(({ grade }: { grade: number; }) => [
      { level: 'warning' as const, message: `Grade ${grade}` },
    ]);
    const entry = toCommandEntry({
      name: 'grade',
      description: gradeDescription,
      implementation: { ...gradeImplementation, annotations: annotations },
    });

    const run = await runSpecBell({
      ...specBell,
      commandEntries: [entry],
      env: { GITHUB_ACTIONS: actions },
      argv: ['grade', '2', format],
    });

    expect(run.exitStatus).toBe(2);
    expect(annotations).toHaveBeenCalledTimes(count);
    expect(run.stderr).toBe(count === 0 ? '' : '::warning::Grade 2\n');
  });

  it.each([2, 3])('exits with the status %i the command gives its result, and writes the result', async (grade) =>
  {
    const run = await runSpecCommand(['grade', String(grade)]);
    const jsonRun = await runSpecCommand(['--json', 'grade', String(grade)]);

    expect(run).toEqual({ exitStatus: grade, stdout: `Graded ${grade}.\n`, stderr: '' });
    expect(jsonRun.exitStatus).toBe(grade);
    expect(parseJsonOutcome(jsonRun)).toEqual({ ok: true, result: { grade: grade } });
  });

  it('writes an error of the command with its cause and its fix, and exits with 1', async () =>
  {
    const run = await runSpecCommand(['greet', 'nobody']);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toBe(`Greeting.
error  not-found
cause  There is nobody to greet.
fix    Pass a name to bell greet.
`);
  });

  it('names the closest command for an unknown one, to a person and to everyone else', async () =>
  {
    const run = await runSpecCommand(['gret', 'ada']);

    expect(run.stderr).toContain('fix    Run `bell greet`, the closest one, or call bell as');
    expect(await runSpecBellOnScreen({ argv: ['gret', 'ada'] })).toEqual([
      '',
      '  ✗ bell has no command gret',
      '    Did you mean greet?',
      '',
      '  Next   b greet',
    ]);
  });

  it.each([
    { words: ['uninstall', 'example'], suggestion: 'remove' },
    { words: ['rm', '-g', 'example'], suggestion: 'remove -g' },
    { words: ['--global', 'upgrade'], suggestion: 'update -g' },
    { words: ['list'], suggestion: 'ls' },
    { words: ['view', 'example'], suggestion: 'info' },
    { words: ['ci'], suggestion: 'install --frozen-lockfile' },
    { words: ['start'], suggestion: 'run start' },
    { words: ['doc'], suggestion: 'docs' },
    { words: ['clippy'], suggestion: 'lint' },
    { words: ['format'], suggestion: 'fmt' },
  ])('suggests the bell command for $words without executing it', async ({ words, suggestion }) =>
  {
    const run = await runShippedCommand(['--json', ...words]);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonOutcome(run)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(run.stdout).toContain(`Try \`bell ${suggestion}\``);
  });

  it('shows the corresponding command on a terminal only where the catalogue has it', async () =>
  {
    expect(await runSpecBellOnScreen({ argv: ['start'], commandEntries: commands })).toContain('  Next   b run start');
    expect((await runSpecCommand(['start'])).stderr).not.toContain('bell run start');
  });

  it('refuses an unknown command as invalid-request with the usage in its fix', async () =>
  {
    const run = await runSpecCommand(['wave', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonOutcome(run)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request', message: '"wave" is not a command of bell.' },
    });
    expect(run.stdout).toContain('bell <command> [options]');
    expect(run.stdout).toContain('greet, ping');
  });

  it('runs a command of two words with the positionals after its name', async () =>
  {
    const run = await runSpecCommand(['team', 'greet', '--loud', 'ada']);

    expect(run.stdout).toBe('HELLO, ADA.\n');
  });

  it('runs a command by its alias with the options and the positionals it takes by its name', async () =>
  {
    const byAlias = await runSpecCommand(['hi', '--loud', 'ada', 'alan']);
    const byName = await runSpecCommand(['greet', '--loud', 'ada', 'alan']);

    expect(byAlias).toEqual({ exitStatus: 0, stdout: 'HELLO, ADA AND ALAN.\n', stderr: 'Greeting.\n' });
    expect(byAlias).toEqual(byName);
  });

  it('writes the help of the command for its alias with --help', async () =>
  {
    const byAlias = await runSpecCommand(['hi', '--help']);
    const byName = await runSpecCommand(['greet', '--help']);

    expect(byAlias).toEqual(byName);
  });

  it('refuses the first word of a command of two words alone or with an unknown second word', async () =>
  {
    const alone = await runSpecCommand(['team', '--json']);
    const unknown = await runSpecCommand(['team', 'wave', '--json']);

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
    const run = await runSpecCommand(['greet', '--shout', 'ada', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonOutcome(run)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(run.stdout).toContain(greetDescription.usage);
  });

  it.each(['~', '~/.rattlebell', '~\\.rattlebell'])(
    'refuses the unexpanded RATTLEBELL_HOME %s before the command',
    async (home) =>
    {
      const run = await runSpecCommand(['ping', '--json'], { RATTLEBELL_HOME: home });

      expect(run.exitStatus).toBe(1);
      expect(parseJsonOutcome(run)).toMatchObject({
        ok: false,
        error: {
          code: 'invalid-request',
          message: 'RATTLEBELL_HOME starts with a literal ~, which the shell did not expand.',
        },
      });
    },
  );

  it('refuses positionals to a command that takes none', async () =>
  {
    const run = await runSpecCommand(['ping', 'now', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonOutcome(run)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request', message: 'bell ping takes no arguments, but got: now.' },
    });
  });

  it('hands the command what follows -- unread, also the options bell knows and a second --', async () =>
  {
    const run = await runSpecCommand(['play', '--json', '--', '--help', '--version', '--json', 'a b', '--', '-x']);

    expect(run.exitStatus).toBe(0);
    expect(parseJsonOutcome(run)).toEqual({
      ok: true,
      result: { isLoud: false, names: [], programArguments: ['--help', '--version', '--json', 'a b', '--', '-x'] },
    });
  });

  it.each([
    { title: 'before -- as its own', argv: ['play', '--loud', '--json', '--', 'ada'], isLoud: true, rest: ['ada'] },
    {
      title: 'behind -- as one of the program',
      argv: ['play', '--json', '--', '--loud'],
      isLoud: false,
      rest: ['--loud'],
    },
  ])('reads an option of the command $title', async (testCase) =>
  {
    expect(parseJsonOutcome(await runSpecCommand(testCase.argv))).toEqual({
      ok: true,
      result: { isLoud: testCase.isLoud, names: [], programArguments: testCase.rest },
    });
  });

  it('reads --json behind -- as no option of its own', async () =>
  {
    const run = await runSpecCommand(['play', '--', '--json']);

    expect(run).toEqual({ exitStatus: 0, stdout: '', stderr: 'Building\nListening on a port.\n' });
  });

  it('hands the command a name before --, and everything behind the name unread', async () =>
  {
    const run = await runSpecCommand(['play', '--json', 'ada', '--loud', '--', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(parseJsonOutcome(run)).toEqual({
      ok: true,
      result: { isLoud: false, names: ['ada'], programArguments: ['--loud', '--', '--json'] },
    });
  });

  it('takes its live line off the terminal for a program, and starts a line of its own at the first column', async () =>
  {
    const recorded = buildRecordedTerminalOutput();

    await startSpecBell({
      ...specBell,
      argv: ['play'],
      output: recorded.output,
      screens: buildScreens(specScreen),
    });

    expect(recorded.stderr.slice(-2)).toEqual(['\r\x1b[K', '\r  Listening on a port.\r\n']);
  });

  it('writes nothing for a result whose text is empty', async () =>
  {
    const run = await runSpecCommand(['ping']);

    expect(run).toEqual({ exitStatus: 0, stdout: '', stderr: '' });
  });

  it('lists every command with --help and with no command at all', async () =>
  {
    const help = await runSpecCommand(['--help']);
    const bare = await runSpecCommand([]);

    expect(help.exitStatus).toBe(0);
    expect(help.stdout).toMatch(/^Usage: bell <command> \[options\]/u);
    expect(help.stdout).toMatch(/greet, hi {3}Greet each name\./u);
    expect(help.stdout).toMatch(/ping {8}Answer with nothing\./u);
    expect(help.stdout).toMatch(/team greet {2}Greet each name\./u);
    expect(bare).toEqual(help);
  });

  it('takes -h and -v before a command or on their own, and -h after the name', async () =>
  {
    expect(await runSpecCommand(['-v'])).toEqual(await runSpecCommand(['--version']));
    expect(await runSpecCommand(['-h'])).toEqual(await runSpecCommand(['--help']));
    expect(await runSpecCommand(['-h', 'ping'])).toEqual(await runSpecCommand(['ping', '--help']));
    expect(await runShippedCommand(['install', '-h'])).toEqual(await runShippedCommand(['install', '--help']));
    expect(await runSpecCommand(['-v', 'greet'])).toEqual(await runSpecCommand(['--version']));
  });

  it('passes -h and -v after the program name on to the program', async () =>
  {
    const run = await runSpecCommand(['play', '--json', 'game', '-h', '-v']);

    expect(parseJsonOutcome(run)).toMatchObject({ ok: true, result: { programArguments: ['-h', '-v'] } });
  });

  it.each([['--mispelt'], ['--registry'], ['--registry', 'install'], ['-g'], ['--help=false']])(
    'refuses a bad global option without a command in %s',
    async (...args) =>
    {
      const run = await runSpecCommand(['--json', ...args]);

      expect(run.exitStatus).toBe(1);
      expect(parseJsonOutcome(run)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    },
  );

  it('still lists the commands with valid global options alone', async () =>
  {
    expect(await runSpecCommand(['--registry', 'https://r.test', '--offline'])).toEqual(await runSpecCommand([]));
  });

  it('lists the commands by their groups for a person, and the options and the environment with --help', async () =>
  {
    const bareRows = await runSpecBellOnScreen({ argv: [] });
    const helpRows = await runSpecBellOnScreen({ argv: ['--help'] });

    expect(bareRows).toEqual([
      '',
      expect.stringMatching(/^ {2}bell \d+\.\d+\.\d+/u),
      '',
      '  Project   greet  team greet  wait  grade  ask  play',
      '  Machine   ping',
      '',
      '  b help <command> for the details',
    ]);
    expect(helpRows).toContain('  Global options');
    expect(helpRows).toContain('  Environment');
    expect(helpRows.at(-1)).toBe('  b help <command> for the details');
  });

  it.each([['ping'], ['team', 'greet'], []])(
    'answers help before the command %s as --help behind it',
    async (...words) =>
    {
      expect(await runSpecCommand(['help', ...words])).toEqual(await runSpecCommand([...words, '--help']));
    },
  );

  it('names an unknown command behind help', async () =>
  {
    const run = await runSpecCommand(['help', 'wave']);

    expect(run.exitStatus).toBe(1);
    expect(run.stderr).toContain('"wave" is not a command of bell.');
  });

  it('shows a person the help of a command under the name they called bell by', async () =>
  {
    expect(await runSpecBellOnScreen({ argv: ['help', 'hi'] })).toEqual([
      '',
      '  b greet [--loud] [--polite | --no-polite] [--salutation <word>] <name>...',
      '',
      '  Greet each name.',
      '',
      '  Short for it: b hi',
      '',
      '  Options',
      '    --loud                Greet in capitals. Default: false.',
      '    --polite              Greet politely.',
      '    --no-polite           Greet bluntly.',
      '    --salutation <word>   The word before the names.',
    ]);
  });

  it.each([
    { argv: ['greet', 'ada'], isReported: false },
    { argv: ['greet', 'ada', '--verbose'], isReported: true },
    { argv: ['greet', 'ada', '--json'], isReported: true },
  ])('tells the command for $argv whether each line of the compiler counts', async (testCase) =>
  {
    const reported: boolean[] = [];

    await startSpecBell({
      ...specBell,
      argv: testCase.argv,
      output: buildRecordedTerminalOutput().output,
      buildContext: (params) =>
      {
        reported.push(params.reportsRoutineLines);

        return buildSpecContext(params);
      },
    });

    expect(reported).toEqual([testCase.isReported]);
  });

  it('writes the usage of a command without options with --help and runs nothing', async () =>
  {
    const run = await runSpecCommand(['ping', '--help']);

    expect(run).toEqual({ exitStatus: 0, stdout: 'Usage: bell ping\n\nAnswer with nothing.\n', stderr: '' });
  });

  it('writes the usage and the options of a command with --help, with each default and the --no- form of a switch', async () =>
  {
    const run = await runSpecCommand(['greet', '--help']);

    expect(run).toEqual({
      exitStatus: 0,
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

  it.each([['add', '-g', '--help'], ['help', 'add', '-g'], ['help', 'install', '-g'], ['i', '--global', '--help']])(
    'writes the help of add -g with both spellings of the flag for %s %s %s',
    async (...argv) =>
    {
      const run = await runShippedCommand(argv);

      expect(run.exitStatus).toBe(0);
      expect(run.stdout).toContain(
        `Usage: bell add -g [--allow-young] [--compiler <folder>] [--yes] ([--bin <program>] <name>[@<version>] | --from <file>)
Alias: bell install -g

Keep the programs of a published package as commands of your user.

Options:
  -g, --global         Work on the commands of your user, not on the project. Default: false.
  --allow-young        Take a version younger than 72 hours, with the packages below it. It lifts the age for this call alone, and no other rule. The fix of a security advisory needs no such option. Default: false.
  --compiler <folder>  On Apple silicon, use a trusted unpacked Rattle compiler for builds in this call. bell checks no registry digest for it.
  --from <file>        Restore versions and program choices from a file of bell ls -g --export.
  --bin <program>      `,
      );
    },
  );

  it('names the other form in the help of a command that has one, and only there', async () =>
  {
    const installHelp = await runShippedCommand(['install', '--help']);
    const lsHelp = await runShippedCommand(['ls', '--help']);
    const buildHelp = await runShippedCommand(['build', '--help']);
    const addGlobalHelp = await runShippedCommand(['add', '-g', '--help']);

    expect(installHelp.stdout).toContain(`Alias: bell i
Also: \`bell add -g\`, to keep the programs of a published package as commands of your user.
`);
    expect(lsHelp.stdout).toContain(
      'Also: `bell ls -g`, to list the kept packages with their versions and the commands of each.\n',
    );
    expect(buildHelp.stdout).not.toContain('Also: ');
    expect(addGlobalHelp.stdout).not.toContain('Also: ');
  });

  it('names no other form in the help of a run whose commands hold none', async () =>
  {
    const run = await runSpecBell({
      ...specBell,
      commandEntries: commands.filter((entry) => entry.name !== 'ls -g'),
      argv: ['ls', '--help'],
    });

    expect(run.stdout).toContain('Usage: bell ls\n');
    expect(run.stdout).not.toContain('Also: ');
  });

  it('shows a person i as the short form of install, and install -g as another name of add -g', async () =>
  {
    const installRows = await runSpecBellOnScreen({ argv: ['help', 'install'], commandEntries: commands });
    const addGlobalRows = await runSpecBellOnScreen({ argv: ['help', 'add', '-g'], commandEntries: commands });

    expect(installRows).toContain('  Short for it: b i');
    expect(installRows).toContainEqual(expect.stringMatching(/^ {2}Also: b add -g, to keep the programs/u));
    expect(addGlobalRows).toContain('  Another name: b install -g');
    expect(addGlobalRows).toContainEqual(expect.stringMatching(/^ {4}-g, --global +Work on the commands/u));
  });

  it('lists the commands for the machine as they are named', async () =>
  {
    const help = await runShippedCommand(['--help']);
    const rows = await runSpecBellOnScreen({ argv: [], commandEntries: commands });

    expect(help.stdout).toMatch(/^ {2}add -g, install -g +Keep the programs/mu);
    expect(rows).toContainEqual(
      expect.stringMatching(/^ {2}Machine +add -g {2}ls -g {2}outdated -g {2}update -g {2}remove -g {2}/u),
    );
  });

  it('names a command with the flag as the closest one, and lists it whole', async () =>
  {
    const run = await runShippedCommand(['ls-g']);

    expect(run.stderr).toContain('fix    Run `bell ls -g`, the closest one, or call bell as');
    expect(run.stderr).toContain('whoami, add -g, ls -g, outdated -g, update -g, remove -g, store prune');
    expect((await runShippedCommand(['ad', '-g', 'x'])).stderr).toContain('Run `bell add`, the closest one');
  });

  it('lists the global options with their descriptions and defaults in --help', async () =>
  {
    const run = await runSpecCommand(['--help']);

    expect(run.stdout).toContain(`Global options:
  --json            Print each event and the outcome as JSON. Default: false.
  --plain           Use plain lines on a terminal and keep questions interactive.
  --no-plain        Use the usual terminal display even when RATTLEBELL_PLAIN is set.
  --verbose         Print every line of the compiler and every package, where a count stands otherwise, and each known fact of an open goal whole. Default: false.
  --registry <url>  The registry, by default RATTLEBELL_REGISTRY or https://rattlebell.com.
  --offline         Send no request and take everything from this machine, by default when RATTLEBELL_OFFLINE is set.
  --no-offline      Use the network, also when RATTLEBELL_OFFLINE is set.
  -h, --help        Print the general help, or with a command its usage and its options. Default: false.
  -v, --version     Print the version of bell, and name a newer one when npm holds it. Default: false.
`);
  });

  it('lists the variables of the environment in --help, their texts in one column', async () =>
  {
    const run = await runSpecCommand(['--help']);

    expect(run.stdout).toContain(`Environment:
  RATTLEBELL_TOKEN          A token that stands before the stored login, for a run in CI.
  RATTLEBELL_READ_TOKEN     A token that stands before RATTLEBELL_TOKEN and the stored login for reading private packages.
  RATTLEBELL_REGISTRY       The registry, when --registry is left out.
  RATTLEBELL_HOME           The folder of the store, the toolchains, and the credentials, by default ~/.rattlebell.
  RATTLEBELL_BIN_DIR        The folder of the commands bell add -g keeps, by default ~/.local/bin.
  RATTLEBELL_OFFLINE        Set to 1 to send no request, as with --offline.
  RATTLEBELL_PLAIN          Set to 1 for plain lines on a terminal, as with --plain.
  RATTLEBELL_ANIMATION      Set to off for plain lines on a terminal, in place of the animated line.
  RATTLEBELL_UPDATE_NOTICE  Set to off to stop the check for a newer bell and its notice.
`);
  });

  it('takes the registry from --registry before RATTLEBELL_REGISTRY', async () =>
  {
    const fromEnvironment = await runSpecCommand(['--json', 'greet', 'ada'], {
      RATTLEBELL_REGISTRY: 'http://localhost:3000/',
    });
    const fromOption = await runSpecCommand(['--json', 'greet', 'ada', '--registry', 'https://registry.example.com'], {
      RATTLEBELL_REGISTRY: 'http://localhost:3000',
    });

    expect(parseJsonOutcome(fromEnvironment)).toMatchObject({ result: { registryUrl: 'http://localhost:3000' } });
    expect(parseJsonOutcome(fromOption)).toMatchObject({ result: { registryUrl: 'https://registry.example.com' } });
  });

  it.each(['ftp://registry.example.com', 'http://registry.example.com', 'not a url'])(
    'refuses the registry %s as invalid-request',
    async (registryUrl) =>
    {
      const run = await runSpecCommand(['--json', 'greet', 'ada', '--registry', registryUrl]);

      expect(run.exitStatus).toBe(1);
      expect(parseJsonOutcome(run)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    },
  );
});

describe('runBell offline', () =>
{
  const lookDescription = {
    group: 'packages',
    alias: null,
    summary: 'Look at packages.',
    usage: 'bell look [<name>...]',
    options: {},
    allowPositionals: true,
    guide: { title: 'Looking', slug: 'looking' },
    note: null,
  } as const satisfies CommandDescription;

  // Ends with the error of the first package that has no document.
  const lookImplementation: CommandImplementation<typeof lookDescription, { isOffline: boolean; }> = {
    run: async (input, context) =>
    {
      for (const name of input.positionals)
      {
        const document = await context.registry.packages.getPackageDocument({ name: name });

        if (!document.success)
        {
          return document;
        }
      }

      return { success: true, value: { isOffline: context.offline !== null } };
    },
    blocks: () => [buildNote('Looked.')],
  };

  // A run on a store that holds the document of geometry since 2025-12-24, 8 days before the clock of the context.
  const runLook = async (argv: string[], env: Record<string, string> = {}): Promise<SpecBellRun> =>
  {
    const storeFolderPath = await createTemporaryFolder();
    const name = packageNameSchema.parse('geometry');

    await createRegistryRecords({ storeFolderPath: storeFolderPath, registryUrl: DEFAULT_REGISTRY_URL })
      .getPackageDocumentAnswers(name)
      .save({
        loadedAt: new Date('2025-12-24T00:00:00.000Z'),
        answer: { success: true, value: buildSpecPackageDocumentFromVersions({ name: name, versions: [] }) },
        canBePrivate: false,
        now: () => SPEC_NOW,
      });

    return runSpecBell({
      argv: argv,
      env: env,
      commandEntries: [
        toCommandEntry({ name: 'look', description: lookDescription, implementation: lookImplementation }),
      ],
      buildContext: async (params) =>
      {
        const context = getSpecValue(await buildSpecContext(params));
        const access = openRegistryAccess({
          ...context,
          storeFolderPath: storeFolderPath,
          isOffline: params.isOffline,
        });

        return { success: true, value: { ...context, ...access } };
      },
    });
  };

  const AGE_LINE = 'Offline: what the registry said comes from the store, as of 2025-12-24 00:00 UTC, 8 days ago.\n';

  it('writes how old the saved answers are after the outcome, on stderr', async () =>
  {
    expect(await runLook(['look', 'geometry', '--offline'])).toEqual({
      exitStatus: 0,
      stdout: 'Looked.\n',
      stderr: AGE_LINE,
    });
  });

  it('writes it after an error too', async () =>
  {
    const run = await runLook(['look', 'geometry', 'strings', '--offline']);

    expect(run.exitStatus).toBe(1);
    expect(run.stderr).toMatch(/^error {2}not-stored\n/u);
    expect(run.stderr.endsWith(`\n${AGE_LINE}`)).toBe(true);
  });

  it('answers it as asOf beside ok with --json, for a result and for an error', async () =>
  {
    const asOf = '2025-12-24T00:00:00.000Z';

    expect(parseJsonOutcome(await runLook(['look', 'geometry', '--offline', '--json']))).toEqual({
      ok: true,
      result: { isOffline: true },
      asOf: asOf,
    });
    expect(parseJsonOutcome(await runLook(['look', 'geometry', 'strings', '--offline', '--json']))).toMatchObject({
      ok: false,
      error: { code: 'not-stored' },
      asOf: asOf,
    });
  });

  it('names no age where the run took no saved answer', async () =>
  {
    expect((await runLook(['look', '--offline'])).stderr).toBe('');
    expect((await runLook(['look', 'strings', '--offline'])).stderr).not.toContain('Offline: ');
    expect(parseJsonOutcome(await runLook(['look', '--offline', '--json']))).toEqual({
      ok: true,
      result: { isOffline: true },
    });
  });

  it.each([
    { argv: ['look', '--json'], isOffline: true },
    { argv: ['look', '--json', '--no-offline'], isOffline: false },
  ])('runs $argv with RATTLEBELL_OFFLINE set as offline: $isOffline', async ({ argv, isOffline }) =>
  {
    expect(parseJsonOutcome(await runLook(argv, { RATTLEBELL_OFFLINE: '1' }))).toEqual({
      ok: true,
      result: { isOffline: isOffline },
    });
  });
});

describe('loadRegistryToken', () =>
{
  it.each([
    {
      title: 'the token of RATTLEBELL_TOKEN before the stored one',
      env: { RATTLEBELL_TOKEN: 'bell_ci_environment' },
      stored: 'bell_cli_stored',
      expected: { origin: 'environment-token', secret: 'bell_ci_environment' },
    },
    {
      title: 'the stored one where RATTLEBELL_TOKEN is not set',
      env: {},
      stored: 'bell_cli_stored',
      expected: { origin: 'login', secret: 'bell_cli_stored' },
    },
    {
      title: 'the stored one where RATTLEBELL_TOKEN is empty',
      env: { RATTLEBELL_TOKEN: '' },
      stored: 'bell_cli_stored',
      expected: { origin: 'login', secret: 'bell_cli_stored' },
    },
    { title: 'none where neither is there', env: {}, stored: null, expected: null },
  ])('takes $title, and says where it comes from', async ({ env, stored, expected }) =>
  {
    const credentials = {
      ...createCredentialsStore('/nowhere/credentials.json'),
      loadToken: () =>
      {
        return Promise.resolve({ success: true as const, value: stored });
      },
    };

    expect(
      await loadRegistryToken({ env: env, credentials: credentials, registryUrl: 'https://r.test' }),
    ).toEqual({ success: true, value: expected });
  });
});

const specProcessEnv = { RATTLEBELL_TOKEN: 'bell_ci_environment', RATTLEBELL_HOME: '/nowhere/rattlebell' };

const loadSpecProcessContext = async (
  params: Partial<Parameters<typeof buildProcessContext>[0]>,
): Promise<CommandContext> =>
{
  return getSpecValue(
    await buildProcessContext({
      env: specProcessEnv,
      registryUrl: 'https://r.test',
      isOffline: false,
      isJson: false,
      report: () => undefined,
      reportsRoutineLines: false,
      askPerson: null,
      programTerminal: null,
      ...params,
    }),
  );
};

type SpecCallContext = {
  context: CommandContext;
  events: DocumentedCommandEvent[];
  // Of the call.
  canceller: AbortController;
};

const openSpecCallContext = async (env: Record<string, string> = specProcessEnv): Promise<SpecCallContext> =>
{
  const { protocolHost } = await loadSpecProcessContext({ env: env });
  const events: DocumentedCommandEvent[] = [];
  const canceller = new AbortController();

  if (protocolHost === null)
  {
    throw new Error('The run has no streams for a protocol.');
  }

  const context = protocolHost.openCallContext({
    folderPath: '/project/inner',
    report: (event) => events.push(event),
    signal: canceller.signal,
  });

  return { context: context, events: events, canceller: canceller };
};

describe('buildProcessContext', () =>
{
  it('carries the token of RATTLEBELL_TOKEN, the version of bell and the port to a person', async () =>
  {
    const askPerson: AskPerson = () => Promise.resolve('');
    const context = await loadSpecProcessContext({ askPerson: askPerson });

    expect(context.token).toBe('bell_ci_environment');
    expect(context.askPerson).toBe(askPerson);
    expect(context.bellVersion).toBe(
      await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')),
    );
  });

  it('uses the global fetch with a deadline for registry reads and passes writes straight through', async () =>
  {
    const start = vi.fn<typeof fetch>(() => Promise.resolve(new Response()));
    vi.stubGlobal('fetch', start);
    onTestFinished(() =>
    {
      vi.unstubAllGlobals();
    });
    const context = await loadSpecProcessContext({});

    await context.fetch('https://r.test/file');
    await context.fetch('https://r.test/upload', { method: 'PUT' });

    expect(start.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(start.mock.calls[1]).toEqual(['https://r.test/upload', { method: 'PUT' }]);
  });

  it('keeps both stores at absolute paths for a relative RATTLEBELL_HOME', async () =>
  {
    const context = await loadSpecProcessContext({ env: { ...specProcessEnv, RATTLEBELL_HOME: './rh' } });
    const homePath = join(process.cwd(), 'rh');

    expect(context.store.rootFolderPath).toBe(join(homePath, 'store'));
    expect(context.compilers.getFolderPath(specLockedRelease).startsWith(join(homePath, 'compilers'))).toBe(true);
  });

  it('uses the default home instead of the current folder for an empty RATTLEBELL_HOME', async () =>
  {
    const context = await loadSpecProcessContext({ env: { ...specProcessEnv, RATTLEBELL_HOME: '' } });
    const homePath = join(homedir(), '.rattlebell');

    expect(context.store.rootFolderPath).toBe(join(homePath, 'store'));
    expect(context.compilers.getFolderPath(specLockedRelease).startsWith(join(homePath, 'compilers'))).toBe(true);
  });

  it.each([
    { title: 'without RATTLEBELL_BIN_DIR', env: {}, folderPath: join(homedir(), '.local', 'bin') },
    { title: 'for an empty one', env: { RATTLEBELL_BIN_DIR: '' }, folderPath: join(homedir(), '.local', 'bin') },
    { title: 'for a relative one', env: { RATTLEBELL_BIN_DIR: './tools' }, folderPath: join(process.cwd(), 'tools') },
  ])('puts the commands of kept programs where install.sh puts bell, $title', async (specCase) =>
  {
    const context = await loadSpecProcessContext({ env: { ...specProcessEnv, ...specCase.env } });

    expect(context.commandFolderPath).toBe(specCase.folderPath);
  });

  it('gives a command the streams for a protocol, unless they hold the JSON of --json', async () =>
  {
    const context = await loadSpecProcessContext({});
    const jsonContext = await loadSpecProcessContext({ isJson: true });

    expect(context.protocolHost).not.toBeNull();
    expect(jsonContext.protocolHost).toBeNull();
  });

  it('listens to no signal for a command that opens no connection', async () =>
  {
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const listenerCounts = signals.map((signal) => process.listenerCount(signal));

    await loadSpecProcessContext({});

    expect(signals.map((signal) => process.listenerCount(signal))).toEqual(listenerCounts);
  });

  it('runs a call of a client in its folder, without a token, a person, a terminal, and stdin', async () =>
  {
    const { context, events } = await openSpecCallContext();

    expect(context).toMatchObject({
      cwd: '/project/inner',
      token: null,
      registryUrl: 'https://r.test',
      reportsRoutineLines: true,
      askPerson: null,
      programTerminal: null,
      protocolHost: null,
    });
    expect(context.env).toEqual({ RATTLEBELL_HOME: '/nowhere/rattlebell' });
    await expect(context.credentials.loadToken('https://r.test')).rejects.toThrow('belongs to the person');
    await expect(context.credentials.saveToken({ registryUrl: 'https://r.test', token: 'bell_cli_new' })).rejects
      .toThrow('belongs to the person');
    await expect(context.credentials.deleteToken('https://r.test')).rejects.toThrow('belongs to the person');
    await expect(context.loadStdin()).rejects.toThrow('belongs to the protocol');

    context.report({ kind: 'block-notice', blocks: [buildNote('Look here.')] });

    expect(events).toEqual([{ kind: 'notice', text: 'Look here.' }]);
  });

  it('sends the requests of a call without the token, and ends them with the call', async () =>
  {
    const requests: RequestInit[] = [];

    vi.stubGlobal('fetch', (_input: unknown, init: RequestInit) =>
    {
      requests.push(init);

      return Promise.resolve(Response.json({ code: 'not-found', message: 'Nothing.', fix: 'Go on.' }, { status: 404 }));
    });
    onTestFinished(() =>
    {
      vi.unstubAllGlobals();
    });

    const { context, canceller } = await openSpecCallContext();

    await context.registry.packages.getPackageDocument({ name: 'geometry' });
    await context.fetch('https://r.test/file');

    expect(new Headers(requests[0]?.headers).has('authorization')).toBe(false);
    expect(requests.map((request) => request.signal?.aborted)).toEqual([false, false]);

    canceller.abort();

    expect(requests.map((request) => request.signal?.aborted)).toEqual([true, true]);
  });

  it('reads private packages in a call with the read token of the server, which the call never holds', async () =>
  {
    const requests: { url: string; authorization: string | null; }[] = [];

    vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
    {
      requests.push({ url: input, authorization: new Headers(init.headers).get('authorization') });

      return Promise.resolve(
        input.endsWith('/members/scopes')
          ? Response.json({ scopes: [{ scope: 'acme' }] })
          : Response.json(buildSpecPackageDocumentFromVersions({ name: 'acme__secret', versions: [] })),
      );
    });
    onTestFinished(() =>
    {
      vi.unstubAllGlobals();
    });

    const { context } = await openSpecCallContext({
      ...specProcessEnv,
      RATTLEBELL_READ_TOKEN: 'bell_read_environment',
    });

    getSpecValue(await context.registry.packages.getPackageDocument({ name: 'acme__secret' }));

    expect(requests).toEqual([
      { url: 'https://r.test/api/v1/members/scopes', authorization: 'Bearer bell_read_environment' },
      {
        url: 'https://r.test/api/v1/members/packages/acme__secret/document',
        authorization: 'Bearer bell_read_environment',
      },
    ]);
    expect(context.token).toBeNull();
    expect(context.env).toEqual({ RATTLEBELL_HOME: '/nowhere/rattlebell' });
  });
});
