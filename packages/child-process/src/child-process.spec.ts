import { realpath } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import type { ChildProcessOutcome, ChildProcessTimeout } from './child-process.ts';

import {
  attemptChildStart,
  buildChildProcessEnv,
  CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
  formatChildProcessOutcome,
  gatherChildProcess,
  hasSucceeded,
  parseTimeoutSeconds,
  runChildProcess,
} from './child-process.ts';
import { isProcessRunning } from './process-state.fixtures.ts';
import { createTemporaryFolder } from './temporary-folder.fixtures.ts';

type SpecLine = {
  stream: 'stdout' | 'stderr';
  line: string;
};

type SpecRunOptions = {
  folderPath: string;
  timeout: ChildProcessTimeout | null;
  childOnlySignals?: NodeJS.Signals[];
  onLine?: (line: SpecLine) => void;
};

type SpecRun = {
  outcome: ChildProcessOutcome;
  lines: SpecLine[];
};

const runSpecCommand = async (params: SpecRunOptions & { command: string[]; }): Promise<SpecRun> =>
{
  const lines: SpecLine[] = [];

  const outcome = await runChildProcess({
    command: params.command,
    folderPath: params.folderPath,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
    onLine: (stream, line) =>
    {
      lines.push({ stream: stream, line: line });
      params.onLine?.({ stream: stream, line: line });
    },
    timeout: params.timeout,
    childOnlySignals: params.childOnlySignals ?? [],
  });

  return { outcome: outcome, lines: lines };
};

const runSpecScript = (params: SpecRunOptions & { script: string; }): Promise<SpecRun> =>
{
  return runSpecCommand({ ...params, command: ['/bin/sh', '-c', params.script] });
};

// Runs the source with the Node.js of this process, which every system has.
const runSpecSource = (params: SpecRunOptions & { source: string; }): Promise<SpecRun> =>
{
  return runSpecCommand({ ...params, command: [process.execPath, '-e', params.source] });
};

// Writes its argument one byte at a time, each in a part of its own.
const writeSlowlySource = `(async () => {
  for (const byte of Buffer.from(process.argv[1])) {
    process.stdout.write(Buffer.of(byte));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
})();`;

describe('buildChildProcessEnv', () =>
{
  it('drops every RATTLEBELL_ variable and keeps the others', () =>
  {
    const env = buildChildProcessEnv({
      RATTLEBELL_TOKEN: 'secret',
      RATTLEBELL_REGISTRY: 'https://registry.example.com',
      PATH: '/usr/bin',
      SPEC_EXIT_CODE: '0',
    });

    expect(env).toEqual({ PATH: '/usr/bin', SPEC_EXIT_CODE: '0' });
  });
});

describe('attemptChildStart', () =>
{
  it('answers the code of an error node throws at the start, such as one of a file the system cannot start', () =>
  {
    const start = attemptChildStart(() =>
    {
      throw Object.assign(new Error('spawn ENOEXEC'), { code: 'ENOEXEC', syscall: 'spawn' });
    });

    expect(start).toEqual({ success: false, errorCode: 'ENOEXEC' });
  });

  it('throws an error that is none of the system', () =>
  {
    const startWithBadArgument = (): never =>
    {
      throw Object.assign(new TypeError('The argument must be a string.'), { code: 'ERR_INVALID_ARG_TYPE' });
    };

    expect(() => attemptChildStart(startWithBadArgument)).toThrow('The argument must be a string.');
  });
});

describe('hasSucceeded', () =>
{
  it.each<{ outcome: ChildProcessOutcome; succeeded: boolean; }>([
    { outcome: { kind: 'exited', exitCode: 0 }, succeeded: true },
    { outcome: { kind: 'exited', exitCode: 1 }, succeeded: false },
    { outcome: { kind: 'killed', signal: 'SIGTERM' }, succeeded: false },
    { outcome: { kind: 'timed-out', exitCode: 0 }, succeeded: false },
    { outcome: { kind: 'not-started', errorCode: 'ENOENT' }, succeeded: false },
  ])('answers $succeeded for the outcome $outcome', (testCase) =>
  {
    expect(hasSucceeded(testCase.outcome)).toBe(testCase.succeeded);
  });
});

describe('formatChildProcessOutcome', () =>
{
  it.each<{ outcome: ChildProcessOutcome; text: string; }>([
    { outcome: { kind: 'exited', exitCode: 1 }, text: 'exited with the code 1' },
    { outcome: { kind: 'killed', signal: 'SIGTERM' }, text: 'was killed by the signal SIGTERM' },
    { outcome: { kind: 'timed-out', exitCode: null }, text: 'was stopped by its timeout' },
    { outcome: { kind: 'not-started', errorCode: 'ENOENT' }, text: 'could not start: ENOENT' },
  ])('formats $outcome.kind as "$text"', (testCase) =>
  {
    expect(formatChildProcessOutcome(testCase.outcome)).toBe(testCase.text);
  });
});

describe('parseTimeoutSeconds', () =>
{
  it.each<{ text: string; seconds: number; }>([
    { text: '1', seconds: 1 },
    { text: '3600', seconds: 3600 },
    { text: '2147483', seconds: CHILD_PROCESS_TIMEOUT_MAX_SECONDS },
  ])('reads "$text" as $seconds seconds', (testCase) =>
  {
    expect(parseTimeoutSeconds(testCase.text)).toBe(testCase.seconds);
  });

  it.each(['', '0', '-5', '+5', '12.5', '0600', '1e3', ' 5', 'abc', '2147484'])('refuses "%s"', (text) =>
  {
    expect(parseTimeoutSeconds(text)).toBeNull();
  });
});

describe('runChildProcess', () =>
{
  it('reports each line of both streams in the folder given and answers the exit code', async () =>
  {
    const folderPath = await realpath(await createTemporaryFolder());

    const run = await runSpecSource({
      source: `console.log(process.cwd());
console.log('one');
console.error('warning');
console.log('two');
process.exitCode = 3;`,
      folderPath: folderPath,
      timeout: null,
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 3 });
    expect(run.lines.filter((line) => line.stream === 'stdout')).toEqual([
      { stream: 'stdout', line: folderPath },
      { stream: 'stdout', line: 'one' },
      { stream: 'stdout', line: 'two' },
    ]);
    expect(run.lines.filter((line) => line.stream === 'stderr')).toEqual([{ stream: 'stderr', line: 'warning' }]);
  });

  it('reports whole lines of an output that comes in parts, the last one without a line end too', async () =>
  {
    const run = await runSpecCommand({
      command: [process.execPath, '-e', writeSlowlySource, 'one\r\ntwo\rthree\n\n€'],
      folderPath: await createTemporaryFolder(),
      timeout: null,
    });

    expect(run.lines.map((line) => line.line)).toEqual(['one', 'two', 'three', '', '€']);
  });

  it('passes the env given and no other variable', async () =>
  {
    const run = await runSpecSource({
      source: `console.log(process.env.RATTLEBELL_SPEC_VARIABLE ?? 'unset');`,
      folderPath: await createTemporaryFolder(),
      timeout: null,
    });

    expect(run.lines).toEqual([{ stream: 'stdout', line: 'unset' }]);
  });

  it('answers not-started with the error code for a missing executable', async () =>
  {
    const outcome = await runChildProcess({
      command: ['/nowhere/missing-executable'],
      folderPath: await createTemporaryFolder(),
      env: {},
      onLine: () =>
      {
        throw new Error('A child that never started wrote a line.');
      },
      timeout: null,
    });

    expect(outcome).toEqual({ kind: 'not-started', errorCode: 'ENOENT' });
  });

  it('answers the exit code of a child that ends before its timeout', async () =>
  {
    const run = await runSpecSource({
      source: '',
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 10_000, graceMs: 10_000 },
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 0 });
  });

  it('ends a child that never ends by itself on the timeout and answers timed-out', async () =>
  {
    const startedAt = Date.now();

    const run = await runSpecSource({
      source: 'setInterval(() => {}, 1000);',
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 200, graceMs: 10_000 },
    });

    expect(run.outcome).toEqual({ kind: 'timed-out', exitCode: null });
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });
});

describe('gatherChildProcess', () =>
{
  it.each(['', 'let café = "λ"\r\n\n\u0000last'])(
    'sends the supplied text followed by EOF, also for %j',
    async (text) =>
    {
      const gathered = await gatherChildProcess({
        command: [process.execPath, '-e', 'process.stdin.pipe(process.stdout)'],
        folderPath: await createTemporaryFolder(),
        env: {},
        inputText: text,
        timeout: null,
      });

      expect(gathered.outcome).toEqual({ kind: 'exited', exitCode: 0 });
      expect(gathered.inputWritten).toBe(true);
      expect(gathered.outputText).toBe(text);
    },
  );

  it('drains output while a text larger than the pipe is being sent', async () =>
  {
    const text = 'λ'.repeat(1024 * 1024);
    const gathered = await gatherChildProcess({
      command: [
        process.execPath,
        '-e',
        "process.stdout.write('a'.repeat(1024 * 1024), () => process.stdin.pipe(process.stdout));",
      ],
      folderPath: await createTemporaryFolder(),
      env: {},
      inputText: text,
      timeout: null,
    });

    expect(gathered.inputWritten).toBe(true);
    expect(gathered.outputText).toBe('a'.repeat(1024 * 1024) + text);
  });

  it('keeps the reason a child refused a call before reading all its input', async () =>
  {
    const gathered = await gatherChildProcess({
      command: [process.execPath, '-e', "console.error('unknown option'); process.exitCode = 1;"],
      folderPath: await createTemporaryFolder(),
      env: {},
      inputText: 'x'.repeat(4 * 1024 * 1024),
      timeout: null,
    });

    expect(gathered.outcome).toEqual({ kind: 'exited', exitCode: 1 });
    expect(gathered.errorLines).toEqual(['unknown option']);
    expect(gathered.inputWritten).toBe(false);
  });

  it('reports a missing executable with input still to send', async () =>
  {
    const gathered = await gatherChildProcess({
      command: ['no-such-spec-program'],
      folderPath: await createTemporaryFolder(),
      env: {},
      inputText: 'the input',
      timeout: null,
    });

    expect(gathered.outcome).toEqual({ kind: 'not-started', errorCode: 'ENOENT' });
    expect(gathered.inputWritten).toBe(false);
  });

  it('honours the timeout while a child leaves input unread', async () =>
  {
    const gathered = await gatherChildProcess({
      command: [process.execPath, '-e', 'setInterval(() => {}, 1000);'],
      folderPath: await createTemporaryFolder(),
      env: {},
      inputText: 'x'.repeat(4 * 1024 * 1024),
      timeout: { afterMs: 200, graceMs: 100 },
    });

    expect(gathered.outcome.kind).toBe('timed-out');
    expect(gathered.inputWritten).toBe(false);
  });

  it('answers the lines of each stream beside an end that is no success', async () =>
  {
    const gathered = await gatherChildProcess({
      command: [
        process.execPath,
        '-e',
        `console.log('one');
console.error('warning');
console.log('two');
process.exitCode = 3;`,
      ],
      folderPath: await createTemporaryFolder(),
      env: {},
      timeout: null,
    });

    expect(gathered).toEqual({
      outcome: { kind: 'exited', exitCode: 3 },
      outputText: 'one\ntwo\n',
      outputLines: ['one', 'two'],
      errorLines: ['warning'],
    });
  });

  it('answers the output unchanged beside its lines, with a character and a line end split between two parts', async () =>
  {
    const text = 'one\r\ntwo\rthree\n\n€';
    const gathered = await gatherChildProcess({
      command: [process.execPath, '-e', writeSlowlySource, text],
      folderPath: await createTemporaryFolder(),
      env: {},
      timeout: null,
    });

    expect(gathered).toEqual({
      outcome: { kind: 'exited', exitCode: 0 },
      outputText: text,
      outputLines: ['one', 'two', 'three', '', '€'],
      errorLines: [],
    });
  });

  it('answers the output unchanged also with a separator that ends a line on some versions of Node.js alone', async () =>
  {
    const text = 'one\u2028two\u2029three\n';
    const gathered = await gatherChildProcess({
      command: [process.execPath, '-e', writeSlowlySource, text],
      folderPath: await createTemporaryFolder(),
      env: {},
      timeout: null,
    });

    expect(gathered.outputText).toBe(text);
  });

  it('answers no line for a program that never started', async () =>
  {
    const gathered = await gatherChildProcess({
      command: ['/nowhere/missing-executable'],
      folderPath: await createTemporaryFolder(),
      env: {},
      timeout: null,
    });

    expect(gathered).toEqual({
      outcome: { kind: 'not-started', errorCode: 'ENOENT' },
      outputText: '',
      outputLines: [],
      errorLines: [],
    });
  });
});

describe.runIf(process.platform === 'win32')('runChildProcess on Windows', () =>
{
  it('takes a signal and hands none on, so the child picks its end, and stops listening once it closed', async () =>
  {
    const listenerCount = process.listenerCount('SIGINT');

    const run = await runSpecSource({
      source: `console.log('started');
setTimeout(() => { process.exitCode = 7; }, 300);`,
      folderPath: await createTemporaryFolder(),
      timeout: null,
      childOnlySignals: ['SIGTERM'],
      onLine: () =>
      {
        process.emit('SIGINT', 'SIGINT');
        process.emit('SIGTERM', 'SIGTERM');
      },
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 7 });
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });
});

describe.skipIf(process.platform === 'win32')('runChildProcess with process groups', () =>
{
  it('answers killed with the signal that ended the child', async () =>
  {
    const run = await runSpecScript({
      script: 'kill -TERM $$',
      folderPath: await createTemporaryFolder(),
      timeout: null,
    });

    expect(run.outcome).toEqual({ kind: 'killed', signal: 'SIGTERM' });
  });

  it('sends SIGINT on the timeout and answers timed-out', async () =>
  {
    const startedAt = Date.now();

    const run = await runSpecScript({
      script: 'echo started; exec sleep 30',
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 200, graceMs: 10_000 },
    });

    expect(run.outcome).toEqual({ kind: 'timed-out', exitCode: null });
    expect(run.lines).toEqual([{ stream: 'stdout', line: 'started' }]);
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('answers timed-out with the exit code of a child that traps the SIGINT and exits by itself', async () =>
  {
    const run = await runSpecScript({
      script: "trap 'kill $pid; exit 7' INT; sleep 30 > /dev/null 2>&1 & pid=$!; wait $pid",
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 1000, graceMs: 10_000 },
    });

    expect(run.outcome).toEqual({ kind: 'timed-out', exitCode: 7 });
  });

  it('kills a child that ignores SIGINT once the grace passed, and answers timed-out', async () =>
  {
    const startedAt = Date.now();

    const run = await runSpecScript({
      script: 'trap "" INT; exec sleep 30',
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 200, graceMs: 300 },
    });

    expect(run.outcome).toEqual({ kind: 'timed-out', exitCode: null });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(500);
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('kills the processes the child started too, which hold its output open', async () =>
  {
    const startedAt = Date.now();

    const run = await runSpecScript({
      script: 'trap "" INT; sleep 30; exit 0',
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 200, graceMs: 300 },
    });

    expect(run.outcome).toEqual({ kind: 'timed-out', exitCode: null });
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('settles on the exit of the child, though a process it started holds its output open', async () =>
  {
    const startedAt = Date.now();

    const run = await runSpecScript({
      script: 'sleep 30 & echo exiting; exit 0',
      folderPath: await createTemporaryFolder(),
      timeout: null,
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 0 });
    expect(run.lines).toEqual([{ stream: 'stdout', line: 'exiting' }]);
    expect(Date.now() - startedAt).toBeLessThan(5000);
  }, 10_000);

  it('holds the hard stop against a process that left the group and holds the output open', async () =>
  {
    const startedAt = Date.now();

    // Under the job control of bash the holder leads a group of its own, so no signal to the child's group reaches it.
    const run = await runSpecScript({
      script: `exec bash -c 'set -m; sleep 30 & echo $!; exec sleep 30'`,
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 1000, graceMs: 300 },
    });
    const settledAfterMs = Date.now() - startedAt;
    const holderId = Number(run.lines[0]?.line);

    expect(run.outcome).toEqual({ kind: 'timed-out', exitCode: null });
    expect(settledAfterMs).toBeLessThan(5000);
    expect(holderId).toBeGreaterThan(0);
    expect(isProcessRunning(holderId)).toBe(true);

    process.kill(holderId, 'SIGKILL');
  }, 10_000);

  it('kills a process of the group that ignores SIGINT, though the child itself ended on it', async () =>
  {
    const startedAt = Date.now();

    // sh starts a background process with SIGINT ignored, so the SIGINT of the timeout ends the child alone.
    const run = await runSpecScript({
      script: 'sleep 30 & echo $!; exec sleep 30',
      folderPath: await createTemporaryFolder(),
      timeout: { afterMs: 1000, graceMs: 10_000 },
    });
    const settledAfterMs = Date.now() - startedAt;
    const backgroundId = Number(run.lines[0]?.line);

    expect(run.outcome).toEqual({ kind: 'timed-out', exitCode: null });
    expect(settledAfterMs).toBeLessThan(5000);
    expect(backgroundId).toBeGreaterThan(0);
    await expect.poll(() => isProcessRunning(backgroundId)).toBe(false);
  }, 10_000);

  it('forwards a SIGINT that bell receives to the child, and stops listening once the child closed', async () =>
  {
    const listenerCount = process.listenerCount('SIGINT');

    const run = await runSpecScript({
      script: "trap 'kill $pid; echo interrupted; exit 7' INT; sleep 30 > /dev/null & pid=$!; echo started; wait $pid",
      folderPath: await createTemporaryFolder(),
      timeout: null,
      onLine: (line) =>
      {
        if (line.line === 'started')
        {
          process.emit('SIGINT', 'SIGINT');
        }
      },
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 7 });
    expect(run.lines).toEqual([{ stream: 'stdout', line: 'started' }, { stream: 'stdout', line: 'interrupted' }]);
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });

  it('forwards a signal for the child alone to no process the child started', async () =>
  {
    const listenerCount = process.listenerCount('SIGTERM');

    // The background process holds the output open, so the run waits for a line of it before it settles.
    const run = await runSpecScript({
      script: `trap 'echo child; exit 7' TERM
(trap 'echo background' TERM; echo started; i=0; while [ $i -lt 40 ]; do sleep 0.05; i=$((i + 1)); done) & wait`,
      folderPath: await createTemporaryFolder(),
      timeout: null,
      childOnlySignals: ['SIGTERM'],
      onLine: (line) =>
      {
        if (line.line === 'started')
        {
          process.emit('SIGTERM', 'SIGTERM');
        }
      },
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 7 });
    expect(run.lines).toEqual([{ stream: 'stdout', line: 'started' }, { stream: 'stdout', line: 'child' }]);
    expect(process.listenerCount('SIGTERM')).toBe(listenerCount);
  });

  it.each([
    { title: 'a line without an end', script: 'head -c 3000000 /dev/zero | tr "\\0" x', lineLengths: [1000] },
    {
      title: 'more lines than the bound holds',
      script: 'yes 123456789 | head -c 3000000',
      lineLengths: Array(100).fill(9),
    },
  ])('drops the rest of $title, says so once, and lets the child end', async (testCase) =>
  {
    const lineLengths: number[] = [];
    const exceededStreams: string[] = [];

    const outcome = await runChildProcess({
      command: ['/bin/sh', '-c', `${testCase.script}; echo kept >&2; exit 3`],
      folderPath: await createTemporaryFolder(),
      env: { PATH: process.env['PATH'] ?? '' },
      onLine: (stream, line) =>
      {
        if (stream === 'stdout')
        {
          lineLengths.push(line.length);
        }
        else
        {
          expect(line).toBe('kept');
        }
      },
      outputBound: {
        maxBytes: { stdout: 1000, stderr: 5 },
        onExceeded: (stream) =>
        {
          exceededStreams.push(stream);
        },
      },
      timeout: null,
    });

    expect(outcome).toEqual({ kind: 'exited', exitCode: 3 });
    expect(lineLengths).toEqual(testCase.lineLengths);
    expect(exceededStreams).toEqual(['stdout']);
  });

  it('takes a signal for the child alone that comes after the child ended', async () =>
  {
    const run = await runSpecScript({
      script: 'echo $$; exit 3',
      folderPath: await createTemporaryFolder(),
      timeout: null,
      childOnlySignals: ['SIGTERM'],
      onLine: (line) =>
      {
        // This blocks the event loop, so the child has ended while the run has not heard of it yet.
        while (isProcessRunning(Number(line.line)))
        {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }

        process.emit('SIGTERM', 'SIGTERM');
      },
    });

    expect(run.outcome).toEqual({ kind: 'exited', exitCode: 3 });
  });
});
