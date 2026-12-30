import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { packageNameSchema } from '@rattlebell/contract/names';

import type { CommandEvent, CommandOutcome, OfflineAge } from '../command.ts';
import type { RecordedTerminalOutput } from '../testing/terminal-output.ts';
import type { PersonScreens, TerminalRenderer } from './render.ts';

import { buildNote, buildStatus } from '../output/blocks.ts';
import { buildRecordedTerminalOutput, buildSpecOutcome } from '../testing/terminal-output.ts';
import { createJsonRenderer, createTextRenderer, formatEventText } from './render.ts';

const success = buildSpecOutcome({
  result: { name: 'file_path', version: '1.2.0' },
  blocks: () => [buildStatus({ state: 'done', title: 'Added file_path 1.2.0' })],
});

const annotatedSuccess = buildSpecOutcome({
  blocks: () => [buildNote('Two findings')],
  exitStatus: 2,
  annotations: () => [
    {
      level: 'error',
      title: 'always_true',
      message: 'It promises\nnothing.\x1b[2J',
      place: { filePath: '/work/app/src/lib.rt', line: 3, column: 7 },
    },
    { level: 'warning', message: '::error::no command of its own' },
  ],
});

const failure: CommandOutcome = {
  success: false,
  error: {
    code: 'not-found',
    message: 'The package file_path does not exist.',
    fix: 'Check the name with `bell search`.',
  },
  view: null,
  offlineAge: null,
};

const rejectedSources: Extract<CommandOutcome, { success: false; }> = {
  success: false,
  error: {
    code: 'build-failed',
    message: 'The compiler rejects the sources of the project.',
    fix: 'Fix the source and build again.',
    rejectedSources: {
      projectName: packageNameSchema.parse('app'),
      projectFolder: '/work/app',
      errors: [
        {
          crateName: packageNameSchema.parse('acme__geometry'),
          message: 'expected a value',
          place: { path: 'src/lib.rt', line: 3, column: 7 },
        },
        {
          crateName: packageNameSchema.parse('app'),
          message: 'expected a type\nfound 50%',
          place: { path: 'src/lib.rt', line: 2, column: 9 },
        },
        { crateName: packageNameSchema.parse('app'), message: 'missing crate', place: null },
      ],
    },
  },
  view: null,
  offlineAge: null,
};

const offlineAge: OfflineAge = {
  asOf: new Date('2026-12-20T14:03:00.000Z'),
  text: 'Offline: what the registry said comes from the store, as of 2026-12-20 14:03 UTC, 8 days ago.',
};

const screen = { getColumns: () => 80, hasColors: false };

const plainScreens: PersonScreens = { stdout: null, stderr: null };
const personScreens: PersonScreens = { stdout: screen, stderr: screen };

const setUpRenderer = (
  screens: PersonScreens,
  isActionsJob = false,
): { renderer: TerminalRenderer; recorded: RecordedTerminalOutput; } =>
{
  const recorded = buildRecordedTerminalOutput();
  const renderer = createTextRenderer({
    output: recorded.output,
    screens: screens,
    call: { programName: 'b', command: 'add file_path', isVerbose: false, platform: 'linux' },
    isActionsJob: isActionsJob,
  });

  return { renderer: renderer, recorded: recorded };
};

const blockNotice: CommandEvent = {
  kind: 'block-notice',
  blocks: [
    buildStatus({
      state: 'attention',
      title: '1 package moves',
      body: [{ kind: 'table', header: null, rows: [['json', '1.2.0 → 1.4.2\x1b[2J']] }],
    }),
    buildNote('yaml stays'),
  ],
};

const deviceCode: CommandEvent = {
  kind: 'device-code',
  userCode: 'ABCD-1234',
  verificationUrl: 'https://rattlebell.com/device',
};

describe('createTextRenderer', () =>
{
  it('writes the text of a result on stdout, in the form of that stream', () =>
  {
    const plain = setUpRenderer(plainScreens);
    const person = setUpRenderer({ stdout: screen, stderr: null });

    plain.renderer.renderOutcome(success);
    person.renderer.renderOutcome(success);

    expect(plain.recorded).toMatchObject({ stdout: ['Added file_path 1.2.0\n'], stderr: [] });
    expect(person.recorded).toMatchObject({ stdout: ['\n  ✓ Added file_path 1.2.0\n'], stderr: [] });
  });

  it('writes nothing for a result without a block', () =>
  {
    for (const screens of [plainScreens, personScreens])
    {
      const { renderer, recorded } = setUpRenderer(screens);

      renderer.renderOutcome(buildSpecOutcome({ blocks: () => [] }));

      expect(recorded).toMatchObject({ stdout: [], stderr: [] });
    }
  });

  it('writes each annotation as a line on stderr in a job of GitHub Actions, and none elsewhere', () =>
  {
    const inJob = setUpRenderer(plainScreens, true);
    const elsewhere = setUpRenderer(plainScreens);

    inJob.renderer.renderOutcome(annotatedSuccess);
    elsewhere.renderer.renderOutcome(annotatedSuccess);

    expect(inJob.recorded).toMatchObject({
      stdout: ['Two findings\n'],
      stderr: [
        '::error file=/work/app/src/lib.rt,line=3,col=7,title=always_true::It promises%0Anothing.\n',
        '::warning::::error::no command of its own\n',
      ],
    });
    expect(elsewhere.recorded).toMatchObject({ stdout: ['Two findings\n'], stderr: [] });
  });

  it.each([plainScreens, personScreens])('annotates compiler errors in a job alone with %o', (screens) =>
  {
    const inJob = setUpRenderer(screens, true);
    const elsewhere = setUpRenderer(screens);

    inJob.renderer.renderOutcome(rejectedSources);
    elsewhere.renderer.renderOutcome(rejectedSources);

    expect(elsewhere.recorded.stderr.join('')).toContain('Fix the source');
    expect(elsewhere.recorded.stderr.join('')).not.toContain('::error');
    expect(inJob.recorded.stdout).toEqual([]);
    expect(inJob.recorded.stderr).toEqual([
      ...elsewhere.recorded.stderr,
      `::error file=${
        join('/work/app', 'src/lib.rt')
      },line=2,col=9,title=Rejected source in app::expected a type%0Afound 50%25\n`,
      '::error title=Rejected source in app::missing crate\n',
      '::error title=Rejected source in @acme/geometry::src/lib.rt:3:7: expected a value\n',
    ]);
  });

  it('leaves errors with no compiler findings alone on GitHub Actions', () =>
  {
    const inJob = setUpRenderer(plainScreens, true);
    const elsewhere = setUpRenderer(plainScreens);

    inJob.renderer.renderOutcome(failure);
    elsewhere.renderer.renderOutcome(failure);

    expect(inJob.recorded.stderr).toEqual(elsewhere.recorded.stderr);
  });

  it('writes an error on stderr with its code, its cause, and its fix for an agent', () =>
  {
    const { renderer, recorded } = setUpRenderer(plainScreens);

    renderer.renderOutcome(failure);

    expect(recorded.stdout).toEqual([]);
    expect(recorded.stderr.join('')).toBe(`error  not-found
cause  The package file_path does not exist.
fix    Check the name with \`bell search\`.
`);
  });

  it('writes an error calmly for a person, also where stdout goes to a file', () =>
  {
    const { renderer, recorded } = setUpRenderer({ stdout: null, stderr: screen });

    renderer.renderOutcome(failure);

    expect(recorded.stdout).toEqual([]);
    expect(recorded.stderr.join('')).toBe(`
  ✗ The package file_path does not exist

  Check the name with b search.
`);
  });

  it.each<{ event: CommandEvent; line: string; }>([
    { event: { kind: 'notice', text: 'The token is stored.' }, line: 'The token is stored.\n' },
    { event: blockNotice, line: 'warning  1 package moves\n  json  1.2.0 → 1.4.2\nyaml stays\n' },
    { event: deviceCode, line: 'Open https://rattlebell.com/device and enter the code ABCD-1234.\n' },
    {
      event: { kind: 'activity', label: 'Downloading', progress: { done: 2, total: 5 } },
      line: 'Downloading 2/5\n',
    },
    {
      event: {
        kind: 'activity',
        label: 'Downloading the proof kit',
        progress: { done: 5_000_000, total: 25_000_000, unit: 'bytes' },
      },
      line: '20%  5.0 MB of 25 MB  Downloading the proof kit\n',
    },
    { event: { kind: 'compiler-output', stream: 'stderr', line: 'compiled core' }, line: 'compiled core\n' },
  ])('writes the $event.kind event as a line on stderr', (example) =>
  {
    const { renderer, recorded } = setUpRenderer(plainScreens);

    renderer.renderEvent(example.event);

    expect(recorded.stderr).toEqual([example.line]);
    expect(recorded.stdout).toEqual([]);
  });

  it('writes the events for a person as blocks, and lines of one kind together', () =>
  {
    const { renderer, recorded } = setUpRenderer(personScreens);
    const compilerLines = ['warning: unused', '  --> src/main.rt'];

    renderer.renderEvent({ kind: 'notice', text: 'A pin is old.\nRun `bell install`.' });
    compilerLines.forEach((line) =>
    {
      renderer.renderEvent({ kind: 'compiler-output', stream: 'stderr', line: line });
    });
    renderer.renderEvent(blockNotice);
    renderer.renderEvent(deviceCode);

    expect(recorded.stderr.join('')).toBe(`
  ▲ A pin is old.
    Run b install.

  warning: unused
    --> src/main.rt

  ▲ 1 package moves

    json   1.2.0 → 1.4.2

  yaml stays

  ▲ Approve this login in the browser
    https://rattlebell.com/device
    Code   ABCD-1234
`);
  });

  it('writes a text from outside with no escape sequence and no control character but its tabs and line breaks', () =>
  {
    const { renderer, recorded } = setUpRenderer(plainScreens);

    renderer.renderEvent({
      kind: 'compiler-output',
      stream: 'stderr',
      line: 'a\rb\x1b[2Kc\x1b]0;title\x07d\te\x1b[31mred\x1b[0m',
    });
    renderer.renderOutcome({
      success: false,
      error: { code: 'not-found', message: 'No\x1b[1A package.', fix: 'Check\x08 the name.' },
      view: null,
      offlineAge: null,
    });
    renderer.renderOutcome(buildSpecOutcome({ blocks: () => [buildNote('one\x1b[2J\ntwo\x9b1A')] }));

    expect(recorded.stderr).toEqual([
      'abcd\tered\n',
      `error  not-found
cause  No package.
fix    Check the name.
`,
    ]);
    expect(recorded.stdout).toEqual(['one\ntwo\n']);
  });

  it.each([
    { title: 'a result', outcome: success, stderr: [`${offlineAge.text}\n`] },
    { title: 'an error', outcome: failure, stderr: [expect.stringMatching(/^error /u), `${offlineAge.text}\n`] },
  ])('writes how old the saved answers of a run offline are on stderr after $title', ({ outcome, stderr }) =>
  {
    const { renderer, recorded } = setUpRenderer(plainScreens);

    renderer.renderOutcome({ ...outcome, offlineAge: offlineAge });

    expect(recorded.stderr).toEqual(stderr);
  });

  it('writes nothing when it closes', () =>
  {
    const { renderer, recorded } = setUpRenderer(personScreens);

    renderer.close();

    expect(recorded).toMatchObject({ stdout: [], stderr: [] });
  });
});

describe('createJsonRenderer', () =>
{
  it('writes a result as one JSON object on stdout', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderOutcome(success);

    expect(recorded.stdout).toHaveLength(1);
    expect(JSON.parse(recorded.stdout[0] ?? '')).toEqual({ ok: true, result: { name: 'file_path', version: '1.2.0' } });
    expect(recorded.stderr).toEqual([]);
  });

  it('writes no annotation, since stderr holds JSON lines alone', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderOutcome(annotatedSuccess);

    expect(recorded).toMatchObject({ stdout: ['{"ok":true,"result":null}\n'], stderr: [] });
  });

  it('keeps compiler error details on stdout without annotations', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderOutcome(rejectedSources);

    expect(JSON.parse(recorded.stdout.join(''))).toEqual({ ok: false, error: rejectedSources.error });
    expect(recorded.stderr).toEqual([]);
  });

  it('writes an error as one JSON object on stdout', () =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderOutcome(failure);

    expect(JSON.parse(recorded.stdout.join(''))).toEqual({
      ok: false,
      error: {
        code: 'not-found',
        message: 'The package file_path does not exist.',
        fix: 'Check the name with `bell search`.',
      },
    });
    expect(recorded.stderr).toEqual([]);
  });

  it.each([{ outcome: success, ok: true }, { outcome: failure, ok: false }])(
    'writes the time of the saved answers as asOf beside ok $ok, and no event for it',
    ({ outcome, ok }) =>
    {
      const recorded = buildRecordedTerminalOutput();

      createJsonRenderer(recorded.output).renderOutcome({ ...outcome, offlineAge: offlineAge });

      expect(JSON.parse(recorded.stdout.join(''))).toMatchObject({ ok: ok, asOf: '2026-12-20T14:03:00.000Z' });
      expect(recorded.stderr).toEqual([]);
    },
  );

  it.each<{ event: CommandEvent; line: string; }>([
    {
      event: { kind: 'activity', label: 'Downloading', progress: { done: 2, total: 5 } },
      line: '{"kind":"activity","label":"Downloading","progress":{"done":2,"total":5}}\n',
    },
    {
      event: {
        kind: 'activity',
        label: 'Downloading the proof kit',
        progress: { done: 5_000_000, total: 25_000_000, unit: 'bytes' },
      },
      line:
        '{"kind":"activity","label":"Downloading the proof kit","progress":{"done":5000000,"total":25000000,"unit":"bytes"}}\n',
    },
    {
      event: { kind: 'compiler-output', stream: 'stderr', line: 'compiled core' },
      line: '{"kind":"compiler-output","stream":"stderr","line":"compiled core"}\n',
    },
    {
      event: blockNotice,
      line: '{"kind":"notice","text":"warning  1 package moves\\n  json  1.2.0 → 1.4.2\\nyaml stays"}\n',
    },
  ])('writes the $event.kind event as one JSON line on stderr', (example) =>
  {
    const recorded = buildRecordedTerminalOutput();

    createJsonRenderer(recorded.output).renderEvent(example.event);

    expect(recorded.stderr).toEqual([example.line]);
    expect(recorded.stdout).toEqual([]);
  });
});

describe('formatEventText', () =>
{
  it('writes the label alone for an activity the command does not count', () =>
  {
    expect(formatEventText({ kind: 'activity', label: 'Resolving dependencies', progress: null })).toBe(
      'Resolving dependencies',
    );
  });

  it('writes the share that is done after the label', () =>
  {
    expect(formatEventText({ kind: 'activity', label: 'Downloading', progress: { done: 0, total: 3 } })).toBe(
      'Downloading 0/3',
    );
  });

  it('writes the label of an activity with no escape sequence and no control character', () =>
  {
    expect(formatEventText({ kind: 'activity', label: 'Compiling \x1b[1A\x1b[2Kapp\x07', progress: null })).toBe(
      'Compiling app',
    );
  });
});
